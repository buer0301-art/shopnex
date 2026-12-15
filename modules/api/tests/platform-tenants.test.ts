import assert from 'node:assert/strict'
import { before, test, after } from 'node:test'
import { eq } from 'drizzle-orm'
import { tenants, shops, user } from '@shopnex/core/schema'
import { adminAuditLogs, shopMembers, tenantMembers } from '@shopnex/tenancy/schema'
import { sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'

process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.SHOPNEX_SECRET = 'platform-tenants-tests-0123456789'
process.env.APP_URL = 'http://localhost:3000'
delete process.env.OPEN_SIGNUP
const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { auth, withSignUpAllowed } = await import('@shopnex/auth')
const { app, platformApp } = await import('../src')
let platformCookie = ''
let tenantCookie = ''
let ownerId = ''
let memberId = ''
let superadminId = ''

async function account(name: string, role = 'user') {
  const { user: created } = await withSignUpAllowed(() =>
    auth.api.signUpEmail({
      body: { name, email: `${name}@example.test`, password: 'correct-horse-battery' },
    }),
  )
  await db.update(user).set({ role }).where(eq(user.id, created.id))
  const { headers } = await auth.api.signInEmail({
    body: { email: created.email, password: 'correct-horse-battery' },
    returnHeaders: true,
  })
  return {
    id: created.id,
    cookie: headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; '),
  }
}

before(async () => {
  await prepareDatabase()
  const platform = await account('platform', 'superadmin')
  platformCookie = platform.cookie
  superadminId = platform.id
  const owner = await account('owner')
  tenantCookie = owner.cookie
  ownerId = owner.id
  memberId = (await account('member')).id
  await db.insert(tenants).values([
    { id: 'a', slug: 'tenant-a', name: 'Tenant A' },
    { id: 'b', slug: 'tenant-b', name: 'Tenant B' },
  ])
  await db.insert(tenantMembers).values({ id: 'owner-a', tenantId: 'a', userId: ownerId, role: 'owner' })
  await db.insert(shops).values([
    { id: 'a-1', tenantId: 'a', slug: 'a-1', subdomain: 'a-1', name: 'Shop A1' },
    { id: 'a-2', tenantId: 'a', slug: 'a-2', subdomain: 'a-2', name: 'Shop A2' },
    { id: 'b-1', tenantId: 'b', slug: 'b-1', subdomain: 'b-1', name: 'Shop B1' },
  ])
})
after(() => {
  setImmediate(() => process.exit())
})

const request = (path: string, cookie = platformCookie, method = 'GET', body?: unknown) =>
  app.request(`http://localhost:3000/api/${path}`, {
    method,
    headers: { cookie, origin: 'http://localhost:3000', 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

test('admin language is stored per account and visible through both apps', async () => {
  const path = 'v1/admin/me/preferences'
  assert.equal((await request(path, '')).status, 401)
  assert.equal((await request(path, tenantCookie, 'PUT', { locale: 'de' })).status, 400)
  assert.deepEqual(await (await request(path, tenantCookie)).json(), { locale: null })
  const update = await request(path, tenantCookie, 'PUT', { locale: 'zh-CN', userId: superadminId })
  assert.equal(update.status, 200)
  assert.deepEqual(await update.json(), { locale: 'zh-CN' })
  assert.deepEqual(await (await request(path)).json(), { locale: null })

  const { headers } = await auth.api.signInEmail({
    body: { email: 'owner@example.test', password: 'correct-horse-battery' },
    returnHeaders: true,
  })
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  const result = await platformApp.request('/api/rpc/admin/me/preferences/get', { method: 'POST', headers: { cookie } })
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { json: { locale: 'zh-CN' } })
})

test('Platform API authorizes the platform role independently of active shop access', async () => {
  assert.equal((await request('platform/tenants', '')).status, 401)
  assert.equal((await request('platform/tenants', tenantCookie)).status, 403)
  assert.equal((await request('platform/tenants')).status, 200)
  assert.equal((await request('platform/tenants/a/suspend', platformCookie, 'POST', {})).status, 200)
  assert.equal((await request('platform/tenants/a/suspend', platformCookie, 'POST', {})).status, 200)
  await db.update(tenants).set({ status: 'suspended' })
  assert.equal((await request('platform/tenants/a/resume', platformCookie, 'POST', {})).status, 200)
  assert.equal((await request('platform/tenants/a/archive', platformCookie, 'POST', {})).status, 200)
  assert.equal((await request('platform/tenants/a/restore', platformCookie, 'POST', {})).status, 200)
  const audit = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.actorUserId, superadminId))
  assert.deepEqual(
    audit.map((entry) => entry.action),
    ['tenant.suspend', 'tenant.resume', 'tenant.archive', 'tenant.restore'],
  )
  const response = await request('platform/tenants?status=active&search=Tenant&limit=1')
  const page = (await response.json()) as { items: unknown[]; total: number }
  assert.equal(page.items.length, 1)
  assert.equal(page.total, 1)
})

test('direct staff grants are tenant-scoped, atomic and preserve existing accounts', async () => {
  const prefix = 'v1/admin/tenants/a/members'
  const path = `${prefix}/${memberId}`
  const access = [
    { shopId: 'a-1', role: 'admin' },
    { shopId: 'a-2', role: 'member' },
  ]
  const add = { name: 'Existing staff', email: ' MEMBER@example.test ', access }
  assert.equal((await request('v1/admin/tenants/b/members', tenantCookie)).status, 403)
  const result = await request(prefix, tenantCookie, 'POST', add)
  assert.equal(result.status, 200)
  const linked = await result.json()
  assert.equal(linked.member.userId, memberId)
  assert.equal(linked.accountCreated, false)
  assert.equal(linked.temporaryPassword, null)
  assert.equal((await request(prefix, tenantCookie, 'POST', add)).status, 409)
  const grants = () =>
    db
      .select({ shopId: shopMembers.organizationId, role: shopMembers.role })
      .from(shopMembers)
      .where(eq(shopMembers.userId, memberId))
      .orderBy(shopMembers.organizationId)
  assert.deepEqual(await grants(), access)
  for (const invalid of [[], [access[0], access[0]], [{ shopId: 'b-1', role: 'admin' }]]) {
    assert.equal((await request(`${path}/shops`, tenantCookie, 'PUT', { access: invalid })).status, 400)
    assert.deepEqual(await grants(), access)
  }
  assert.equal((await request(`${path}/shops`, tenantCookie, 'PUT', { access: access.slice(1) })).status, 200)
  assert.deepEqual(await grants(), access.slice(1))
  assert.equal((await request(`${prefix}/${ownerId}`, tenantCookie, 'DELETE')).status, 403)
  const lastOwner = `platform/tenants/a/members/${ownerId}`
  assert.equal((await request(lastOwner, platformCookie, 'PATCH', { role: 'admin' })).status, 409)
  assert.equal((await request(lastOwner, platformCookie, 'DELETE')).status, 409)
  const other = await request('platform/tenants/b/members', platformCookie, 'POST', {
    name: 'Existing staff',
    email: add.email,
    role: 'admin',
  })
  assert.equal(other.status, 200)
  assert.equal((await request(`${path}/reset-password`, tenantCookie, 'POST', {})).status, 403)
  assert.equal((await request(path, tenantCookie, 'DELETE')).status, 200)
  assert.deepEqual(await grants(), [])
  const remaining = await db.select().from(tenantMembers).where(eq(tenantMembers.userId, memberId))
  assert.deepEqual(
    remaining.map((row) => row.tenantId),
    ['b'],
  )
  const login = await auth.api.signInEmail({
    body: { email: 'member@example.test', password: 'correct-horse-battery' },
  })
  assert.equal(login.user.id, memberId)
})

test('staff password resets invalidate sessions, require a new password and are audited', async () => {
  const staff = await account('reset-target')
  const prefix = 'v1/admin/tenants/a/members'
  const add = { name: 'Staff', email: 'reset-target@example.test', access: [{ shopId: 'a-1', role: 'member' }] }
  assert.equal((await request(prefix, tenantCookie, 'POST', add)).status, 200)
  assert.equal((await request('v1/admin/shop', staff.cookie)).status, 200)
  const result = await request(`${prefix}/${staff.id}/reset-password`, tenantCookie, 'POST', {})
  assert.equal(result.status, 200)
  const { temporaryPassword } = await result.json()
  assert.ok(temporaryPassword)
  assert.equal((await request('v1/admin/shop', staff.cookie)).status, 401)
  const [target] = await db.select().from(user).where(eq(user.id, staff.id))
  assert.equal(target?.mustChangePassword, true)
  const entries = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.action, 'staff.reset_password'))
  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.actorUserId, ownerId)
  assert.ok(!JSON.stringify(entries).includes(temporaryPassword))
})

