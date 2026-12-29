// Shared SMTP transport and test helpers used by both shop email settings and platform system email settings.
import nodemailer from 'nodemailer'
import { isMultiTenant } from '@shopnex/tenancy'
import { assertPublicHost } from '@shopnex/webhooks/network'
import { type SmtpConfig } from './email.schema'

/** Omit password to keep the one already saved */
export type SmtpInput = SmtpConfig & { password?: string }

export type TestStep = { step: 'connect' | 'send'; ok: boolean; error?: string }

export const configOf = ({ password: _, ...config }: SmtpInput): SmtpConfig => config

export const fromOf = (config: Pick<SmtpConfig, 'fromName' | 'fromEmail'>) =>
  config.fromName ? { name: config.fromName, address: config.fromEmail } : config.fromEmail

export const smtpErrorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

// A login is never sent unencrypted: port 465 is TLS from the start, other ports must upgrade with STARTTLS
export async function transportFor(config: SmtpConfig, password: string | null) {
  // Best effort, like webhooks: the transport resolves the host again
  if (isMultiTenant) await assertPublicHost(new URL(`smtp://${config.host}`))
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    requireTLS: config.port !== 465 && Boolean(config.username),
    auth: config.username ? { user: config.username, pass: password ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  })
}

export async function runSmtpTest(
  config: SmtpConfig,
  password: string | null,
  to: string,
  message: { subject: string; text: string },
) {
  const steps: TestStep[] = []
  const run = async (step: TestStep['step'], fn: () => Promise<unknown>) => {
    try {
      await fn()
      steps.push({ step, ok: true })
      return true
    } catch (error) {
      steps.push({ step, ok: false, error: smtpErrorMessage(error) })
      return false
    }
  }

  const transport = await transportFor(config, password)
  try {
    if (await run('connect', () => transport.verify())) {
      await run('send', () =>
        transport.sendMail({
          from: fromOf(config),
          to,
          subject: message.subject,
          text: message.text,
        }),
      )
    }
  } finally {
    transport.close()
  }
  return { ok: steps.every((s) => s.ok), steps }
}
