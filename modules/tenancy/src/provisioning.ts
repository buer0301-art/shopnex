import { randomUUID } from 'node:crypto'
import { eq, or } from 'drizzle-orm'
import { channelService } from '@shopnex/channels'
import { seedDefaultMenu } from '@shopnex/content'
import { db, type Conn } from '@shopnex/db'
import { isOpenSignup } from './config'
import { shopMembers, tenantMembers } from './tenancy.schema'
import { shops, tenants, user } from '@shopnex/core/schema'
import { ensureShopTenantMember } from './tenants'
import { isSubdomainSlug } from './subdomains'
import { TenantError } from './tenancy.errors'
import { applyTemplateForNewShop } from './shop-templates'

const DEFAULT_CURRENCY = 'USD'

// Named like the single-store shop until the owner names it in /admin/welcome
export const NEW_SHOP_NAME = 'My Shop'

export const nameSlug = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48)
    .replace(/-$/, '')

export async function allocateShopSubdomain(
  name: string,
  requestId: string,
  requested: string | undefined,
  conn: Conn,
) {
  const base = nameSlug(name) || 'shop'
  let subdomain = requested ?? base
  if (!isSubdomainSlug(subdomain)) {
    if (requested !== undefined) throw new TenantError('INVALID_INPUT', 'Choose a valid shop subdomain')
    subdomain = `shop-${requestId.replaceAll('-', '')}`
  }
  const [used] = await conn
    .select({ id: shops.id })
    .from(shops)
    .where(or(eq(shops.subdomain, subdomain), eq(shops.slug, subdomain)))
  if (used) {
    if (requested !== undefined) throw new TenantError('CONFLICT', 'This shop subdomain is already in use')
    subdomain = `${base.slice(0, 30).replace(/-$/, '')}-${requestId.replaceAll('-', '')}`
  }
  return subdomain
}

// A shop's slug is its subdomain and never changes, so it is a random handle ("shop-4f2a9c1e"), not made from the name
// the owner may change. A clash is not expected; the unique index still decides if two sign-ups race.
async function randomSlug(conn: Pick<typeof db, 'select'>) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = `shop-${randomUUID().replaceAll('-', '').slice(0, 8)}`
    const [taken] = await conn.select({ id: shops.id }).from(shops).where(eq(shops.slug, slug))
    if (!taken) return slug
  }
  return `shop-${randomUUID().replaceAll('-', '').slice(0, 16)}`
}

/**
 * A new shop for `ownerId`: the owner membership, and the default menus (content's). Shipping rates and payment methods are real
 * settings the owner chooses (the Home checklist points to them), so none are made up here. The Online Store channel
 * is created here too, so products added right away are published on it; the first theme is created on first use.
 */
export async function createShop(
  input: { id?: string; ownerId: string; name: string; currency?: string; tenantId?: string; subdomain?: string },
  conn?: Conn,
) {
  const name = input.name.trim()
  if (input.subdomain !== undefined && !isSubdomainSlug(input.subdomain))
    throw new TenantError('INVALID_INPUT', 'Choose a valid, available shop subdomain')
  const provision = async (tx: Conn) => {
    const id = input.id ?? randomUUID()
    const slug = input.subdomain ?? (await randomSlug(tx))
    const [shop] = await tx
      .insert(shops)
      .values({
        id,
        name,
        slug,
        subdomain: slug,
        tenantId: input.tenantId,
        currency: input.currency ?? DEFAULT_CURRENCY,
      })
      .returning()
    await ensureShopTenantMember(id, input.ownerId, tx)
    await tx.insert(shopMembers).values({ id: randomUUID(), organizationId: id, userId: input.ownerId, role: 'owner' })
    await seedDefaultMenu(tx, id)
    // Make the Online Store now: it's otherwise created on first use, after the first products are added,
    // and a product is only auto-published on channels that already exist
    await channelService.getDefault(id, tx)
    return shop!
  }
  return conn ? provision(conn) : db.transaction(provision)
}

// Signup and the recovery card use the same transaction. Lock the account before checking
// membership so simultaneous submissions cannot create a second tenant or evade a suspension.
export async function createPersonalTenant(userId: string) {
  if (!isOpenSignup) throw new TenantError('FORBIDDEN', 'Creating shops is disabled')
  return db.transaction(async (tx) => {
    const [owner] = await tx.select().from(user).where(eq(user.id, userId)).for('update')
    if (!owner || owner.banned || owner.mustChangePassword) throw new TenantError('FORBIDDEN', 'Active account required')
    const [existing] = await tx.select({ id: tenantMembers.id }).from(tenantMembers).where(eq(tenantMembers.userId, userId)).limit(1)
    if (existing) return null
    const tenantId = randomUUID()
    await tx.insert(tenants).values({ id: tenantId, name: owner.name || NEW_SHOP_NAME, slug: `tenant-${tenantId}` })
    await tx.insert(tenantMembers).values({ id: randomUUID(), tenantId, userId, role: 'owner' })
    const shop = await createShop({ ownerId: userId, name: NEW_SHOP_NAME, tenantId }, tx)
    const appliedTemplateId = await applyTemplateForNewShop(tx, shop.id)
    return appliedTemplateId ? { ...shop, templateId: appliedTemplateId } : shop
  })
}
