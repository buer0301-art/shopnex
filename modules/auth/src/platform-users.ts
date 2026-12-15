import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db } from '@shopnex/db'
import { user } from '@shopnex/core/schema'
import { teamService, tenantService, platformService, TenantError } from '@shopnex/tenancy'
import { adminAuditLogs } from '@shopnex/tenancy/schema'
import { account, session } from './auth.schema'
import { auth } from './index'

export async function setUserBanned(actorUserId: string, userId: string, banned: boolean, reason?: string) {
  await db.transaction(async (tx) => {
    await tenantService.requirePlatformAdmin(actorUserId, tx)
    if (actorUserId === userId && banned) throw new TenantError('FORBIDDEN', 'You cannot ban your own account')
    const [target] = await tx.select().from(user).where(eq(user.id, userId)).for('update')
    if (!target) throw new TenantError('NOT_FOUND', 'User not found')
    if (Boolean(target.banned) === banned) return
    await tx
      .update(user)
      .set({ banned, banReason: banned ? reason : null, banExpires: null, updatedAt: new Date() })
      .where(eq(user.id, userId))
    if (banned) await tx.delete(session).where(eq(session.userId, userId))
    await tx.insert(adminAuditLogs).values({
      id: randomUUID(),
      actorUserId,
      action: banned ? 'user.ban' : 'user.unban',
      resourceType: 'user',
      resourceId: userId,
      metadataJson: banned ? { reason } : {},
    })
  })
  return platformService.getUser(userId)
}

export async function resetUserPassword(actorUserId: string, userId: string) {
  const temporaryPassword = await resetPassword(actorUserId, userId)
  return { user: await platformService.getUser(userId), temporaryPassword }
}

export async function resetStaffPassword(actorUserId: string, tenantId: string, userId: string) {
  return { temporaryPassword: await resetPassword(actorUserId, userId, tenantId) }
}

async function resetPassword(actorUserId: string, userId: string, tenantId?: string) {
  const temporaryPassword = randomBytes(18).toString('base64url')
  const password = await (await auth.$context).password.hash(temporaryPassword)
  const updatedAt = new Date()
  await db.transaction(async (tx) => {
    if (tenantId !== undefined) await teamService.assertResetAllowed(tx, actorUserId, tenantId, userId)
    else {
      await tenantService.requirePlatformAdmin(actorUserId, tx)
      const [target] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update')
      if (!target) throw new TenantError('NOT_FOUND', 'User not found')
    }
    const [credential] = await tx
      .update(account)
      .set({ password, updatedAt })
      .where(and(eq(account.userId, userId), eq(account.providerId, 'credential')))
      .returning({ id: account.id })
    if (!credential) await tx.insert(account).values({ id: randomUUID(), providerId: 'credential', userId, accountId: userId, password })
    await tx.update(user).set({ mustChangePassword: true, updatedAt }).where(eq(user.id, userId))
    await tx.delete(session).where(eq(session.userId, userId))
    await tx.insert(adminAuditLogs).values({
      id: randomUUID(),
      actorUserId,
      tenantId,
      action: tenantId === undefined ? 'user.reset_password' : 'staff.reset_password',
      resourceType: 'user',
      resourceId: userId,
      metadataJson: {},
    })
  })
  return temporaryPassword
}
