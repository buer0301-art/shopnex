import { shops, user as userTable } from '@shopnex/core/schema'
// What the tenancy tests share: the embedded database and a few rows. TENANCY_MODE, ROOT_DOMAIN and the rest are read when
// @shopnex/tenancy first loads, so a test file sets them first and imports this file after (`await import('./fixtures')`).
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
const { shopMembers, tenantMembers } = await import('../src/tenancy.schema')
requireEmbeddedDatabase()
const { eq, inArray } = await import('drizzle-orm')

export { db, prepareDatabase, eq }

let counter = 0
export const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`
const made = { users: [] as string[], shops: [] as string[], members: [] as string[] }

export async function user(patch: Partial<typeof userTable.$inferInsert> = {}) {
  const id = `u-${unique()}`
  const [row] = await db
    .insert(userTable)
    .values({ id, name: `User ${id}`, email: `${id}@example.test`, ...patch })
    .returning()
  made.users.push(id)
  return row!
}

export async function shop(patch: Partial<typeof shops.$inferInsert> = {}) {
  const id = `s-${unique()}`
  const [row] = await db
    .insert(shops)
    .values({ id, name: `Shop ${id}`, slug: id, subdomain: patch.slug ?? id, ...patch })
    .returning()
  made.shops.push(row!.id)
  return row!
}

export async function member(shopId: string, userId: string, role = 'member', createdAt?: Date) {
  const id = `m-${unique()}`
  const [shop] = await db.select().from(shops).where(eq(shops.id, shopId))
  await db
    .insert(tenantMembers)
    .values({ id: `tm-${unique()}`, tenantId: shop!.tenantId, userId })
    .onConflictDoNothing()
  const [row] = await db
    .insert(shopMembers)
    .values({ id, organizationId: shopId, userId, role, ...(createdAt ? { createdAt } : {}) })
    .returning()
  made.members.push(id)
  return row!
}

/** Everything the tests made (shops take their members, domains, tokens and keys with them) */
export async function cleanup() {
  if (made.members.length) await db.delete(shopMembers).where(inArray(shopMembers.id, made.members))
  if (made.shops.length) await db.delete(shops).where(inArray(shops.id, made.shops))
  if (made.users.length) await db.delete(userTable).where(inArray(userTable.id, made.users))
  for (const list of Object.values(made)) list.length = 0
}
