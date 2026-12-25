import { randomBytes, randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { db, withAdvisoryLock, type Conn } from '@shopnex/db'
import { addTenantValidityPeriod, shops, tenants, user, type TenantValidityPeriod } from '@shopnex/core/schema'
import { createShop, allocateShopSubdomain, nameSlug, shopTemplateService, tenantService, teamService, TenantError, type StaffAccess } from '@shopnex/tenancy'
import { tenantMembers } from '@shopnex/tenancy/schema'
import { auth } from './index'
import { account } from './auth.schema'

interface CreateTenantInput {
  requestId: string
  name: string
  maxShops?: number
  validityPeriod?: TenantValidityPeriod
  shopName: string
  currency: string
  adminName: string
  adminEmail: string
  subdomain?: string
  templateId?: string | null
}

const PROVISIONING_LOCK = 1937007984

// Never change the name, credentials or sessions of an existing account. A concurrent insert
// of the same email resolves to the winning account and never returns a second password.
async function provisionAccount(tx: Conn, name: string, address: string) {
  const email = address.trim().toLowerCase()
  const find = () => tx.select().from(user).where(eq(sql`lower(${user.email})`, email)).for('update')
  let [existing] = await find()
  if (!existing) {
    const userId = randomUUID()
    const [created] = await tx.insert(user).values({ id: userId, name, email, mustChangePassword: true })
      .onConflictDoNothing({ target: user.email }).returning()
    if (created) {
      const temporaryPassword = randomBytes(24).toString('base64url')
      const password = await (await auth.$context).password.hash(temporaryPassword)
      await tx.insert(account).values({ id: randomUUID(), userId, accountId: userId, providerId: 'credential', password })
      return { userId, temporaryPassword, accountCreated: true }
    }
    ;[existing] = await find()
  }
  if (!existing || existing.banned) throw new TenantError('CONFLICT', 'Account unavailable')
  return { userId: existing.id, temporaryPassword: null, accountCreated: false }
}

type DirectMember = { name: string; email: string } & (
  { role: 'owner' | 'admin' } | { role: 'member'; access: StaffAccess }
)

export async function addDirectMember(actorId: string, tenantId: string, input: DirectMember) {
  return db.transaction(async (tx) => {
    if (input.role === 'member') await tenantService.requireActiveManager(actorId, tenantId, tx, true)
    else {
      await tenantService.requirePlatformAdmin(actorId, tx)
      const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('update')
      if (!tenant) throw new TenantError('NOT_FOUND', 'Tenant not found')
    }
    const { userId, ...result } = await provisionAccount(tx, input.name, input.email)
    const [member] = await tx.insert(tenantMembers).values({ id: randomUUID(), tenantId, userId, role: input.role })
      .onConflictDoNothing().returning()
    if (!member) throw new TenantError('CONFLICT', 'Account already belongs to this tenant')
    if (input.role === 'member') await teamService.replaceAccess(tx, tenantId, userId, input.access)
    await tenantService.recordTenantAudit(tx, actorId, tenantId, 'tenant.member.add', {
      userId, role: input.role, accountCreated: result.accountCreated,
      ...(input.role === 'member' ? { access: input.access } : {}),
    })
    return { member, ...result }
  })
}

export async function createTenant(actorUserId: string, input: CreateTenantInput) {
  return withAdvisoryLock(PROVISIONING_LOCK, () =>
    db.transaction(async (tx) => {
      await tenantService.requirePlatformAdmin(actorUserId, tx)
      const [existing] = await tx.select().from(tenants).where(eq(tenants.id, input.requestId))
      if (existing) {
        const [shop] = await tx.select().from(shops).where(eq(shops.tenantId, existing.id)).orderBy(shops.createdAt).limit(1)
        if (!shop) throw new TenantError('CONFLICT', 'The existing tenant has no initial shop')
        return { tenant: existing, shop, temporaryPassword: null, created: false, accountCreated: false }
      }
      const subdomain = await allocateShopSubdomain(input.shopName, input.requestId, input.subdomain, tx)
      const expiresAt = input.validityPeriod ? addTenantValidityPeriod(new Date(), input.validityPeriod) : null
      const [tenant] = await tx.insert(tenants).values({
        id: input.requestId,
        name: input.name,
        maxShops: input.maxShops,
        expiresAt,
        slug: `${nameSlug(input.name) || 'tenant'}-${input.requestId}`,
      }).returning()
      if (!tenant) throw new Error('Tenant creation returned no row')
      const { userId: ownerId, ...result } = await provisionAccount(tx, input.adminName, input.adminEmail)
      await tx.insert(tenantMembers).values({ id: randomUUID(), tenantId: tenant.id, userId: ownerId, role: 'owner' })
      const shop = await createShop(
        { ownerId, name: input.shopName, currency: input.currency, tenantId: tenant.id, subdomain },
        tx,
      )
      const appliedTemplateId = await shopTemplateService.applyTemplateForNewShop(tx, shop.id, input.templateId)
      const finalShop = appliedTemplateId ? { ...shop, templateId: appliedTemplateId } : shop
      await tenantService.recordTenantAudit(tx, actorUserId, tenant.id, 'tenant.create', {
        shopId: finalShop.id,
        ownerUserId: ownerId,
        maxShops: tenant.maxShops,
        accountCreated: result.accountCreated,
        ...(appliedTemplateId ? { templateId: appliedTemplateId } : {}),
        ...(input.validityPeriod ? { validityPeriod: input.validityPeriod, expiresAt: expiresAt?.toISOString() ?? null } : {}),
      })
      return { tenant, shop: finalShop, ...result, created: true }
    }),
  )
}
