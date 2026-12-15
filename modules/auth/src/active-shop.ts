import { and, eq } from 'drizzle-orm'
import { db } from '@shopnex/db'
import { canActInShop, isMultiTenant } from '@shopnex/tenancy'
import { session } from './auth.schema'

/**
 * Makes an authorised member's shop active in multi-shop mode. Platform assistance enters through an audited grant.
 */
export async function setActiveShop(input: { sessionId: string; userId: string; superAdmin: boolean; shopId: string }) {
  if (!isMultiTenant) return false
  if (!(await canActInShop({ ...input, superAdmin: false }))) return false
  const [updated] = await db
    .update(session)
    .set({ activeOrganizationId: input.shopId })
    .where(and(eq(session.id, input.sessionId), eq(session.userId, input.userId)))
    .returning({ id: session.id })
  return Boolean(updated)
}
