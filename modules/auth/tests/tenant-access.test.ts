import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { shops, tenants } from '@shopnex/core/schema'
import { shopInvitations, shopMembers, tenantMembers } from '@shopnex/tenancy/schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
delete process.env.OPEN_SIGNUP
process.env.SHOPNEX_SECRET = 'tenant-access-test-secret-0123456789'
process.env.APP_URL = 'http://localhost:3000'
const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { auth, withSignUpAllowed } = await import('../src')
const { session } = await import('../src/auth.schema')
const ORIGIN = 'http://localhost:3000'
let cookie = ''
let userId = ''

before(async () => {
  await prepareDatabase()
  const { user } = await withSignUpAllowed(() =>
    auth.api.signUpEmail({
      body: { name: 'Tenant user', email: 'tenant-user@example.test', password: 'correct-horse-battery' },
    }),
  )
  userId = user.id
  const { headers } = await auth.api.signInEmail({
    body: { email: user.email, password: 'correct-horse-battery' },
    returnHeaders: true,
  })
  cookie = headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  await db.insert(tenants).values({ id: 'tenant-a', slug: 'tenant-a', name: 'Tenant A' })
  await db
    .insert(shops)
    .values({ id: 'shop-a', slug: 'shop-a', name: 'Shop A', tenantId: 'tenant-a', subdomain: 'shop-a' })
  await db.insert(tenantMembers).values({ id: 'tenant-member', tenantId: 'tenant-a', userId })
  await db.insert(shopMembers).values({ id: 'shop-member', organizationId: 'shop-a', userId, role: 'admin' })
})
after(() => {
  setImmediate(() => process.exit())
})

const get = (path: string) =>
  auth.handler(
    new Request(`${ORIGIN}/api/auth/organization/${path}`, {
      headers: { origin: ORIGIN, cookie },
    }),
  )

test('Better Auth organization reads also require an active tenant and both membership levels', async () => {
  assert.equal((await get('get-organization?organizationId=shop-a')).status, 200)
  assert.equal(((await (await get('list')).json()) as unknown[]).length, 1)
  for (const status of ['suspended', 'archived'] as const) {
    await db.update(tenants).set({ status }).where(eq(tenants.id, 'tenant-a'))
    for (const path of [
      'get-organization?organizationId=shop-a',
      'get-full-organization?organizationSlug=shop-a',
      'list-members?organizationId=shop-a',
    ])
      assert.equal((await get(path)).status, 403, path)
    assert.deepEqual(await (await get('list')).json(), [])
  }
  await db.update(tenants).set({ status: 'active' }).where(eq(tenants.id, 'tenant-a'))
  assert.equal((await get('get-organization?organizationId=shop-a')).status, 200)
  await db.delete(tenantMembers).where(eq(tenantMembers.id, 'tenant-member'))
  assert.equal((await get('get-organization?organizationId=shop-a')).status, 403)
  assert.deepEqual(await (await get('list')).json(), [])
})

test('legacy invitations grant no access even to active tenant members', async () => {
  await db.delete(shopMembers).where(eq(shopMembers.id, 'shop-member'))
  await db.insert(shopInvitations).values({
    id: 'invite',
    organizationId: 'shop-a',
    inviterId: userId,
    email: 'tenant-user@example.test',
    role: 'member',
    status: 'pending',
    expiresAt: new Date(Date.now() + 60_000),
  })
  const accept = () =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth/organization/accept-invitation`, {
        method: 'POST',
        headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ invitationId: 'invite' }),
      }),
    )
  assert.equal((await accept()).status, 403)
  assert.equal((await db.select().from(shopInvitations).where(eq(shopInvitations.id, 'invite')))[0]?.status, 'pending')
  assert.deepEqual(await db.select().from(tenantMembers).where(eq(tenantMembers.userId, userId)), [])
  await db.insert(tenantMembers).values({ id: 'tenant-member', tenantId: 'tenant-a', userId })
  await db.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, 'tenant-a'))
  assert.equal((await accept()).status, 403)
  await db.update(tenants).set({ status: 'active' }).where(eq(tenants.id, 'tenant-a'))
  assert.equal((await accept()).status, 403)
  assert.deepEqual(await db.select().from(shopMembers).where(eq(shopMembers.userId, userId)), [])
  assert.equal((await db.select().from(shopInvitations).where(eq(shopInvitations.id, 'invite')))[0]?.status, 'pending')
})

test('ignored query parameters cannot redirect the tenant authorization check', async () => {
  await db.insert(shops).values({ id: 'decoy', slug: 'decoy', subdomain: 'decoy', name: 'Active shop' })
  await db.insert(tenantMembers).values({ id: 'decoy-tenant-member', tenantId: 'default', userId })
  await db.insert(shopMembers).values({ id: 'decoy-member', organizationId: 'decoy', userId, role: 'owner' })
  await db.update(session).set({ activeOrganizationId: 'shop-a' }).where(eq(session.userId, userId))
  await db.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, 'tenant-a'))
  assert.equal((await get('get-active-member?organizationId=decoy')).status, 403)
  assert.equal((await get('list-invitations?organizationId=shop-a&organizationSlug=decoy')).status, 403)
  const response = await auth.handler(
    new Request(`${ORIGIN}/api/auth/organization/has-permission?organizationId=decoy`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: 'shop-a', permissions: { member: ['create'] } }),
    }),
  )
  assert.equal(response.status, 403)
})