test('tenant provisioning is atomic, retry-safe, and returns the temporary password once', async () => {
  const input = {
    requestId: randomUUID(),
    name: 'New tenant',
    shopName: 'Fashion',
    currency: 'USD',
    adminName: 'Demo owner',
    adminEmail: 'new-owner@example.test',
    subdomain: 'fashion',
  }
  const responses = await Promise.all([
    request('platform/tenants', platformCookie, 'POST', input),
    request('platform/tenants', platformCookie, 'POST', input),
  ])
  for (const response of responses) assert.equal(response.status, 200)
  const results = (await Promise.all(responses.map((response) => response.json()))) as {
    tenant: { id: string }
    shop: { id: string }
    temporaryPassword: string | null
    created: boolean
  }[]
  assert.equal(results.filter((result) => result.created).length, 1)
  const created = results.find((result) => result.created)!
  assert.ok(created.temporaryPassword)
  assert.equal(results.find((result) => !result.created)!.temporaryPassword, null)
  const [owner] = await db.select().from(user).where(eq(user.email, input.adminEmail))
  assert.equal(owner?.mustChangePassword, true)
  assert.equal((await db.select().from(shops).where(eq(shops.tenantId, input.requestId))).length, 1)
  assert.equal((await db.select().from(tenantMembers).where(eq(tenantMembers.userId, owner!.id)))[0]?.role, 'owner')
  assert.equal((await db.select().from(shopMembers).where(eq(shopMembers.userId, owner!.id)))[0]?.role, 'owner')
  const [audit] = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.tenantId, input.requestId))
  assert.ok(!JSON.stringify(audit).includes(created.temporaryPassword))
  const duplicate = { ...input, requestId: randomUUID() }
  assert.equal((await request('platform/tenants', platformCookie, 'POST', duplicate)).status, 409)
  assert.deepEqual(await db.select().from(tenants).where(eq(tenants.id, duplicate.requestId)), [])
  const forbiddenSlug = {
    ...input,
    requestId: randomUUID(),
    adminEmail: 'invalid-slug@example.test',
    subdomain: 'platform',
  }
  assert.equal((await request('platform/tenants', platformCookie, 'POST', forbiddenSlug)).status, 400)
  const lateFailure = { ...input, requestId: randomUUID(), adminEmail: 'rollback@example.test', subdomain: 'rollback' }
  await db.execute(sql`CREATE FUNCTION fail_tenant_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action = 'tenant.create' THEN RAISE EXCEPTION 'Test tenant provisioning failure'; END IF; RETURN NEW; END $$`)
  await db.execute(
    sql`CREATE TRIGGER fail_tenant_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION fail_tenant_audit()`,
  )
  try {
    assert.equal((await request('platform/tenants', platformCookie, 'POST', lateFailure)).status, 500)
    assert.deepEqual(await db.select().from(tenants).where(eq(tenants.id, lateFailure.requestId)), [])
    assert.deepEqual(await db.select().from(user).where(eq(user.email, lateFailure.adminEmail)), [])
    assert.deepEqual(await db.select().from(shops).where(eq(shops.subdomain, lateFailure.subdomain)), [])
  } finally {
    await db.execute(sql`DROP TRIGGER fail_tenant_audit ON admin_audit_logs`)
    await db.execute(sql`DROP FUNCTION fail_tenant_audit()`)
  }
  assert.equal((await request('platform/tenants', platformCookie, 'POST', lateFailure)).status, 200)

  const signedIn = await auth.api.signInEmail({
    body: { email: input.adminEmail, password: created.temporaryPassword },
    returnHeaders: true,
  })
  const temporaryCookie = signedIn.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  assert.equal((await request('v1/admin/shop', temporaryCookie)).status, 403)
  assert.equal((await request('auth/organization/list', temporaryCookie)).status, 403)
  assert.equal(
    (
      await request('auth/change-password', temporaryCookie, 'POST', {
        currentPassword: 'wrong-password',
        newPassword: 'new-owner-password-123',
      })
    ).status,
    400,
  )
  assert.equal((await db.select().from(user).where(eq(user.id, owner!.id)))[0]?.mustChangePassword, true)
  assert.equal(
    (
      await request('auth/change-password', temporaryCookie, 'POST', {
        currentPassword: created.temporaryPassword,
        newPassword: created.temporaryPassword,
      })
    ).status,
    400,
  )
  const changed = await request('auth/change-password', temporaryCookie, 'POST', {
    currentPassword: created.temporaryPassword,
    newPassword: 'new-owner-password-123',
  })
  assert.equal(changed.status, 200)
  assert.equal((await db.select().from(user).where(eq(user.id, owner!.id)))[0]?.mustChangePassword, false)
  assert.equal((await request('v1/admin/shop', temporaryCookie)).status, 401)
  const updatedCookie = changed.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  assert.equal((await request('v1/admin/shop', updatedCookie)).status, 200)
})

