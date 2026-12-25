import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { secureHeaders } from 'hono/secure-headers'
import { ORPCError, onError } from '@orpc/server'
import { RPCHandler } from '@orpc/server/fetch'
import { OpenAPIHandler } from '@orpc/openapi/fetch'
import { OpenAPIReferencePlugin } from '@orpc/openapi/plugins'
import { ZodToJsonSchemaConverter } from '@orpc/zod/zod4'
import { domainService, isMultiTenant } from '@shopnex/tenancy'
import { auth, withoutImpersonationCookie } from '@shopnex/auth'
import { createLogger } from '@shopnex/log'
import { readLocalFile, readResizedFile, snapWidth, typeOfKey } from '@shopnex/files'
import { PUBLISHABLE_KEY_HEADER } from '@shopnex/storefront-sdk'
import { pixelFrameHtml } from '@shopnex/storefront-sdk/pixels'
import { router } from './router'
import { createContext } from './orpc'
import { assertRpcConfigured } from '@shopnex/rpc'
import { log } from './log'
import { localizeOpenApiSpec, type OpenApiSpec } from './openapi-locales'

const BASE = '/api'

// Log unexpected errors server-side (expected ones like 401/404 are skipped); clients only see a generic 500
const logError = (error: unknown) => {
  if (error instanceof ORPCError && error.status < 500) return
  // The client went away (a closed dialog cancels its in-flight queries): nothing to fix
  if (error instanceof DOMException && error.name === 'AbortError') return
  log.error({ err: error }, 'unexpected oRPC error')
}

// The routes need the resolvers registered in orpc.ts: fail here, at startup, with the reason, not at the first request
assertRpcConfigured()

const rpcHandler = new RPCHandler(router, { interceptors: [onError(logError)] })
const platformRpcHandler = new RPCHandler(
  { platform: router.platform, admin: { me: router.admin.me } },
  { interceptors: [onError(logError)] },
)
// API reference UI. Pinned + integrity-checked: the page runs on the admin's origin (session cookie),
// so the script must be exactly the file we reviewed. To upgrade: bump the version, recompute the hash
// (curl -sL <url> | openssl dgst -sha384 -binary | openssl base64 -A).
const SCALAR_SCRIPT = 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.73.0/dist/browser/standalone.js'
const SCALAR_INTEGRITY = 'sha384-OKyMdsDX84ypSZEhVun8YElXk5c2GQaH3EXPOc6ItmVcLDUAvKHYwvDLvAgsqVtB'

// Keep requests and the spec on our side: no proxy.scalar.com relay for "Try it" (its default for
// non-localhost URLs), no telemetry, no hosted AI/MCP/share/deploy features
const scalarPrivacy = {
  proxyUrl: '',
  telemetry: false,
  agent: { disabled: true },
  mcp: { disabled: true },
  showDeveloperTools: 'never',
}

// Behind a TLS-terminating proxy the request URL says http://, which the browser blocks as mixed content
// on an https page; a same-origin path works everywhere
const specPath = (specUrl: string) => {
  const { pathname, search } = new URL(specUrl)
  return pathname + search
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`)

const apiReference = new OpenAPIReferencePlugin({
  schemaConverters: [new ZodToJsonSchemaConverter()],
  specPath: '/openapi.json',
  docsPath: '/docs',
  docsTitle: 'ShopNex API',
  specGenerateOptions: {
    info: {
      title: 'ShopNex API',
      version: '1.0.0',
      description: [
        '**Storefront** endpoints are public. Send your publishable key (`pk_…`, created in the admin) in the',
        `\`${PUBLISHABLE_KEY_HEADER}\` header; it is optional in single-tenant mode or on the shop's own domain.`,
        '',
        '**Admin** endpoints use the admin session cookie: sign in to the admin in this browser to try them here.',
        'Apps and integrations send an API token instead (`Authorization: Bearer sk_…`, Settings → API tokens).',
        'A token only reaches products, collections, orders, customers, the shop and its own webhooks, as its scopes',
        'allow (`read_*` / `write_*`; write includes read). Settings, staff, keys and tokens stay staff-only.',
      ].join('\n'),
    },
    servers: [{ url: `${BASE}/v1` }],
    components: {
      securitySchemes: {
        publishableKey: { type: 'apiKey', in: 'header', name: PUBLISHABLE_KEY_HEADER },
        apiToken: { type: 'http', scheme: 'bearer', description: 'Admin API token (sk_…)' },
      },
    },
  },
  renderDocsHtml: (specUrl, title) => `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body>
    <div id="app"></div>
    <script src="${SCALAR_SCRIPT}" integrity="${SCALAR_INTEGRITY}" crossorigin="anonymous"></script>
    <script>
      const language = new URLSearchParams(location.search).get('lang') === 'zh-CN'
        ? 'zh-CN'
        : new URLSearchParams(location.search).get('lang') === 'en'
          ? 'en'
          : navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
      const config = ${JSON.stringify({ url: specPath(specUrl), ...scalarPrivacy })}
      const spec = new URL(config.url, location.href)
      if (language === 'zh-CN') spec.searchParams.set('lang', language)
      Scalar.createApiReference('#app', { ...config, url: spec.pathname + spec.search, localization: { locale: language } })
    </script>
  </body>
</html>`,
})

