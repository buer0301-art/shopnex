import { randomUUID } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { isIP } from 'node:net'
import tls from 'node:tls'
import { domainToASCII } from 'node:url'
import { getEffectiveEdgeSettings } from './platform-settings'
import { ROOT_TLDS } from './root-tlds'
import { TenantError } from './tenancy.errors'
import { isPrivateAddress } from '@shopnex/webhooks/network'

export function normalizeRootDomain(input: string) {
  let url: URL
  try {
    const authority = input.trim().replace(/^https?:\/\//i, '')
    if (!/^[^/?#\\]+\/?$/.test(authority)) throw new Error('Domain contains a path')
    url = new URL(input.includes('://') ? input.trim() : `https://${input.trim()}`)
  } catch {
    throw new TenantError('INVALID_INPUT', 'Enter a valid root domain')
  }
  const host = domainToASCII(url.hostname.toLowerCase().replace(/\.$/, ''))
  const labels = host.split('.')
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    host.length > 253 ||
    isIP(host) ||
    labels.length < 2 ||
    !labels.every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    !ROOT_TLDS.has(labels.at(-1) ?? '')
  )
    throw new TenantError('INVALID_INPUT', 'Enter a public root domain without a path')
  return host
}

function resolver() {
  const dns = new Resolver({ timeout: 3000, tries: 1 })
  dns.setServers(['1.1.1.1', '8.8.8.8'])
  return dns
}

export const lookupPlatformTxt = (host: string) => resolver().resolveTxt(host)

export async function lookupPublicAddresses(host: string) {
  if (isIP(host)) return [host]
  const dns = resolver()
  const results = await Promise.allSettled([dns.resolve4(host), dns.resolve6(host)])
  const addresses = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  if (!addresses.length) throw new Error('No public DNS address records found')
  return addresses
}

export async function checkWildcardDns(rootDomain: string) {
  const host = `shopnex-check-${randomUUID().slice(0, 8)}.${rootDomain}`
  const { publicIngress: ingress } = await getEffectiveEdgeSettings()
  const result = { host, expected: [] as string[], actual: [] as string[], error: null as string | null }
  if (!ingress) return { ...result, error: 'PLATFORM_PUBLIC_INGRESS is not configured' }
  try {
    result.expected = await lookupPublicAddresses(ingress)
    result.actual = await lookupPublicAddresses(host)
    if (!result.actual.every((address) => result.expected.includes(address)))
      result.error = 'Wildcard DNS does not point to the configured public ingress'
  } catch (error) {
    result.error = error instanceof Error ? error.message : 'DNS lookup failed'
  }
  return result
}

export async function probeHostSsl(host: string): Promise<{ expiresAt: Date; issuer: string | null }> {
  const [address] = await lookupPublicAddresses(host)
  if (!address || isPrivateAddress(address)) throw new Error('The certificate host must resolve to a public address')
  return new Promise<{ expiresAt: Date; issuer: string | null }>((resolve, reject) => {
    const socket = tls.connect({ host: address, port: 443, servername: host, rejectUnauthorized: true })
    socket.setTimeout(6000, () => socket.destroy(new Error('TLS connection timed out')))
    socket.once('error', reject)
    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate()
      const expires = new Date(peer.valid_to)
      const rawIssuer = peer.issuer?.O ?? peer.issuer?.CN ?? null
      const issuer = Array.isArray(rawIssuer) ? (rawIssuer[0] ?? null) : (rawIssuer ?? null)
      socket.end()
      if (Number.isNaN(expires.getTime())) reject(new Error('Certificate expiry is unavailable'))
      else resolve({ expiresAt: expires, issuer })
    })
  })
}

export async function checkWildcardSsl(rootDomain: string) {
  const host = `shopnex-check-${randomUUID().slice(0, 8)}.${rootDomain}`
  const { expiresAt } = await probeHostSsl(host)
  return expiresAt
}
