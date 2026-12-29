import assert from 'node:assert/strict'
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { user } from '@shopnex/core/schema'
import { adminAuditLogs } from '@shopnex/tenancy/schema'
import { emailSettings, platformEmailSettings } from '@shopnex/email/schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'platform-email-settings-test-secret-0123456789'
process.env.APP_URL = 'http://localhost:3000'
delete process.env.TENANCY_MODE
delete process.env.OPEN_SIGNUP

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { auth, withSignUpAllowed } = await import('@shopnex/auth')
const { app } = await import('../src')
const { emailService } = await import('@shopnex/email')

let superadminCookie = ''
let memberCookie = ''
let smtpServer: Server
let smtpPort = 0
const received: { from: string; to: string[]; subject: string; raw: string }[] = []

function startFakeSmtp() {
  smtpServer = createServer((socket: Socket) => {
    let from = ''
    let to: string[] = []
    let data: string | null = null
    let buffer = ''
    const reply = (line: string) => socket.write(`${line}\r\n`)
    reply('220 localhost ESMTP fake')
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1')
      for (;;) {
        if (data !== null) {
          const end = buffer.indexOf('\r\n.\r\n')
          if (end === -1) return
          data += buffer.slice(0, end)
          buffer = buffer.slice(end + 5)
          const subject = /^Subject: (.*)$/im.exec(data)?.[1] ?? ''
          received.push({ from, to, subject, raw: data })
          data = null
          reply('250 queued')
          continue
        }
        const eol = buffer.indexOf('\r\n')
        if (eol === -1) return
        const line = buffer.slice(0, eol)
        buffer = buffer.slice(eol + 2)
        const command = line.slice(0, 4).toUpperCase()
        if (command === 'EHLO' || command === 'HELO') reply('250-localhost\r\n250 8BITMIME')
        else if (command === 'MAIL') {
          from = /<([^>]*)>/.exec(line)?.[1] ?? ''
          to = []
          reply('250 ok')
        } else if (command === 'RCPT') {
          to.push(/<([^>]*)>/.exec(line)?.[1] ?? '')
          reply('250 ok')
        } else if (command === 'DATA') {
          data = ''
          reply('354 go ahead')
        } else if (command === 'QUIT') {
          reply('221 bye')
          socket.end()
        } else reply('250 ok')
      }
    })
    socket.on('error', () => undefined)
  })
  return new Promise<void>((resolve) => {
    smtpServer.listen(0, '127.0.0.1', () => {
      smtpPort = (smtpServer.address() as AddressInfo).port
      resolve()
    })
  })
}

async function signInAs(name: string, email: string, role?: 'superadmin') {
  const { user: created } = await withSignUpAllowed(() =>
    auth.api.signUpEmail({
      body: { name, email, password: 'platform-email-password' },
    }),
  )
  if (role) await db.update(user).set({ role }).where(eq(user.id, created.id))
  const signedIn = await auth.api.signInEmail({
    body: { email, password: 'platform-email-password' },
    returnHeaders: true,
  })
  return signedIn.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
}

const rpc = (path: string, input: unknown, cookie: string) =>
  app.request(`http://localhost:3000/api/rpc/${path}`, {
    method: 'POST',
    headers: { cookie, origin: 'http://localhost:3000', 'content-type': 'application/json' },
    body: JSON.stringify({ json: input }),
  })

before(async () => {
  await prepareDatabase()
  await startFakeSmtp()
  superadminCookie = await signInAs('Platform Admin', 'platform-admin@example.test', 'superadmin')
  memberCookie = await signInAs('Regular Member', 'regular-member@example.test')
})

after(async () => {
  await db.delete(emailSettings)
  await db.delete(platformEmailSettings)
  await new Promise<void>((resolve) => smtpServer.close(() => resolve()))
  setImmediate(() => process.exit())
})

