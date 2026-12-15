// Tenant administrators grant shop access directly.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { db } from '@shopnex/db'
import { Fixtures, PASSWORD, SHOP, authCall, call, closeDb, ok, requireApp } from '../lib'
import { shopMembers, tenantMembers } from '@shopnex/tenancy/schema'

const fx = new Fixtures()

type Account = Awaited<ReturnType<Fixtures['account']>>
let owner: Account
let admin: Account
let member: Account
let outsider: Account
let otherShop: string

before(async () => {
  await requireApp()
  await fx.init()
  otherShop = (await fx.shop()).id
  ;[owner, admin, member, outsider] = await Promise.all([
    fx.account('owner'),
    fx.account('admin'),
    fx.account('member'),
    fx.account('outsider'),
  ])
})

after(async () => {
  await fx.cleanup()
  await closeDb()
})

const list = async (as: Account = owner) => ok(await call('GET', '/admin/staff', undefined, as.headers))
const members = '/admin/tenants/default/members'
const access = (shopId: string, role = 'member') => ({ shopId, role })
const add = (as: Account, email: string, grants = [access(SHOP)]) =>
  call('POST', members, { name: 'Staff', email, access: grants }, as.headers)
const edit = (as: Account, id: string, grants: ReturnType<typeof access>[]) =>
  call('PUT', `${members}/${id}/shops`, { access: grants }, as.headers)

describe('tenant team', () => {
  test('staff are grouped by tenant role and list their shop-specific grants', async () => {
    const team = await list()
    assert.equal('invitations' in team, false)
    const roles = team.members.map((item: { role: string }) => item.role)
    const order = ['owner', 'admin', 'member']
    assert.deepEqual(
      roles,
      [...roles].sort((x, y) => order.indexOf(x) - order.indexOf(y)),
    )
    assert.equal(team.members.find((item: { userId: string }) => item.userId === owner.id)?.role, 'owner')
    const employee = team.members.find((item: { userId: string }) => item.userId === admin.id)
    assert.equal(employee.role, 'member')
    assert.deepEqual(employee.access, [access(SHOP, 'admin')])
  })

  test('invitation endpoints are closed', async () => {
    assert.equal(
      (await call('POST', '/admin/staff/invitations', { email: fx.mail('legacy'), role: 'admin' }, owner.headers))
        .status,
      404,
    )
    assert.equal(
      (
        await authCall(
          '/organization/invite-member',
          { organizationId: SHOP, role: 'admin', email: fx.mail('legacy') },
          owner.headers.cookie,
        )
      ).status,
      403,
    )
  })

  test('a new employee receives a temporary password and cannot work until changing it', async () => {
    const email = fx.mail('new')
    const result = await add(owner, email, [access(SHOP), access(otherShop, 'admin')])
    assert.equal(result.status, 200)
    const { member: created, temporaryPassword, accountCreated } = result.body
    fx.trackUser(created.userId)
    assert.equal(accountCreated, true)
    assert.ok(temporaryPassword)
    const signedIn = await authCall('/sign-in/email', { email, password: temporaryPassword })
    assert.equal(signedIn.status, 200)
    assert.equal((await call('GET', '/admin/shop', undefined, { cookie: signedIn.cookie! })).status, 403)
    assert.equal((await add(owner, email.toUpperCase())).status, 409)
    assert.equal((await db.select().from(shopMembers).where(eq(shopMembers.userId, created.userId))).length, 2)
  })

  test('a linked account retains its password, gains exactly the selected grants and survives removal', async () => {
    const linked = ok(await add(owner, outsider.email.toUpperCase(), [access(SHOP), access(otherShop)]))
    assert.equal(linked.accountCreated, false)
    assert.equal(linked.temporaryPassword, null)
    assert.equal(linked.member.userId, outsider.id)
    ok(await edit(owner, outsider.id, [access(SHOP, 'admin')]))
    const grants = await db.select().from(shopMembers).where(eq(shopMembers.userId, outsider.id))
    assert.deepEqual(
      grants.map(({ organizationId, role }) => access(organizationId, role)),
      [access(SHOP, 'admin')],
    )
    ok(await call('GET', '/admin/api-tokens', undefined, outsider.headers))
    ok(await edit(owner, outsider.id, [access(SHOP)]))
    assert.equal((await call('GET', '/admin/api-tokens', undefined, outsider.headers)).status, 403)
    ok(await call('DELETE', `${members}/${outsider.id}`, undefined, owner.headers))
    assert.equal((await call('GET', '/admin/shop', undefined, outsider.headers)).status, 403)
    assert.deepEqual(await db.select().from(tenantMembers).where(eq(tenantMembers.userId, outsider.id)), [])
    assert.equal((await authCall('/sign-in/email', { email: outsider.email, password: PASSWORD })).status, 200)
  })

  test('shop roles cannot manage the team or reset passwords', async () => {
    for (const actor of [member, admin]) {
      assert.equal((await add(actor, fx.mail('blocked'))).status, 403)
      assert.equal((await edit(actor, member.id, [access(SHOP, 'admin')])).status, 403)
      assert.equal((await call('POST', `${members}/${member.id}/reset-password`, {}, actor.headers)).status, 403)
      assert.equal((await call('DELETE', `${members}/${member.id}`, undefined, actor.headers)).status, 403)
    }
    assert.equal((await edit(owner, owner.id, [access(SHOP)])).status, 403)
    assert.equal((await call('DELETE', `${members}/${owner.id}`, undefined, owner.headers)).status, 403)
  })

  test('invalid or duplicate grants are rejected without changing the current role', async () => {
    for (const grants of [[], [access(SHOP, 'owner')], [access(SHOP), access(SHOP)], [access('missing')]]) {
      assert.equal((await edit(owner, member.id, grants)).status, 400)
    }
    const [grant] = await db.select().from(shopMembers).where(eq(shopMembers.userId, member.id))
    assert.equal(grant?.role, 'member')
    assert.equal((await add(owner, 'invalid')).status, 400)
    assert.equal((await edit(owner, 'missing', [access(SHOP)])).status, 404)
  })
})