test('only tenant managers create branches, with scoped cloning and retry-safe quotas', async () => {
  const path = 'v1/admin/tenants/a/shops'
  const input = { requestId: randomUUID(), name: 'Second shop', currency: 'EUR' }
  assert.equal((await request('platform/tenants/a/shops', platformCookie, 'POST', input)).status, 404)
  assert.equal((await request(path, platformCookie, 'POST', input)).status, 403)
  const clone = { sourceShopId: 'b-1', catalog: true, fields: true, themes: true }
  assert.equal((await request(path, tenantCookie, 'POST', { ...input, clone })).status, 400)
  const first = await request(path, tenantCookie, 'POST', { ...input, clone: { ...clone, sourceShopId: 'a-1' } })
  assert.equal(first.status, 200)
  const created = await first.json()
  assert.equal(created.tenantId, 'a')
  assert.equal(created.id, input.requestId)
  assert.equal(created.subdomain, 'second-shop')
  assert.equal(
    (await request(path, tenantCookie, 'POST', { ...input, requestId: randomUUID(), subdomain: created.subdomain }))
      .status,
    409,
  )
  assert.equal(
    (await request('platform/tenants/a', platformCookie, 'PATCH', { name: 'Tenant A', maxShops: 4 })).status,
    200,
  )
  const results = await Promise.all(
    [1, 2].map(() => request(path, tenantCookie, 'POST', { ...input, requestId: randomUUID() })),
  )
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  assert.equal((await request(path, tenantCookie, 'POST', input)).status, 200)
  assert.equal(await db.$count(shops, eq(shops.tenantId, 'a')), 4)
  const [creator] = await db.select().from(shopMembers).where(eq(shopMembers.organizationId, created.id))
  assert.equal(creator?.userId, ownerId)
})

