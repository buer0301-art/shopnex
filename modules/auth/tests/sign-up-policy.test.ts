// Public registration is closed even for accounts with legacy invitations.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { shops, user } from '@shopnex/core/schema'

// Set before the modules load: they read these when first imported
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET ??= 'sign-up-policy-test-secret-0123456789'
delete process.env.TENANCY_MODE
delete process.env.OPEN_SIGNUP

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
const { shopInvitations } = await import('@shopnex/tenancy/schema')
requireEmbeddedDatabase()
const signUpPolicy = await import('../src/sign-up-policy')
const { assertSignUpAllowed, createShopForNewAccount, withSignUpAllowed } = signUpPolicy
const { eq } = await import('drizzle-orm')
const { APIError } = await import('better-auth/api')

const SHOP = 'default'
let invitations = 0
const INVITER = 'sign-up-policy-inviter'
const forbidden = (e: unknown) =>
  e instanceof APIError && e.status === 'FORBIDDEN' && /Sign-up is disabled/.test(e.message)

const invite = (patch: Partial<typeof shopInvitations.$inferInsert> = {}) =>
  db.insert(shopInvitations).values({
    id: `inv-${String(++invitations)}`,
    organizationId: SHOP,
    email: 'invited@example.com',
    role: 'admin',
    status: 'pending',
    expiresAt: new Date(Date.now() + 3600_000),
    inviterId: INVITER,
    ...patch,
  })

before(async () => {
  await prepareDatabase()
  await db.insert(user).values({ id: INVITER, name: 'Inviter', email: 'inviter@example.com' }).onConflictDoNothing()
})
beforeEach(() => db.delete(shopInvitations).where(eq(shopInvitations.organizationId, SHOP)))
after(() => {
  // The embedded database keeps the process alive
  setImmediate(() => process.exit())
})

describe('assertSignUpAllowed, closed registration', () => {
  test('refuses untrusted sign-up', () => {
    assert.throws(assertSignUpAllowed, forbidden)
  })

  test('a pending invitation cannot override closed registration', async () => {
    await invite({ email: 'Invited@Example.com' })
    assert.throws(assertSignUpAllowed, forbidden)
  })

  test('an invitation that expired, was accepted or was cancelled is no invitation', async () => {
    await invite({ expiresAt: new Date(Date.now() - 1000) })
    assert.throws(assertSignUpAllowed, forbidden)
    await db.delete(shopInvitations).where(eq(shopInvitations.organizationId, SHOP))
    for (const status of ['accepted', 'canceled', 'rejected']) {
      await invite({ status })
      assert.throws(assertSignUpAllowed, forbidden, status)
      await db.delete(shopInvitations).where(eq(shopInvitations.organizationId, SHOP))
    }
  })

  test('withSignUpAllowed lets any address in, only inside it', async () => {
    withSignUpAllowed(assertSignUpAllowed)
    await withSignUpAllowed(async () => {
      await Promise.resolve()
      assertSignUpAllowed()
    })
    assert.throws(assertSignUpAllowed, forbidden)
  })
})

describe('createShopForNewAccount, closed registration', () => {
  test('does not create a personal shop', async () => {
    const before = await db.select().from(shops)
    await createShopForNewAccount({ id: INVITER, email: 'invited@example.com' })
    assert.equal((await db.select().from(shops)).length, before.length)
  })
})

describe('assertSignUpMatchesIntent, what the page was doing', () => {
  const { assertSignUpMatchesIntent, NO_ACCOUNT_MESSAGE } = signUpPolicy
  const refused = (message: string) => (e: unknown) =>
    e instanceof APIError && e.status === 'FORBIDDEN' && e.message === message

  test('login never creates an account', () => {
    assert.throws(
      () => assertSignUpMatchesIntent({ kind: 'login' }),
      refused(NO_ACCOUNT_MESSAGE),
    )
  })

  test('sign-up and no intent at all leave the decision to the sign-up policy', () => {
    assertSignUpMatchesIntent({ kind: 'signup' })
    assertSignUpMatchesIntent({})
  })

  test('old invitation intents are no longer recognized', async () => {
    const { isSignInIntent } = await import('../src/intent')
    assert.equal(isSignInIntent('invite'), false)
    assert.equal(isSignInIntent('signup'), true)
  })

  test('server code that opts in (setup, scripts) is never held to a page intent', () => {
    withSignUpAllowed(() => assertSignUpMatchesIntent({ kind: 'login' }))
  })
})
