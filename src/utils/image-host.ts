import type { ImageHostProvider, LinkFormat, UploadedImage } from '@/type'

/**
 * 图床上传（多 provider）
 *
 * 数据流：
 *  - Side Panel 直接 POST 到当前选中图床的接口（扩展 host_permissions 支持跨域，
 *    p.sda1.dev 也返回 CORS *），不再需要 content script / 后台标签页转发。
 *  - 新增图床：在 IMAGE_HOST_PROVIDERS 追加一项，UI 的 select 自动出现。
 *
 * 当前接入：流浪图床 p.sda1.dev —— 原始二进制 POST，filename 走 query，
 * 服务端限制 5MB / JPEG / PNG / GIF / WebP，中文文件名会 500。
 */

export const IMAGE_HOST_PROVIDER_KEY = 'imageHostProvider'
export const DEFAULT_IMAGE_HOST_PROVIDER_ID = 'sda1'

const SDA1_UPLOAD_URL = 'https://p.sda1.dev/api/v1/upload_external_noform'
const SDA1_MAX_BYTES = 5 * 1024 * 1024
const SDA1_FORMATS = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const
const SDA1_MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
}
const UPLOAD_TIMEOUT_MS = 30_000

/** p.sda1.dev 上传响应 */
interface Sda1UploadResponse {
  success: boolean
  code: string
  message?: string
  data?: {
    size: number
    path: string
    url: string
    delete_url?: string
  }
}

/** 少数系统会把 JPEG 报成 image/jpg；统一成标准 MIME 再校验 / 上传。 */
function normalizeMime(type: string): string {
  return type === 'image/jpg' ? 'image/jpeg' : type
}

/** 服务端对非 ASCII 文件名返回 500；统一转成 A-Za-z0-9._-，扩展名缺失时按 MIME 推断。 */
function toAsciiFileName(name: string, contentType: string): string {
  const raw = (name || '').trim()
  const dot = raw.lastIndexOf('.')
  const rawBase = dot > 0 ? raw.slice(0, dot) : raw
  const rawExt = dot > 0 ? raw.slice(dot + 1) : ''
  const base = rawBase
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'image'
  const ext = /^[A-Za-z0-9]{1,8}$/.test(rawExt)
    ? rawExt.toLowerCase()
    : (SDA1_MIME_EXT[contentType] ?? 'img')
  return `${base}.${ext}`
}

async function uploadToSda1(file: File): Promise<UploadedImage> {
  const contentType = normalizeMime(file.type) || 'application/octet-stream'
  const filename = toAsciiFileName(file.name, contentType)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS)
  try {
    const res = await fetch(
      `${SDA1_UPLOAD_URL}?filename=${encodeURIComponent(filename)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': contentType },
        body: file,
        signal: controller.signal,
      },
    )
    if (!res.ok) throw new Error(`HTTP ${res.status}`)

    let json: Sda1UploadResponse
    try {
      json = await res.json() as Sda1UploadResponse
    }
    catch {
      throw new Error('图床响应不是 JSON')
    }

    const data = json.data
    if (!json.success || !data?.url) {
      throw new Error(json.message || `上传失败（code=${json.code ?? 'unknown'}）`)
    }

    return {
      url: data.url,
      // 图床不提供缩略图，历史 / 预览直接用原图 URL
      thumb: data.url,
      srcName: data.path?.split('/').pop() || filename,
      fileName: file.name || filename,
      contentType,
      size: typeof data.size === 'number' ? data.size : file.size,
      uploadedAt: Date.now(),
    }
  }
  catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('上传超时（30s）')
    }
    throw err
  }
  finally {
    clearTimeout(timer)
  }
}

/** 已接入的图床。新增图床只需追加一项（UI select 与校验自动跟随）。 */
export const IMAGE_HOST_PROVIDERS: readonly ImageHostProvider[] = [
  {
    id: 'sda1',
    name: '流浪图床',
    homepage: 'https://p.sda1.dev/',
    maxBytes: SDA1_MAX_BYTES,
    formats: SDA1_FORMATS,
    formatLabel: 'JPEG / PNG / GIF / WebP',
    upload: uploadToSda1,
  },
]

/** 按 id 取 provider；id 失效（旧配置 / 已移除的图床）时回退到第一个。 */
export function getImageHostProvider(id: string): ImageHostProvider {
  return IMAGE_HOST_PROVIDERS.find(provider => provider.id === id) ?? IMAGE_HOST_PROVIDERS[0]
}

/** 字节数 → 校验提示用的短文案（5MB / 512KB）。 */
export function formatImageSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / 1024 / 1024
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)}MB`
  }
  return `${Math.round(bytes / 1024)}KB`
}

/** 上传前校验；返回错误文案，null 表示可上传。 */
export function validateUploadFile(file: File, providerId: string): string | null {
  const provider = getImageHostProvider(providerId)
  if (!provider.formats.includes(normalizeMime(file.type))) return `仅支持 ${provider.formatLabel}`
  if (file.size <= 0) return '文件为空'
  if (file.size > provider.maxBytes) return `单张图片不能超过 ${formatImageSize(provider.maxBytes)}`
  return null
}

/** 统一入口：校验 + 调用当前 provider。 */
export async function uploadImage(file: File, providerId: string): Promise<UploadedImage> {
  const invalid = validateUploadFile(file, providerId)
  if (invalid) throw new Error(invalid)
  return getImageHostProvider(providerId).upload(file)
}

/** 任务卡片 / 其它本地临时 id（不持久化）。 */
export function createTaskId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function buildLink(format: LinkFormat, image: UploadedImage): string {
  const alt = image.fileName
  switch (format) {
    case 'markdown':
      return `![${alt}](${image.url})`
    case 'html':
      return `<img src="${image.url}" alt="${alt}">`
    case 'bbcode':
      return `[img]${image.url}[/img]`
    case 'url':
    default:
      return image.url
  }
}