test('Platform overview and filtered user/shop management enforce roles and revoke banned sessions', async () => {
  const target = await account('ban-target')
  assert.equal((await request('platform', tenantCookie)).status, 403)
  const overview = await request('platform')
  assert.equal(overview.status, 200)
  assert.ok(((await overview.json()) as { activeTenants: number }).activeTenants >= 1)
  const shopsResponse = await request('platform/shops?search=Shop%20A&limit=1&status=active')
  assert.equal(shopsResponse.status, 200)
  const shopPage = (await shopsResponse.json()) as { items: { tenantId: string }[]; total: number }
  assert.equal(shopPage.items.length, 1)
  assert.equal(shopPage.items[0]?.tenantId, 'a')
  assert.equal(shopPage.total, 2)
  const path = `platform/users/${target.id}`
  assert.equal((await request(path, tenantCookie)).status, 403)
  assert.equal((await request(path)).status, 200)
  assert.equal((await request(`${path}/ban`, tenantCookie, 'POST', { reason: 'Demo ban' })).status, 403)
  assert.equal((await request(`${path}/ban`, platformCookie, 'POST', { reason: 'Demo ban' })).status, 200)
  assert.equal((await request(`${path}/ban`, platformCookie, 'POST', { reason: 'Demo ban' })).status, 200)
  assert.equal((await request('platform/tenants', target.cookie)).status, 401)
  const banned = await request('platform/users?status=banned&search=ban-target')
  assert.equal(((await banned.json()) as { total: number }).total, 1)
  assert.equal((await request(`${path}/unban`, platformCookie, 'POST', {})).status, 200)
  assert.equal(
    (await request(`platform/users/${superadminId}/ban`, platformCookie, 'POST', { reason: 'Self' })).status,
    403,
  )
  const audit = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.resourceId, target.id))
  assert.deepEqual(
    audit.map((entry) => entry.action),
    ['user.ban', 'user.unban'],
  )
})