const { platform: _internalPlatform, ...publicRouter } = router
const openapiHandler = new OpenAPIHandler(publicRouter, { interceptors: [onError(logError)], plugins: [apiReference] })
const platformOpenapiHandler = new OpenAPIHandler(
  { platform: router.platform },
  { interceptors: [onError(logError)] },
)

// In multi-tenant mode, tenant storefront hosts ({subdomain}.rootDomain or custom domains) must never serve
// session-authenticated admin, auth, RPC or platform endpoints.
function isStorefrontOnlyHost(c: { req: { url: string; header: (name: string) => string | undefined } }) {
  if (!isMultiTenant || !process.env.APP_URL) return false
  const forwarded = c.req.header('x-forwarded-host')?.split(',')[0]?.trim()
  const hostHeader = c.req.header('host')?.trim()
  const rawHost = (
    (forwarded !== undefined && forwarded !== '' ? forwarded : undefined) ??
    (hostHeader !== undefined && hostHeader !== '' ? hostHeader : undefined) ??
    new URL(c.req.url).host
  ).toLowerCase()
  if (!rawHost || rawHost === 'localhost' || rawHost === '127.0.0.1') return false
  const allowed = new Set<string>()
  for (const configured of [process.env.APP_URL, process.env.PLATFORM_URL]) {
    if (!configured) continue
    try {
      allowed.add(new URL(configured).host.toLowerCase())
    } catch {
      // Ignore malformed env values here; startup validation checks them separately.
    }
  }
  return allowed.size > 0 && !allowed.has(rawHost)
}

export const app = new Hono().basePath(BASE)

// --- transport concerns (Hono) ---
// Not the health check: Docker calls it every few seconds, and those lines would push the ready banner out of the startup
// logs within a minute
// Sign-in codes and preview tokens travel in the query string; they stay out of the log
const hideSecrets = (line: string) => line.replace(/([?&](?:code|state|previewToken)=)[^&\s]*/g, '$1[hidden]')
const httpLog = createLogger('http')
const requestLogger = logger((line) => {
  httpLog.info('%s', hideSecrets(line))
})
app.use((c, next) => (c.req.path === `${BASE}/v1/health` ? next() : requestLogger(c, next)))

// --- uploaded files on the local disk (other storage providers serve their own URLs) ---
// Before secureHeaders, whose same-origin resource policy would keep storefronts on other origins from
// loading them. Keys are random and never reused, so they cache forever.
async function serveLocalFile(c: Context, key: string) {
  const type = typeOfKey(key)
  if (!type) return c.json({ error: 'Not found' }, 404)
  // `?width=600`: a WebP copy no wider than that, made on the first request. Any problem serves the original.
  const width = snapWidth(c.req.query('width'))
  const resized = width ? await readResizedFile(key, width) : null
  const sent = resized ?? (await readLocalFile(key))
  if (!sent) return c.json({ error: 'Not found' }, 404)
  // Do not mark fallback originals as immutable for a year when resize failed or sharp was unavailable (GIFs intentionally skip resize).
  const resizeFallback = Boolean(width && !resized && !key.toLowerCase().endsWith('.gif'))
  return c.body(sent.body, 200, {
    'Content-Type': resized ? 'image/webp' : type,
    'Content-Length': String(sent.size),
    'Cache-Control': resizeFallback ? 'public, max-age=60' : 'public, max-age=31536000, immutable',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  })
}

app.get('/files/:tenantId/:shopId/:name', (c) =>
  serveLocalFile(c, `${c.req.param('tenantId')}/${c.req.param('shopId')}/${c.req.param('name')}`),
)
app.get('/files/:shopId/:name', (c) => serveLocalFile(c, `${c.req.param('shopId')}/${c.req.param('name')}`))

