import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { DEFAULT_TENANT_ID, shops, tenants } from '@shopnex/core/schema'
import { adminAuditLogs, platformDomains, shopDomains, shopMembers, tenantMembers } from '../src/tenancy.schema'

process.env.TENANCY_MODE = 'multi'
process.env.ROOT_DOMAIN = 'shops.example.test'
const fx = await import('./fixtures')
const tenancy = await import('../src')
const { getMembership } = await import('../src/shops')
const { storefrontKeyService } = await import('@shopnex/channels')
const { db, eq } = fx
const madeTenants: string[] = []

before(async () => {
  await fx.prepareDatabase()
  await db
    .insert(platformDomains)
    .values({
      id: 'verified-root',
      rootDomain: 'shops.example.test',
      status: 'verified',
      isPrimary: true,
      verifiedAt: new Date(),
    })
})
async function cleanup() {
  await db.delete(adminAuditLogs)
  await fx.cleanup()
  for (const id of madeTenants.splice(0)) await db.delete(tenants).where(eq(tenants.id, id))
}
beforeEach(cleanup)
after(cleanup)

async function tenantShop() {
  const id = `t-${fx.unique()}`
  await db.insert(tenants).values({ id, name: id, slug: id })
  madeTenants.push(id)
  return fx.shop({ tenantId: id })
}

test('tenant membership and shop authorization are both required, with no cross-shop or cross-tenant grants', async () => {
  const user = await fx.user()
  const shop = await tenantShop()
  const sibling = await fx.shop({ tenantId: shop.tenantId })
  const other = await tenantShop()
  await fx.member(shop.id, user.id, 'admin')
  assert.equal((await tenancy.resolveAdminShop({ userId: user.id, activeShopId: shop.id }))?.role, 'admin')
  for (const denied of [sibling, other]) {
    assert.equal(await tenancy.resolveAdminShop({ userId: user.id, activeShopId: denied.id }), null)
    assert.equal(await tenancy.canActInShop({ userId: user.id, shopId: denied.id, superAdmin: false }), false)
  }
  await db.delete(tenantMembers).where(eq(tenantMembers.userId, user.id))
  assert.ok((await db.select().from(shopMembers).where(eq(shopMembers.userId, user.id))).length)
  assert.equal(await getMembership(shop.id, user.id), null)
  assert.equal(await tenancy.getFirstMembership(user.id), null)
  assert.deepEqual(await tenancy.listSwitchableShops(user.id, false), [])
})

test('suspended and archived tenants block sessions, switching, hosts, publishable keys and secret tokens until restored', async () => {
  const user = await fx.user()
  const shop = await tenantShop()
  await fx.member(shop.id, user.id, 'owner')
  const domain = `custom-${fx.unique()}.example.test`
  await db.insert(shopDomains).values({ id: fx.unique(), shopId: shop.id, domain, verifiedAt: new Date() })
  const key = await storefrontKeyService.create(shop.id, 'Web', undefined, db)
  const token = await tenancy.createApiToken(shop.id, { name: 'API', scopes: ['read_products'], createdById: user.id })
  const headers = [
    new Headers({ host: `${shop.subdomain}.shops.example.test` }),
    new Headers({ host: domain }),
    new Headers({ [tenancy.PUBLISHABLE_KEY_HEADER]: key.token }),
  ]
  for (const status of ['suspended', 'archived'] as const) {
    await db.update(tenants).set({ status }).where(eq(tenants.id, shop.tenantId))
    for (const superAdmin of [false, true]) {
      assert.equal(await tenancy.resolveAdminShop({ userId: user.id, activeShopId: shop.id, superAdmin }), null)
      assert.equal(await tenancy.canActInShop({ userId: user.id, shopId: shop.id, superAdmin }), false)
      assert.ok(!(await tenancy.listSwitchableShops(user.id, superAdmin)).some((s) => s.id === shop.id))
    }
    for (const request of headers) assert.equal((await tenancy.resolveStorefrontShop(request)).ok, false)
    assert.equal(await tenancy.resolveApiToken(token.token), null)
  }
  await db.update(tenants).set({ status: 'active' }).where(eq(tenants.id, shop.tenantId))
  assert.ok(await tenancy.resolveAdminShop({ userId: user.id, activeShopId: shop.id }))
  for (const request of headers) assert.equal((await tenancy.resolveStorefrontShop(request)).ok, true)
  assert.ok(await tenancy.resolveApiToken(token.token))
})

test('the first active membership is selected when the oldest tenant is suspended', async () => {
  const user = await fx.user()
  const older = await tenantShop()
  const active = await tenantShop()
  await fx.member(older.id, user.id, 'member', new Date('2026-01-01'))
  await fx.member(active.id, user.id, 'member', new Date('2026-02-01'))
  await db
    .update(shops)
    .set({ createdAt: new Date('2026-01-01') })
    .where(eq(shops.id, older.id))
  await db
    .update(shops)
    .set({ createdAt: new Date('2026-02-01') })
    .where(eq(shops.id, active.id))
  await db.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, older.tenantId))
  assert.equal((await tenancy.resolveAdminShop({ userId: user.id }))?.shop.id, active.id)
  const superadmin = await fx.user({ role: 'superadmin' })
  assert.equal((await tenancy.resolveAdminShop({ userId: superadmin.id, superAdmin: true }))?.shop.id, active.id)
})

test('shop provisioning keeps the tenant and its basic membership in the same transaction', async () => {
  const owner = await fx.user()
  const existing = await tenantShop()
  const shop = await tenancy.createShop({ ownerId: owner.id, name: 'Second shop', tenantId: existing.tenantId })
  try {
    assert.equal(shop.tenantId, existing.tenantId)
    assert.equal(shop.subdomain, shop.slug)
    assert.equal((await getMembership(shop.id, owner.id))?.role, 'owner')
    const [member] = await db.select().from(tenantMembers).where(eq(tenantMembers.userId, owner.id))
    assert.equal(member?.role, 'member')
    await db.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, existing.tenantId))
    const before = await db.select({ id: shops.id }).from(shops)
    await assert.rejects(tenancy.createShop({ ownerId: owner.id, name: 'Refused', tenantId: existing.tenantId }))
    assert.deepEqual(await db.select({ id: shops.id }).from(shops), before)
  } finally {
    await db.delete(shops).where(eq(shops.id, shop.id))
  }
})

test('only an active superadmin can explicitly assign the default tenant owner, idempotently and with an audit', async () => {
  const actor = await fx.user({ role: 'superadmin' })
  const banned = await fx.user({ role: 'superadmin', banned: true })
  const owner = await fx.user()
  for (const id of [owner.id, banned.id, 'unknown']) {
    await assert.rejects(tenancy.assignDefaultTenantOwner(id, owner.id), { code: 'FORBIDDEN' })
  }
  await assert.rejects(tenancy.assignDefaultTenantOwner(actor.id, 'unknown'), { code: 'NOT_FOUND' })
  const assigned = await tenancy.assignDefaultTenantOwner(actor.id, owner.id)
  assert.equal(assigned.tenantId, DEFAULT_TENANT_ID)
  assert.equal(assigned.role, 'owner')
  assert.deepEqual(await tenancy.assignDefaultTenantOwner(actor.id, owner.id), assigned)
  assert.equal((await db.select().from(adminAuditLogs)).length, 1)
  assert.deepEqual(await db.select().from(shopMembers).where(eq(shopMembers.userId, owner.id)), [])
})
