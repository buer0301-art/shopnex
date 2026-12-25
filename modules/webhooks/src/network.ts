// Outbound requests to addresses a merchant typed in (webhook endpoints, storage buckets): in multi-tenant
// mode they must not reach the platform's own network.
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

const privateRanges = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // includes cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  privateRanges.addSubnet(net, prefix, 'ipv4')
}
// RFC 2544 benchmark range (also used by local TUN/Fake-IP proxies such as Clash/Surge).
// Blocked by default; only opt-in via ALLOW_FAKE_IP_PROXY=true in local development.
const fakeIpRanges = new BlockList()
fakeIpRanges.addSubnet('198.18.0.0', 15, 'ipv4')
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48],
  ['100::', 64], // Discard-Only
  ['2001::', 32], // Teredo
  ['2002::', 16], // 6to4
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  privateRanges.addSubnet(net, prefix, 'ipv6')
}

function extractMappedIpv4(address: string): string | null {
  const clean = address.trim().replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  const dotted = /^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(clean)?.[1]
  if (dotted && isIP(dotted) === 4) return dotted
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(clean)
  if (hex?.[1] && hex[2]) {
    const hi = Number.parseInt(hex[1], 16)
    const lo = Number.parseInt(hex[2], 16)
    return `${String((hi >> 8) & 0xff)}.${String(hi & 0xff)}.${String((lo >> 8) & 0xff)}.${String(lo & 0xff)}`
  }
  return null
}

function isPrivateIpv4(address: string) {
  if (privateRanges.check(address, 'ipv4')) return true
  if (process.env.ALLOW_FAKE_IP_PROXY !== 'true' && fakeIpRanges.check(address, 'ipv4')) return true
  return false
}

export function isPrivateAddress(address: string) {
  const clean = address.trim().replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  const mapped = extractMappedIpv4(clean)
  if (mapped) return isPrivateIpv4(mapped)
  const family = isIP(clean)
  if (family === 6) return privateRanges.check(clean, 'ipv6')
  if (family === 4) return isPrivateIpv4(clean)
  return true
}

/** The addresses of the host; throws when any of them is on a private network */
async function publicAddresses(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error(`${host} resolves to a private network address`)
  }
  return addresses
}

// An early, readable refusal. It is not enough alone: a fetch resolves the host again, so DNS rebinding can answer
// differently the second time. Requests to a merchant's URL go through `publicFetch`, which connects to what was checked.
export async function assertPublicHost(url: URL) {
  await publicAddresses(url)
}

const BODYLESS = new Set([101, 204, 205, 304])
const MAX_BODY_BYTES = 64 * 1024

/**
 * `fetch` for a URL a merchant typed in, in multi-tenant mode: resolves the host once, refuses private addresses and
 * connects to the address it checked (the Host header and TLS name stay those of the URL). Never follows redirects.
 * Answers with at most the first 64 KB of the body.
 */
export async function publicFetch(
  input: URL | string,
  init: {
    method?: string
    headers?: Record<string, string>
    body?: string
    signal?: AbortSignal
    maxBodyBytes?: number
  } = {},
): Promise<Response> {
  const url = new URL(input)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${url.protocol} is not supported`)
  const pinned = (await publicAddresses(url))[0]
  if (!pinned) throw new Error(`${url.hostname} did not resolve`)
  const cap = init.maxBodyBytes ?? MAX_BODY_BYTES
  return new Promise<Response>((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: init.method ?? 'GET',
        headers: init.headers,
        signal: init.signal,
        // The one address that was checked; `all` is what newer Node asks for
        lookup: (_host, options, callback) => {
          const answer = { address: pinned.address, family: pinned.family }
          if ((options as { all?: boolean }).all) (callback as (e: null, a: unknown) => void)(null, [answer])
          else callback(null, answer.address, answer.family)
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          const headers = new Headers()
          for (const [k, v] of Object.entries(res.headers)) {
            for (const value of Array.isArray(v) ? v : v === undefined ? [] : [v]) headers.append(k, value)
          }
          const status = res.statusCode ?? 0
          resolve(
            new Response(BODYLESS.has(status) ? null : Buffer.concat(chunks).subarray(0, cap), {
              status,
              statusText: res.statusMessage,
              headers,
            }),
          )
        }
        res.on('data', (chunk: Buffer) => {
          if (size < cap) {
            chunks.push(chunk)
            size += chunk.length
          }
          if (size >= cap) {
            finish()
            res.destroy()
          }
        })
        res.on('error', (err) => {
          if (!settled) {
            settled = true
            reject(err)
          }
        })
        res.on('end', finish)
      },
    )
    request.on('error', reject)
    request.end(init.body)
  })
}

function isTrustedRootSubdomain(url: URL, rawRootDomain: string | undefined): boolean {
  const value = rawRootDomain?.trim()
  if (!value) return false
  const hasScheme = /^https?:\/\//i.test(value)
  let root: URL
  try {
    root = new URL(hasScheme ? value : `https://${value}`)
  } catch {
    return false
  }
  const host = url.hostname.toLowerCase()
  const rootHost = root.hostname.toLowerCase()
  const hostMatches = host === rootHost || host.endsWith(`.${rootHost}`)
  if (!hostMatches) return false
  if (hasScheme) return url.protocol === root.protocol && url.port === root.port
  return url.protocol === 'http:' || url.protocol === 'https:'
}

/**
 * Fetches a shop's storefront resource safely: allows the operator-configured internal `STOREFRONT_URL` origin
 * and subdomains under the operator-configured `ROOT_DOMAIN` (with redirects disabled), while routing untrusted
 * custom domains in multi-tenant mode through `publicFetch`.
 */
export async function storefrontFetch(
  input: URL | string,
  init: { cache?: RequestCache; signal?: AbortSignal; maxBodyBytes?: number } = {},
): Promise<Response> {
  const url = new URL(input)
  const configured = process.env.STOREFRONT_URL?.trim()
  const trustedOrigin = (() => {
    if (!configured) return null
    try {
      return new URL(configured).origin
    } catch {
      return null
    }
  })()
  const trustedPlatformHost =
    (trustedOrigin !== null && url.origin === trustedOrigin) || isTrustedRootSubdomain(url, process.env.ROOT_DOMAIN)
  if (process.env.TENANCY_MODE !== 'multi' || trustedPlatformHost) {
    return fetch(url, { cache: init.cache, redirect: 'error', signal: init.signal })
  }
  return publicFetch(url, { signal: init.signal, maxBodyBytes: init.maxBodyBytes ?? 2 * 1024 * 1024 })
}
