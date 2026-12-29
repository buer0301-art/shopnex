// Platform → Settings → System email: a platform-wide SMTP server that shops use by default unless they
// configure their own SMTP server or explicitly turn email off.
import { eq } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import { decryptSecret, encryptSecret } from '@shopnex/db/secrets'
import { EmailError } from './email.errors'
import { platformEmailSettings, type PlatformEmailSettings } from './email.schema'
import { configOf, runSmtpTest, smtpErrorMessage, transportFor, type SmtpInput } from './smtp'

async function platformRow(conn: Conn): Promise<PlatformEmailSettings | null> {
  const [row] = await conn.select().from(platformEmailSettings).where(eq(platformEmailSettings.id, 'default'))
  return row ?? null
}

/** Active platform system email settings, or null when off / not configured. */
export async function activePlatformEmail(conn: Conn): Promise<PlatformEmailSettings | null> {
  const row = await platformRow(conn)
  return row?.active ? row : null
}

// Never returns the password, only whether one is saved
export async function getPlatformEmailSettings(conn: Conn) {
  const row = await platformRow(conn)
  return {
    provider: row?.active ? ('smtp' as const) : ('off' as const),
    source: row ? ('database' as const) : ('unset' as const),
    smtp: row ? { ...row.config, hasPassword: row.password !== null } : null,
  }
}

async function resolvePlatformPassword(input: SmtpInput, conn: Conn) {
  if (!input.username) return null
  if (input.password) return input.password
  const row = await platformRow(conn)
  if (!row?.password) throw new EmailError('PASSWORD_REQUIRED', 'Enter the password')
  return decryptSecret(row.password)
}

// Logs in to the server, then sends a test message to `to` (the platform admin running the test), saving nothing
export async function testPlatformEmail(input: SmtpInput, to: string, conn: Conn) {
  const config = configOf(input)
  const password = await resolvePlatformPassword(input, conn)
  return runSmtpTest(config, password, to, {
    subject: 'Test email from platform system email',
    text: `Your platform system email settings work: this message was sent through ${config.host} from ${config.fromEmail}.`,
  })
}

// System email goes through this server from now on. The login is checked first, so a broken setup never saves.
export async function usePlatformSmtp(input: SmtpInput, conn: Conn) {
  const config = configOf(input)
  const password = await resolvePlatformPassword(input, conn)
  const transport = await transportFor(config, password)
  try {
    await transport.verify()
  } catch (error) {
    throw new EmailError('EMAIL_FAILED', `Could not log in to ${config.host}: ${smtpErrorMessage(error)}`)
  } finally {
    transport.close()
  }

  const now = new Date()
  const encryptedPassword = password === null ? null : encryptSecret(password)
  await conn
    .insert(platformEmailSettings)
    .values({ id: 'default', config, password: encryptedPassword, active: true, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: platformEmailSettings.id,
      set: { config, password: encryptedPassword, active: true, updatedAt: now },
    })
  return getPlatformEmailSettings(conn)
}

// Stops sending platform system emails; the saved setup stays for switching back on
export async function turnOffPlatformEmail(conn: Conn) {
  await conn
    .update(platformEmailSettings)
    .set({ active: false, updatedAt: new Date() })
    .where(eq(platformEmailSettings.id, 'default'))
  return getPlatformEmailSettings(conn)
}
