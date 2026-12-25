import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, inArray, ilike, isNotNull, or, sql } from 'drizzle-orm'
import { db, type Conn } from '@shopnex/db'
import { DEFAULT_SHOP_ID, isMultiTenant } from './config'
import { primaryRootDomain } from './platform-domains'
import { invalidateStorefrontResolutionCache } from './resolution-cache'
import { isSubdomainSlug, isUnderRoot, subdomainUrl } from './subdomains'
import { configuredDomains } from './platform-domains'
import { canonicalLanguage } from '@shopnex/languages/contract'
import { likePattern } from './platform'
import { shopDomains, shopMembers, tenantMembers, type ShopRole } from './tenancy.schema'
import { activeTenantCondition, type Shop, shops, tenants } from '@shopnex/core/schema'
import { ensureShopTenantMember, isTenantActive } from './tenants'

// Where a shop's storefront lives.
// - Multi mode: derived, never chosen. The shop's primary verified domain, else its first verified domain, else its
//   <slug>.ROOT_DOMAIN address (when ROOT_DOMAIN is set), otherwise nothing is guessed. The stored column is ignored.
// - Single mode: the saved Storefront URL, else STOREFRONT_URL (`pnpm dev` sets it to the bundled storefront).
// `conn`: pass the transaction when called inside one. The multi mode reads the shop's domains, and a read on `db` inside
// a transaction waits for it for ever on the embedded database (one connection)
export async function withStorefrontUrl<T extends Shop | null>(shop: T, conn: Conn = db): Promise<T> {
  if (!shop) return shop
  if (!isMultiTenant) {
    if (shop.storefrontUrl) return shop
    const fallback = process.env.STOREFRONT_URL?.trim().replace(/\/$/, '')
    return fallback ? { ...shop, storefrontUrl: fallback } : shop
  }
  const domains = await conn
    .select({ domain: shopDomains.domain })
    .from(shopDomains)
    .where(and(eq(shopDomains.shopId, shop.id), isNotNull(shopDomains.verifiedAt)))
    .orderBy(desc(shopDomains.isPrimary), asc(shopDomains.verifiedAt), asc(shopDomains.id))
  const platformDomains = await configuredDomains(conn)
  const domain = domains.find(({ domain }) => !platformDomains.some((root) =>
    isUnderRoot(domain, { host: root.rootDomain, protocol: 'https', port: '' })))
  if (domain)
    return { ...shop, storefrontUrl: `https://${domain.domain}` }
  const root = await primaryRootDomain(conn)
  const derived = root && isSubdomainSlug(shop.subdomain) ? subdomainUrl(shop.subdomain, root) : null
  return { ...shop, storefrontUrl: derived }
}

let defaultShopCreated: Promise<void> | undefined

// Idempotent; the insert runs once per process (the migration also creates it). The row itself is
// read every time, since name/currency can be edited in the admin.
export async function ensureDefaultShop(): Promise<Shop> {
  defaultShopCreated ??= db
    .insert(shops)
    .values({ id: DEFAULT_SHOP_ID, name: process.env.DEFAULT_SHOP_NAME ?? 'My Shop', slug: DEFAULT_SHOP_ID })
    .onConflictDoNothing()
    .then(
      () => {},
      (error) => {
        defaultShopCreated = undefined
        throw error
      },
    )
  await defaultShopCreated
  return (await getShopById(DEFAULT_SHOP_ID))!
}

// Returns null when the shop doesn't exist
export async function updateShop(
  id: string,
  patch: Partial<
    Pick<
      Shop,
      | 'name'
      | 'currency'
      | 'language'
      | 'storefrontUrl'
      | 'seoTitle'
      | 'seoDescription'
      | 'taxesIncluded'
      | 'taxShipping'
      | 'unpaidOrderExpiryHours'
      | 'legalName'
      | 'businessAddress'
      | 'taxId'
      | 'cookieBanner'
      | 'customerAccounts'
      | 'shipToCountries'
      | 'checkoutPhone'
      | 'checkoutCompany'
      | 'checkoutAddress2'
    >
  >,
) {
  // Multi mode derives the Storefront URL from the shop's domains; a shop can't set its own
  const { storefrontUrl: _ignored, ...rest } = patch
  const values = isMultiTenant ? rest : patch
  if (values.language !== undefined) {
    const language = canonicalLanguage(values.language)
    if (!language) throw new Error(`"${values.language}" is not a language tag`)
    values.language = language
  }
  if (Object.keys(values).length === 0) return getShopById(id)
  const [shop] = await db.update(shops).set(values).where(eq(shops.id, id)).returning()
  invalidateStorefrontResolutionCache()
  return withStorefrontUrl(shop ?? null)
}

export async function getShopById(id: string) {
  const [shop] = await db.select().from(shops).where(eq(shops.id, id))
  return withStorefrontUrl(shop ?? null)
}

export async function getFirstShop() {
  const [row] = await db
    .select({ shop: shops })
    .from(shops)
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .where(activeTenantCondition())
    .orderBy(asc(shops.createdAt))
    .limit(1)
  return withStorefrontUrl(row?.shop ?? null)
}

export async function getShopBySlug(slug: string) {
  const [shop] = await db.select().from(shops).where(eq(shops.slug, slug))
  return withStorefrontUrl(shop ?? null)
}

export async function getShopBySubdomain(subdomain: string) {
  const [shop] = await db.select().from(shops).where(eq(shops.subdomain, subdomain))
  return withStorefrontUrl(shop ?? null)
}

