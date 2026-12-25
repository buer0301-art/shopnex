export class ShopNexApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ShopNexApiError'
    this.status = status
    this.code = code
  }
}

/**
 * Normalizes any pasted admin or instance URL (e.g. `https://shop.example.com/admin/products` or `localhost:3000`)
 * into a clean base origin (`https://shop.example.com` or `http://localhost:3000`).
 */
export function normalizeInstanceUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new ShopNexApiError('请输入 ShopZero 服务器地址', 0)
  }
  const withProtocol = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`

  let parsed: URL
  try {
    parsed = new URL(withProtocol)
  } catch {
    throw new ShopNexApiError('服务器地址格式无效，请输入如 http://localhost:3000 或 https://admin.example.com', 0)
  }
  return parsed.origin
}

export interface RequestOptions {
  instanceUrl: string
  path: string
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  token?: string
  shopId?: string
  body?: unknown
  formData?: FormData
  timeoutMs?: number
}

function extractErrorMessage(payload: unknown, status: number): { message: string; code?: string } {
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>
    const code =
      typeof obj.code === 'string'
        ? obj.code
        : obj.data && typeof obj.data === 'object' && typeof (obj.data as Record<string, unknown>).code === 'string'
          ? ((obj.data as Record<string, unknown>).code as string)
          : undefined
    if (typeof obj.message === 'string' && obj.message.trim()) {
      return { message: obj.message, code }
    }
    if (typeof obj.error === 'string' && obj.error.trim()) {
      return { message: obj.error, code }
    }
  }
  if (status === 401) return { message: '登录已过期或账号密码错误，请重新登录' }
  if (status === 403) return { message: '无权限访问目标店铺或租户已停用' }
  return { message: `请求失败 (HTTP ${String(status)})` }
}

export async function requestShopNex<T>(options: RequestOptions): Promise<T> {
  const origin = normalizeInstanceUrl(options.instanceUrl)
  const url = `${origin}/api/v1${options.path.startsWith('/') ? options.path : `/${options.path}`}`
  const headers = new Headers()

  if (options.token) {
    headers.set('x-extension-token', options.token)
  }
  if (options.shopId) {
    headers.set('x-shop-id', options.shopId)
  }
  if (options.body !== undefined && !options.formData) {
    headers.set('content-type', 'application/json')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000)

  try {
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.formData ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
      signal: controller.signal,
    })

    const text = await response.text()
    let parsed: unknown = null
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown
      } catch {
        parsed = { message: text.slice(0, 200) }
      }
    }

    if (!response.ok) {
      const { message, code } = extractErrorMessage(parsed, response.status)
      throw new ShopNexApiError(message, response.status, code)
    }

    return parsed as T
  } catch (err) {
    if (err instanceof ShopNexApiError) throw err
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ShopNexApiError('请求 ShopZero 服务器超时，请检查网络或地址配置', 0)
    }
    const detail = err instanceof Error ? err.message : '未知网络异常'
    throw new ShopNexApiError(`无法连接到 ShopZero 服务器：${detail}`, 0)
  } finally {
    clearTimeout(timer)
  }
}
