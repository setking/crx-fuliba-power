import { defineManifest } from '@crxjs/vite-plugin'
import pkg from './package.json' with { type: 'json' }
import { ENABLED_SITES } from './src/global.ts'

export default defineManifest({
  manifest_version: 3,
  name: pkg.name,
  version: pkg.version,
  icons: {
    48: 'public/logo.png',
  },
  action: {
    default_icon: {
      48: 'public/logo.png',
    },
    default_popup: 'src/popup/index.html',
  },
  // content_scripts 注入的域名白名单 —— 直接派生自 src/global.ts 的 ENABLED_SITES。
  // 图床已改为 side panel 直传 p.sda1.dev，不再需要向图床域注入 content script。
  content_scripts: [
    {
      js: ['src/content/main.ts'],
      matches: ENABLED_SITES.map(site => `https://${site}/*`),
    },
  ],
  background: {
    service_worker: 'src/background.ts',
  },
  permissions: ['sidePanel', 'tabs', 'storage'],
  host_permissions: ['<all_urls>'],
})
