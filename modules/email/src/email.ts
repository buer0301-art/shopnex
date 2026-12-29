// Settings → Email: how a shop sends email. Uses platform system email by default, or any shop-specific SMTP
// server (Resend, Postmark, SendGrid, Mailgun, SES, Brevo, Gmail…), or off. Saving an SMTP setup checks the
// server accepts the login first.
import { eq } from 'drizzle-orm'
import { all, type Conn } from '@shopnex/db'
import { decryptSecret, encryptSecret } from '@shopnex/db/secrets'
import { shops } from '@shopnex/core/schema'
import { EmailError } from './email.errors'
import { log } from './log'
import { activePlatformEmail } from './platform-email'
import { type EmailProvider, emailSettings, type SmtpConfig } from './email.schema'
import { configOf, fromOf, runSmtpTest, smtpErrorMessage, transportFor, type SmtpInput, type TestStep } from './smtp'

export type { SmtpInput, TestStep }

export type EmailMessage = { to: string; subject: string; text?: string; html?: string; replyTo?: string }

async function settingsRow(shopId: string, conn: Conn) {
  const [row] = await conn.select().from(emailSettings).where(eq(emailSettings.shopId, shopId))
  return row ?? null
}

// Never returns the password, only whether one is saved
export async function getSettings(shopId: string, conn: Conn) {
  const [row, platformRow] = await all(conn, [() => settingsRow(shopId, conn), () => activePlatformEmail(conn)])
  const provider: EmailProvider = row?.provider ?? 'platform'
  const platformConfigured = platformRow !== null
  const effectiveEnabled =
    provider === 'smtp' ? Boolean(row?.config) : provider === 'platform' ? platformConfigured : false

  return {
    provider,
    effectiveEnabled,
    platformConfigured,
    platformFromEmail: platformRow ? platformRow.config.fromEmail : null,
    smtp: row?.config ? { ...row.config, hasPassword: row.password !== null } : null,
  }
}

/** Whether email sending is currently active for this shop (either via shop SMTP or active platform system email). */
export async function isSendingEnabled(shopId: string, conn: Conn): Promise<boolean> {
  const row = await settingsRow(shopId, conn)
  const provider: EmailProvider = row?.provider ?? 'platform'
  if (provider === 'off') return false
  if (provider === 'smtp') return Boolean(row?.config)
  return Boolean(await activePlatformEmail(conn))
}

async function resolveEffectiveEmail(
  shopId: string,
  conn: Conn,
): Promise<{ source: 'smtp' | 'platform'; config: SmtpConfig; password: string | null } | null> {
  const row = await settingsRow(shopId, conn)
  const provider: EmailProvider = row?.provider ?? 'platform'
  if (provider === 'off') return null
  if (provider === 'smtp') {
    return row?.config ? { source: 'smtp', config: row.config, password: row.password } : null
  }
  const platformRow = await activePlatformEmail(conn)
  return platformRow ? { source: 'platform', config: platformRow.config, password: platformRow.password } : null
}

async function passwordFor(shopId: string, input: SmtpInput, conn: Conn) {
  if (!input.username) return null
  if (input.password) return input.password
  const row = await settingsRow(shopId, conn)
  if (!row?.password) throw new EmailError('PASSWORD_REQUIRED', 'Enter the password')
  return decryptSecret(row.password)
}

// Logs in to the server, then sends a test message to `to` (the staff member running the test)
export async function test(shopId: string, input: SmtpInput, to: string, conn: Conn) {
  const config = configOf(input)
  const password = await passwordFor(shopId, input, conn)
  return runSmtpTest(config, password, to, {
    subject: 'Test email from your shop',
    text: `Your email settings work: this message was sent through ${config.host} from ${config.fromEmail}.`,
  })
}

// Email goes through this shop's server from now on. The login is checked first, so a broken setup never saves.
export async function useSmtp(shopId: string, input: SmtpInput, conn: Conn) {
  const config = configOf(input)
  const password = await passwordFor(shopId, input, conn)
  const transport = await transportFor(config, password)
  try {
    await transport.verify()
  } catch (error) {
    throw new EmailError('EMAIL_FAILED', `Could not log in to ${config.host}: ${smtpErrorMessage(error)}`)
  } finally {
    transport.close()
  }

  const values = {
    provider: 'smtp' as const,
    config,
    password: password === null ? null : encryptSecret(password),
  }
  await conn
    .insert(emailSettings)
    .values({ shopId, ...values })
    .onConflictDoUpdate({ target: emailSettings.shopId, set: { ...values, updatedAt: new Date() } })
  return getSettings(shopId, conn)
}

// Switches back to the platform system email; keeps any saved shop SMTP setup for later
export async function usePlatform(shopId: string, conn: Conn) {
  const row = await settingsRow(shopId, conn)
  if (row) {
    if (row.config === null) {
      await conn.delete(emailSettings).where(eq(emailSettings.shopId, shopId))
    } else {
      await conn
        .update(emailSettings)
        .set({ provider: 'platform', updatedAt: new Date() })
        .where(eq(emailSettings.shopId, shopId))
    }
  }
  return getSettings(shopId, conn)
}

// Stops sending for this shop (even if platform system email is active); any saved shop SMTP setup stays
export async function turnOff(shopId: string, conn: Conn) {
  await conn
    .insert(emailSettings)
    .values({ shopId, provider: 'off', config: null, password: null })
    .onConflictDoUpdate({
      target: emailSettings.shopId,
      set: { provider: 'off', updatedAt: new Date() },
    })
  return getSettings(shopId, conn)
}

/** Sends through the shop's own SMTP or the platform system email (using the shop's name as display name). */
export async function send(shopId: string, email: EmailMessage, conn: Conn) {
  const active = await resolveEffectiveEmail(shopId, conn)
  if (!active) {
    log.info({ shopId, subject: email.subject }, 'email is off, not sent')
    return { sent: false }
  }

  let from = fromOf(active.config)
  if (active.source === 'platform') {
    const [shop] = await conn.select({ name: shops.name }).from(shops).where(eq(shops.id, shopId))
    const displayName = shop?.name.trim() || active.config.fromName
    from = fromOf({ fromName: displayName, fromEmail: active.config.fromEmail })
  }

  const transport = await transportFor(active.config, active.password === null ? null : decryptSecret(active.password))
  try {
    await transport.sendMail({ from, ...email })
  } catch (error) {
    throw new EmailError('EMAIL_FAILED', `Could not send "${email.subject}": ${smtpErrorMessage(error)}`)
  } finally {
    transport.close()
  }
  return { sent: true }
}