describe('platform system email API', () => {
  test('forbids non-superadmin users from viewing, testing, or updating platform email settings', async () => {
    const getRes = await rpc('platform/settings/get', undefined, memberCookie)
    assert.equal(getRes.status, 403)

    const testRes = await rpc(
      'platform/settings/testEmail',
      {
        preset: 'other',
        host: '127.0.0.1',
        port: smtpPort,
        username: '',
        fromName: 'Platform',
        fromEmail: 'system@platform.test',
      },
      memberCookie,
    )
    assert.equal(testRes.status, 403)

    const updateRes = await rpc('platform/settings/updateEmail', { provider: 'off' }, memberCookie)
    assert.equal(updateRes.status, 403)
  })

  test('superadmin can test, save, audit, and disable platform system email, and default shop inherits it until overridden', async () => {
    const smtp = {
      preset: 'other',
      host: '127.0.0.1',
      port: smtpPort,
      username: '',
      fromName: 'ShopNex System',
      fromEmail: 'noreply@platform.test',
    }

    // Initially unset
    const initialRes = await rpc('platform/settings/get', undefined, superadminCookie)
    assert.equal(initialRes.status, 200)
    const initialBody = (await initialRes.json()) as {
      json: { email: { provider: string; source: string; smtp: unknown } }
    }
    assert.deepEqual(initialBody.json.email, { provider: 'off', source: 'unset', smtp: null })

    // Test sends to the signed-in superadmin without saving
    const testRes = await rpc('platform/settings/testEmail', smtp, superadminCookie)
    assert.equal(testRes.status, 200)
    const testBody = (await testRes.json()) as { json: { ok: boolean } }
    assert.equal(testBody.json.ok, true)
    assert.deepEqual(received.at(-1)?.to, ['platform-admin@example.test'])

    // Save activates platform email and records an audit log entry
    const saveRes = await rpc('platform/settings/updateEmail', { provider: 'smtp', smtp }, superadminCookie)
    assert.equal(saveRes.status, 200)
    const saveBody = (await saveRes.json()) as {
      json: { provider: string; source: string; smtp: { fromEmail: string; hasPassword: boolean } }
    }
    assert.equal(saveBody.json.provider, 'smtp')
    assert.equal(saveBody.json.source, 'database')
    assert.equal(saveBody.json.smtp.fromEmail, 'noreply@platform.test')
    assert.equal(saveBody.json.smtp.hasPassword, false)

    const audits = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.action, 'settings.email.update'))
    assert.equal(audits.length, 1)
    assert.equal(audits[0]?.metadataJson.fromEmail, 'noreply@platform.test')

    // Default shop sends through platform system email
    const defaultSent = await emailService.send(
      'default',
      { to: 'customer@example.test', subject: 'Order Confirmed', html: '<p>ok</p>' },
      db,
    )
    assert.deepEqual(defaultSent, { sent: true })
    assert.equal(received.at(-1)?.from, 'noreply@platform.test')

    // Shop overrides with its own SMTP
    await emailService.useSmtp(
      'default',
      {
        preset: 'other',
        host: '127.0.0.1',
        port: smtpPort,
        username: '',
        fromName: 'My Own Shop',
        fromEmail: 'orders@myshop.test',
      },
      db,
    )
    const customSent = await emailService.send(
      'default',
      { to: 'customer@example.test', subject: 'Custom Order', html: '<p>ok</p>' },
      db,
    )
    assert.deepEqual(customSent, { sent: true })
    assert.equal(received.at(-1)?.from, 'orders@myshop.test')

    // Turning off platform system email records audit and preserves saved settings
    const offRes = await rpc('platform/settings/updateEmail', { provider: 'off' }, superadminCookie)
    assert.equal(offRes.status, 200)
    const offBody = (await offRes.json()) as { json: { provider: string; source: string; smtp: { host: string } } }
    assert.equal(offBody.json.provider, 'off')
    assert.equal(offBody.json.source, 'database')
    assert.equal(offBody.json.smtp.host, '127.0.0.1')
  })
})
