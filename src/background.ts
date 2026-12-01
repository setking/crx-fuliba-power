// FLOAT_BTN_HIDDEN_KEY / FLOAT_BUTTON_HOSTS / MESSAGE_TYPES / SIDEPANEL_ALIVE_PORT / ensureStorageReady 都在下方主体使用
import { FLOAT_BTN_HIDDEN_KEY, FLOAT_BUTTON_HOSTS, MESSAGE_TYPES, SIDEPANEL_ALIVE_PORT } from './global'
import { ensureStorageReady } from './utils/storage-init'

const ENABLED_HOSTS = new Set<string>(FLOAT_BUTTON_HOSTS)

// ============ storage 配置初始化 ============
// content script 是 untrusted context，默认无权访问 chrome.storage.session。
// 浮动按钮显隐依赖 content 读 session[FLOAT_BTN_HIDDEN_KEY]，所以必须由 SW（trusted
// context）显式放开 TRUSTED_AND_UNTRUSTED_CONTEXTS。这是运行时开关：SW 每次冷启动
// 都要重设一次，放在顶层保证早于任何 content 读写。
void chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })
  .catch(err => console.error('[background] storage.session 放开 content 访问失败:', err))

// 每次 service worker 启动/唤醒都在顶层跑一次 ensureStorageReady() —— 幂等，开销仅为
// 一次 Promise.allSettled(chrome.storage.local/session.get(keys))，不会写重复值。
// 设计意图："第一次加载插件时初始化所有 key" —— service worker 注册即插件加载，SW 是
// 最早醒来的上下文。让 SW 自启 init，能保证用户进任何 UI（content / popup / sidepanel）
// 之前 storage 已经就绪；同时 content / popup / sidepanel 入口的 await ensureStorageReady()
// 仍然是幂等的 "二次保险"。
//
// 注意：监听器注册不会被 init 阻塞 —— MV3 SW 注册监听器是同步路径，监听器注册完后
// init 的 Promise 仍能解析写入。监听器回调内如果读 storage 也会拿到完整默认值（chrome.storage
// 的 get/set 是底层队列，写入立即对后续 get 可见）。
void ensureStorageReady().catch(err => console.error('[background] storage init 失败:', err))

function isEnabledSite(url?: string) {
  if (!url) return false
  try {
    const { protocol, hostname } = new URL(url)
    return protocol === 'https:' && ENABLED_HOSTS.has(hostname)
  }
  catch {
    return false
  }
}

async function updateSidePanel(tabId: number, url?: string) {
  const enabled = isEnabledSite(url)
  await chrome.sidePanel.setOptions({ tabId, path: 'src/sidepanel/index.html', enabled })
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId)
    await updateSidePanel(tabId, tab.url)
  }
  catch (err) {
    console.error('[background] tab 切换处理失败:', err)
  }
})

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!changeInfo.url) return
  try {
    await updateSidePanel(tabId, changeInfo.url)
  }
  catch (err) {
    console.error('[background] URL 更新处理失败:', err)
  }
})

// ============ 消息路由 ============

chrome.runtime.onMessage.addListener((message: { type?: string }, _sender: chrome.runtime.MessageSender) => {
  if (message?.type === MESSAGE_TYPES.OPEN_SIDE_PANEL) {
    const tabId = _sender.tab?.id
    if (tabId == null) {
      console.warn('[background] 无法获取当前 tabId')
      return
    }
    chrome.sidePanel.open({ tabId }).catch(err => console.error('[background] 打开侧边栏失败:', err))
  }
})

// ============ side panel 存活感知 ============
//
// side panel mount 时 chrome.runtime.connect({ name: SIDEPANEL_ALIVE_PORT }) 建立长连接，
// context 销毁 / 卸载 / 用户点 ✕ 关 side panel 时 background 端 port.onDisconnect 必触发
// —— 这是 background 端能感知关闭的最可靠手段（前提是 SW 没被回收）。
//
// 在 background 端写 chrome.storage.session 而不是 side panel 端：service worker 在 onDisconnect
// 回调期间稳定，side panel 端 context 已销毁时 storage.set 不可靠。
// 但 SW 回收期间 port 断开但 background 不会立即跑 onDisconnect 回调，
// 所以 side panel 端的 pagehide / onUnmounted 兜底写 false 仍有意义。
// session 级：浏览器关掉 / 崩溃后自动清空，避免 stale 值跨会话残留。

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== SIDEPANEL_ALIVE_PORT) return

  port.onDisconnect.addListener(() => {
    // side panel context 销毁 / 用户点 ✕ / 扩展重启 / 关浏览器 → 都触发这里。
    // 写心跳快照的 false；即使本回调因 SW 回收没跑，content 端也会按 TTL 自动恢复。
    void chrome.storage.session.set({
      [FLOAT_BTN_HIDDEN_KEY]: { hidden: false, ts: Date.now() },
    }).catch(() => {})
  })
})
