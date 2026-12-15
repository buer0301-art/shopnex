import { eq } from 'drizzle-orm'
import { user } from '@shopnex/core/schema'
import { db } from '@shopnex/db'

export async function getAdminPreferences(userId: string) {
  const [current] = await db.select({ locale: user.adminLocale }).from(user).where(eq(user.id, userId))
  return { locale: current?.locale ?? null }
}

export async function updateAdminPreferences(userId: string, locale: NonNullable<typeof user.$inferSelect.adminLocale>) {
  await db.update(user).set({ adminLocale: locale, updatedAt: new Date() }).where(eq(user.id, userId))
  return { locale }
}