export async function getShopByDomain(domain: string) {
  const [row] = await db
    .select({ shop: shops })
    .from(shopDomains)
    .innerJoin(shops, eq(shops.id, shopDomains.shopId))
    .where(and(eq(shopDomains.domain, domain.toLowerCase()), isNotNull(shopDomains.verifiedAt)))
  return withStorefrontUrl(row?.shop ?? null)
}

// Keep the role calculation and the switcher on the same authorization predicate. An explicit
// grant is optional for a tenant manager, but never sufficient without an active tenant membership.
const hasAccess = or(inArray(tenantMembers.role, ['owner', 'admin']), isNotNull(shopMembers.id))
const tenantJoin = (userId: string) => and(eq(tenantMembers.tenantId, shops.tenantId), eq(tenantMembers.userId, userId))
const shopJoin = (userId: string) => and(eq(shopMembers.organizationId, shops.id), eq(shopMembers.userId, userId))

async function effectiveMembership(userId: string, shopId?: string) {
  const [row] = await db
    .select({
      organizationId: shops.id,
      tenantRole: tenantMembers.role,
      role: sql<ShopRole>`case when ${tenantMembers.role} = 'owner' or ${shopMembers.role} = 'owner' then 'owner'
        when ${tenantMembers.role} = 'admin' then 'admin' else ${shopMembers.role} end`,
    })
    .from(shops)
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .innerJoin(tenantMembers, tenantJoin(userId))
    .leftJoin(shopMembers, shopJoin(userId))
    .where(and(activeTenantCondition(), hasAccess, shopId !== undefined ? eq(shops.id, shopId) : undefined))
    .orderBy(sql`coalesce(${shopMembers.createdAt}, ${tenantMembers.createdAt})`, asc(shops.createdAt), asc(shops.id))
    .limit(1)
  return row ?? null
}

export const getMembership = (shopId: string, userId: string) => effectiveMembership(userId, shopId)
export const getFirstMembership = (userId: string) => effectiveMembership(userId)
export async function getEffectiveShopRole(shopId: string, userId: string) {
  return (await getMembership(shopId, userId))?.role ?? null
}

// First member of a shop becomes its owner
export async function addMember(shopId: string, userId: string) {
  return db.transaction(async (tx) => {
    await tx.select({ id: shops.id }).from(shops).where(eq(shops.id, shopId)).for('update')
    await ensureShopTenantMember(shopId, userId, tx)
    const [{ value: existing } = { value: 0 }] = await tx
      .select({ value: count() })
      .from(shopMembers)
      .where(eq(shopMembers.organizationId, shopId))
    await tx
      .insert(shopMembers)
      .values({ id: randomUUID(), organizationId: shopId, userId, role: existing === 0 ? 'owner' : 'member' })
      .onConflictDoNothing()
  })
}

const SWITCHER_LIMIT = 100

// The shops the admin's shop switcher offers: the user's own, or every shop for a super admin.
// `search` narrows them to a name or slug containing it, so a shop past the first 100 by name can still be found.
// A super admin also sees each shop's owner email and can search by it: many shops keep the default name, and the owner
// is how they tell them apart. Members get no email (null).
// Empty in single mode (there is one shop, nothing to switch).
export async function listSwitchableShops(userId: string, superAdmin: boolean, search?: string) {
  if (!isMultiTenant) return []
  const term = search?.trim()
  const ownerEmail = superAdmin
    ? sql<string | null>`(select u.email from shop_members sm inner join "user" u on u.id = sm.user_id
        where sm.shop_id = shops.id and sm.role = 'owner' order by sm.created_at limit 1)`
    : sql<string | null>`null`
  const pattern = term ? likePattern(term) : undefined
  const matches = pattern ? or(
    ilike(shops.name, pattern), ilike(shops.subdomain, pattern), ilike(shops.slug, pattern),
    ilike(tenants.name, pattern), superAdmin ? sql`${ownerEmail} ilike ${pattern}` : undefined,
  ) : undefined
  return db
    .select({
      id: shops.id, name: shops.name, subdomain: shops.subdomain, status: shops.status, ownerEmail,
      tenantId: shops.tenantId, tenantName: tenants.name,
    })
    .from(shops)
    .innerJoin(tenants, eq(tenants.id, shops.tenantId))
    .leftJoin(tenantMembers, tenantJoin(userId))
    .leftJoin(shopMembers, shopJoin(userId))
    .where(and(activeTenantCondition(), superAdmin ? undefined : and(isNotNull(tenantMembers.id), hasAccess), matches))
    .orderBy(asc(tenants.name), asc(shops.tenantId), asc(shops.name), asc(shops.id))
    .limit(SWITCHER_LIMIT)
}

// Whether the user may act in the shop: a member, or a super admin (who acts in shops they aren't members of). False when the
// shop doesn't exist. Switching a session to it is @shopnex/auth's setActiveShop, which asks this.
export async function canActInShop(input: { userId: string; superAdmin: boolean; shopId: string }) {
  if (!input.superAdmin) return Boolean(await getMembership(input.shopId, input.userId))
  const shop = await getShopById(input.shopId)
  return shop !== null && (await isTenantActive(shop))
}

// The browser and payment provider must agree on the same checkout origin. In multi mode
// withStorefrontUrl derives it exclusively from verified domains and the assigned subdomain
// (where the platform proxy serves /checkout/* alongside the storefront); single-shop installs
// may point STOREFRONT_URL at a separate dev server or external headless host, so they use APP_URL.
export function hostedCheckoutUrl(storefrontUrl: string | null, token: string) {
  const base =
    (isMultiTenant && storefrontUrl) || process.env.APP_URL || process.env.BETTER_AUTH_URL || 'http://localhost:3000'
  return new URL('/checkout/' + encodeURIComponent(token), base).href
}