app.use(secureHeaders())
app.get('/v1/storefront/pixel-frame', (c) =>
  c.html(pixelFrameHtml(), 200, {
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  }),
)
app.get('/v1/internal/tls-domain', async (c) => {
  const allowed = await domainService.canIssueCertificate(c.req.query('domain') ?? '')
  return allowed ? c.text('OK') : c.notFound()
})
// Public REST API is callable from other origins (storefront, 3rd parties)
app.use('/v1/*', cors())

// --- Better Auth ---
app.on(['GET', 'POST'], '/auth/*', (c) => {
  if (isStorefrontOnlyHost(c)) return c.json({ error: 'Not found' }, 404)
  return auth.handler(c.req.raw)
})

// --- webhooks: plain Hono routes (raw body available via c.req.text()) ---
// app.post('/webhooks/stripe', async (c) => { ... })

// --- oRPC: typed RPC for the TanStack admin ---
app.use('/rpc/*', async (c, next) => {
  if (isStorefrontOnlyHost(c)) return c.json({ error: 'Not found' }, 404)
  const { matched, response } = await rpcHandler.handle(c.req.raw, {
    prefix: `${BASE}/rpc`,
    context: createContext(c.req.raw.headers),
  })
  if (matched) return c.newResponse(response.body, response)
  await next()
})

// --- oRPC: OpenAPI/REST for storefront & 3rd parties ---
// Also serves the spec (/v1/openapi.json) and the API reference (/v1/docs)

app.use('/v1/*', async (c, next) => {
  if (isStorefrontOnlyHost(c)) {
    if (c.req.path.startsWith(`${BASE}/v1/extension/`)) {
      return c.json({ error: 'Not found' }, 404)
    }
    if (c.req.path.startsWith(`${BASE}/v1/admin/`)) {
      const authorization = c.req.header('authorization') ?? ''
      if (!/^bearer\s+\S+/i.test(authorization)) return c.json({ error: 'Forbidden' }, 403)
    }
  }
  const { matched, response } = await openapiHandler.handle(c.req.raw, {
    prefix: `${BASE}/v1`,
    context: createContext(c.req.raw.headers),
  })
  if (matched) {
    if (c.req.path === `${BASE}/v1/openapi.json` && c.req.query('lang') === 'zh-CN') {
      const document = (await response.clone().json()) as OpenApiSpec
      const spec = localizeOpenApiSpec(document, 'zh-CN')
      const headers = new Headers(response.headers)
      headers.delete('content-length')
      headers.delete('content-encoding')
      headers.delete('etag')
      headers.set('content-type', 'application/json; charset=UTF-8')
      return new Response(JSON.stringify(spec), { status: response.status, headers })
    }
    return c.newResponse(response.body, response)
  }
  await next()
})

app.use('/platform/*', async (c, next) => {
  if (isStorefrontOnlyHost(c)) return c.json({ error: 'Not found' }, 404)
  const { matched, response } = await platformOpenapiHandler.handle(c.req.raw, {
    prefix: BASE,
    context: createContext(c.req.raw.headers),
  })
  if (matched) return c.newResponse(response.body, response)
  await next()
})

app.notFound((c) => c.json({ error: 'Not found' }, 404))

const stripPlatformImpersonationRequest = (req: Request) => {
  const cleaned = withoutImpersonationCookie(req.headers)
  if (cleaned === req.headers) return req
  const init: RequestInit & { duplex?: 'half' } = {
    method: req.method,
    headers: cleaned,
    signal: req.signal,
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== null) {
    init.body = req.body
    init.duplex = 'half'
  }
  return new Request(req.url, init)
}

// The Platform origin exposes only its own operations and shared account preferences.
export const platformApp = new Hono().basePath(BASE)
platformApp.use(secureHeaders())
platformApp.on(
  ['GET', 'POST'],
  ['/auth/get-session', '/auth/sign-in/email', '/auth/sign-out', '/auth/change-password'],
  (c) => auth.handler(stripPlatformImpersonationRequest(c.req.raw)),
)
platformApp.use('/rpc/*', async (c, next) => {
  const raw = stripPlatformImpersonationRequest(c.req.raw)
  const { matched, response } = await platformRpcHandler.handle(raw, {
    prefix: `${BASE}/rpc`,
    context: createContext(raw.headers),
  })
  if (matched) return c.newResponse(response.body, response)
  await next()
})
platformApp.use('/platform/*', async (c) => app.fetch(stripPlatformImpersonationRequest(c.req.raw)))

export type App = typeof app
