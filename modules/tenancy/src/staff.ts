import { and, asc, eq, sql } from 'drizzle-orm'
import { db } from '@shopnex/db'
import type { ShopRole } from './resolve'

export { StaffError, type StaffErrorCode } from './tenancy.errors'
import { StaffError } from './tenancy.errors'
import { shopMembers, type StaffRole } from './tenancy.schema'
import { user } from '@shopnex/core/schema'

// Who is acting: their role in this shop (super admins act as owners) and user id
export type Actor = { userId: string; role: ShopRole; superAdmin: boolean }

// Owners and super admins manage anyone but owners; admins manage plain staff only. Nobody edits themselves.
function assertCanManage(actor: Actor, target: { userId: string; role: string }) {
  if (target.userId === actor.userId) throw new StaffError('FORBIDDEN', "You can't change your own access")
  if (target.role === 'owner') throw new StaffError('FORBIDDEN', "Owners can't be changed here")
  if (target.role === 'admin' && !actor.superAdmin && actor.role !== 'owner') {
    throw new StaffError('FORBIDDEN', 'Only owners can change admins')
  }
}

export async function listMembers(shopId: string) {
  return (
    db
      .select({
        id: shopMembers.id,
        userId: shopMembers.userId,
        role: shopMembers.role,
        createdAt: shopMembers.createdAt,
        name: user.name,
        email: user.email,
      })
      .from(shopMembers)
      .innerJoin(user, eq(user.id, shopMembers.userId))
      .where(eq(shopMembers.organizationId, shopId))
      // Owners, then admins, then staff (created_at isn't comparable: Better Auth writes it from JS, defaultNow() from the DB)
      .orderBy(sql`case ${shopMembers.role} when 'owner' then 0 when 'admin' then 1 else 2 end`, asc(user.name))
  )
}

async function getMember(shopId: string, memberId: string) {
  const [member] = await db
    .select()
    .from(shopMembers)
    .where(and(eq(shopMembers.organizationId, shopId), eq(shopMembers.id, memberId)))
  if (!member) throw new StaffError('NOT_FOUND', 'Member not found')
  return member
}

export async function updateRole(shopId: string, actor: Actor, memberId: string, role: StaffRole) {
  const member = await getMember(shopId, memberId)
  assertCanManage(actor, member)
  if (role === 'admin' && !actor.superAdmin && actor.role !== 'owner') {
    throw new StaffError('FORBIDDEN', 'Only owners can make someone an admin')
  }
  const [updated] = await db.update(shopMembers).set({ role }).where(eq(shopMembers.id, memberId)).returning()
  return updated!
}

// Removes access to this shop; the account itself stays
export async function removeMember(shopId: string, actor: Actor, memberId: string) {
  const member = await getMember(shopId, memberId)
  assertCanManage(actor, member)
  await db.delete(shopMembers).where(eq(shopMembers.id, memberId))
  return member
}
