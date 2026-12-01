/**
 * storage 配置初始化
 *
 * 设计意图：
 * - 长期不变的数据（用户偏好、配置、缓存） → chrome.storage.local
 * - 经常变化的 runtime 状态 → chrome.storage.session
 * - 第一次加载插件 / 每次进入论坛 / 打开 popup / sidepanel
 *   → 消费端 await ensureStorageReady()，保证后续读取拿到完整默认值后再提供服务
 *
 * 幂等：仅补缺失键，已存在的值不被覆盖（用户在使用过程中产生的真实状态保留）。
 * 抛错冒泡给调用方：调用方按需 try/catch 兜底（init 失败不应阻塞整个 UI 启动）。
 *
 * 为什么 defaults 表在本文件而非 global.ts：
 * global.ts 会被 manifest.config.ts 直接 import，而 manifest 在 vite.config 自身被打包时
 * 也会被 esbuild 拉进来。esbuild 解析 vite.config 时还看不到 resolve.alias，
 * 所以 global.ts 不能再去 import '@/utils/*' —— 否则 vite config 打包阶段直接报 UNRESOLVED_IMPORT。
 * defaults 表只和 ensureStorageReady() 配对使用，搬到本文件后所有依赖单向收敛到这里，
 * global.ts 也不再持有模块私有的 key 引用，符合 §3 "模块私有 key 留在本模块"。
 */

import { BJX_AUTO_PREVIEW_KEY, FLOAT_BTN_HIDDEN_KEY, IMAGE_HISTORY_KEY } from '@/global'
import { AUTO_CHECKIN_ENABLED_KEY, LAST_CHECKIN_KEY } from '@/utils/checkin'
import { DEFAULT_IMAGE_HOST_PROVIDER_ID, IMAGE_HOST_PROVIDER_KEY } from '@/utils/image-host'
import { WHATSLINK_CACHE_KEY } from '@/utils/whatslink'

/** local 级 storage key 的默认值表 —— 长期不变的用户偏好 / 配置 / 缓存。
 * 消费端 await ensureStorageReady() 后，缺失键必有定义。
 * 注意：不用 `as const` —— 下方 ensureStorageReady() 仅消费 key 列表，不读字面量类型，
 * `as const` 会把 boolean 收窄成 `true`、反而让下游类型对不上 chrome.storage 的 `T | undefined`。 */
export const LOCAL_STORAGE_DEFAULTS = {
  [AUTO_CHECKIN_ENABLED_KEY]: true,
  [LAST_CHECKIN_KEY]: null,
  [WHATSLINK_CACHE_KEY]: {} as Record<string, unknown>,
  [IMAGE_HISTORY_KEY]: [] as unknown[],
  [BJX_AUTO_PREVIEW_KEY]: true,
  [IMAGE_HOST_PROVIDER_KEY]: DEFAULT_IMAGE_HOST_PROVIDER_ID,
} satisfies Record<string, unknown>

/** session 级 storage key 的默认值表 —— 经常变化的 runtime 状态。
 * 浏览器关掉自动清空、不跨会话持久化。 */
export const SESSION_STORAGE_DEFAULTS = {
  /** side panel 心跳快照 `{ hidden, ts }`；默认 hidden=false / ts=0：冷启浏览器时浮动按钮应显示。 */
  [FLOAT_BTN_HIDDEN_KEY]: { hidden: false, ts: 0 },
} satisfies Record<string, unknown>

/** 幂等补齐 local + session 两套默认值表中缺失的键。
 *
 * 容错：content script 访问 chrome.storage.session 需要 background 先调用
 * setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })，否则会抛
 * "Access to storage is not allowed from this context"。除此之外，storage 在扩展刚
 * 被唤醒等边界场景也可能瞬时失败 —— 两类错误都不应变成 Unhandled rejection。
 * 消费端可以 await 本函数，但失败不阻塞后续读 storage（读不到默认值走 fallback 即可）。
 * local / session 两个区域独立容错：一个读失败不影响另一个的默认值补齐。 */
export async function ensureStorageReady(): Promise<void> {
  const localKeys = Object.keys(LOCAL_STORAGE_DEFAULTS)
  const sessionKeys = Object.keys(SESSION_STORAGE_DEFAULTS)

  // local / session 独立容错：任一区域读取失败时记为 null（"状态未知"），
  // 绝不把失败当成"全部缺失"——否则会用默认值覆盖用户已有配置
  // （如 autoCheckinEnabled=false 被重置回 true）。另一个区域照常补齐。
  const [localResult, sessionResult] = await Promise.allSettled([
    chrome.storage.local.get(localKeys),
    chrome.storage.session.get(sessionKeys),
  ])
  const localStored = localResult.status === 'fulfilled' ? localResult.value : null
  const sessionStored = sessionResult.status === 'fulfilled' ? sessionResult.value : null

  if (localResult.status === 'rejected') {
    console.warn('[storage-init] 读取 local 失败，跳过 local 默认值补齐:', localResult.reason)
  }
  if (sessionResult.status === 'rejected') {
    console.warn('[storage-init] 读取 session 失败，跳过 session 默认值补齐:', sessionResult.reason)
  }
  if (localStored === null && sessionStored === null) return

  const localMissing: Record<string, unknown> = {}
  if (localStored !== null) {
    for (const key of localKeys) {
      if (!(key in localStored)) {
        localMissing[key] = LOCAL_STORAGE_DEFAULTS[key as keyof typeof LOCAL_STORAGE_DEFAULTS]
      }
    }
  }
  const sessionMissing: Record<string, unknown> = {}
  if (sessionStored !== null) {
    for (const key of sessionKeys) {
      if (!(key in sessionStored)) {
        sessionMissing[key] = SESSION_STORAGE_DEFAULTS[key as keyof typeof SESSION_STORAGE_DEFAULTS]
      }
    }
  }

  try {
    await Promise.all([
      Object.keys(localMissing).length > 0 ? chrome.storage.local.set(localMissing) : Promise.resolve(),
      Object.keys(sessionMissing).length > 0 ? chrome.storage.session.set(sessionMissing) : Promise.resolve(),
    ])
  }
  catch (err) {
    console.warn('[storage-init] 写入默认值失败（key 已存在或 storage 未就绪），下次进入论坛重试:', err)
  }
}

/** chrome.storage 的"自吞错"封装。
 *
 * 为什么需要：storage 在扩展刚被唤醒等边界场景可能瞬时失败；另外若 content 在
 * background 调用 setAccessLevel 之前读 session，也会抛 "Access to storage is not
 * allowed from this context"。init 路径已有 try/catch；但模块入口里后续的直接
 * get/set 没有兜底 —— 抛出的 unhandled promise rejection 会飘到 console。把这层
 * try/catch 收进 helper，调用方一行替换即可。
 *
 * 行为约定：
 * - safeLocalGet 返回空对象 / safeSessionGet 返回空对象 / safeSet / safeRemove 静默返回，
 *   调用方对 undefined 字段走 fallback 即可（与"读到默认值"语义对齐）。
 * - 失败仅 console.warn，不抛、不冒。
 */

/** 带默认值的 get —— keys 缺失或读取失败时返回 fallback。 */
async function safeGet<T extends Record<string, unknown>>(
  area: 'local' | 'session',
  keys: string | string[],
  fallback: T,
): Promise<T> {
  try {
    const got = await chrome.storage[area].get(keys)
    return { ...fallback, ...(got as Record<string, unknown>) }
  }
  catch (err) {
    console.warn(`[storage-init] chrome.storage.${area}.get 失败，返回 fallback:`, err)
    return fallback
  }
}

export async function safeLocalGet<T extends Record<string, unknown>>(
  keys: string | string[],
  fallback: T,
): Promise<T> {
  return safeGet('local', keys, fallback)
}

export async function safeSessionGet<T extends Record<string, unknown>>(
  keys: string | string[],
  fallback: T,
): Promise<T> {
  return safeGet('session', keys, fallback)
}

export async function safeLocalSet(items: Record<string, unknown>): Promise<void> {
  try {
    await chrome.storage.local.set(items)
  }
  catch (err) {
    console.warn('[storage-init] chrome.storage.local.set 失败:', err)
  }
}

export async function safeSessionSet(items: Record<string, unknown>): Promise<void> {
  try {
    await chrome.storage.session.set(items)
  }
  catch (err) {
    console.warn('[storage-init] chrome.storage.session.set 失败:', err)
  }
}

export async function safeLocalRemove(key: string): Promise<void> {
  try {
    await chrome.storage.local.remove(key)
  }
  catch (err) {
    console.warn(`[storage-init] chrome.storage.local.remove(${key}) 失败:`, err)
  }
}
