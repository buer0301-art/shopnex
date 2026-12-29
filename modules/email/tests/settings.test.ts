// How a shop sends email (Settings → Email): platform system email by default, any shop-specific SMTP server,
// or off; the login checked before anything is saved, the password never given back, and what a send does across
// platform default, shop override, and off modes.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { shops } from '@shopnex/core/schema'
import * as fx from './fixtures'
import { emailSettings, platformEmailSettings } from '../src/email.schema'

const { db, eq, SHOP, behavior, received } = fx
const { emailService, platformEmailService, EmailError } = await import('../src')
const { encryptSecret } = await import('@shopnex/db/secrets')

const refused = (code: string) => (e: unknown) => e instanceof EmailError && e.code === code

before(async () => {
  await fx.prepareDatabase()
  await fx.startSmtp()
})
beforeEach(async () => {
  await fx.cleanup()
  fx.resetSmtp()
})
after(async () => {
  await fx.cleanup()
  await fx.stopSmtp()
})

describe('the settings', () => {
  test('a shop that never set up email defaults to platform system email, inactive until platform is configured', async () => {
    assert.deepEqual(await emailService.getSettings(SHOP, db), {
      provider: 'platform',
      effectiveEnabled: false,
      platformConfigured: false,
      platformFromEmail: null,
      smtp: null,
    })
  })

  test('once set up they say which server, and whether a password is saved, but never the password', async () => {
    await fx.turnOn({ password: encryptSecret('hunter2'), config: fx.smtpConfig({ username: 'login' }) })
    const settings = await emailService.getSettings(SHOP, db)
    assert.equal(settings.provider, 'smtp')
    assert.equal(settings.effectiveEnabled, true)
    assert.deepEqual(
      [settings.smtp?.host, settings.smtp?.username, settings.smtp?.hasPassword],
      ['127.0.0.1', 'login', true],
    )
    const [stored] = await db.select().from(emailSettings).where(eq(emailSettings.shopId, SHOP))
    assert.ok(stored?.password && stored.password !== 'hunter2', 'stored encrypted')
    assert.equal(JSON.stringify(settings).includes('hunter2'), false)
    assert.equal(JSON.stringify(settings).includes(stored.password), false, 'not even the encrypted form')
    assert.equal('password' in (settings.smtp ?? {}), false)
  })

  test('turning off or switching back to platform keeps the shop SMTP setup for later', async () => {
    await fx.turnOn()
    const off = await emailService.turnOff(SHOP, db)
    assert.equal(off.provider, 'off')
    assert.equal(off.effectiveEnabled, false)
    assert.equal(off.smtp?.host, '127.0.0.1')

    const platform = await emailService.usePlatform(SHOP, db)
    assert.equal(platform.provider, 'platform')
    assert.equal(platform.smtp?.host, '127.0.0.1')

    await fx.otherShop()
    const neverConfiguredOff = await emailService.turnOff(fx.OTHER_SHOP, db)
    assert.equal(neverConfiguredOff.provider, 'off')
    assert.equal(neverConfiguredOff.smtp, null)
    const backToPlatform = await emailService.usePlatform(fx.OTHER_SHOP, db)
    assert.equal(backToPlatform.provider, 'platform')
    assert.equal((await db.select().from(emailSettings).where(eq(emailSettings.shopId, fx.OTHER_SHOP))).length, 0)
  })
})

describe('saving a setup', () => {
  test('the login is checked first, then the setup is saved and active', async () => {
    const saved = await emailService.useSmtp(SHOP, fx.smtpConfig(), db)
    assert.equal(saved.provider, 'smtp')
    assert.equal(saved.effectiveEnabled, true)
    assert.deepEqual(
      [saved.smtp?.fromEmail, saved.smtp?.fromName, saved.smtp?.hasPassword],
      ['shop@example.test', 'Test Shop', false],
    )
    const [row] = await db.select().from(emailSettings).where(eq(emailSettings.shopId, SHOP))
    assert.deepEqual([row?.provider, row?.password], ['smtp', null])
  })

  test('saving again replaces the setup', async () => {
    await emailService.useSmtp(SHOP, fx.smtpConfig(), db)
    const again = await emailService.useSmtp(SHOP, fx.smtpConfig({ fromName: 'Renamed' }), db)
    assert.equal(again.smtp?.fromName, 'Renamed')
    assert.equal((await db.select().from(emailSettings).where(eq(emailSettings.shopId, SHOP))).length, 1)
  })

  test('a server that cannot be reached is EMAIL_FAILED, naming the host, and nothing is saved', async () => {
    await assert.rejects(emailService.useSmtp(SHOP, fx.smtpConfig({ port: 1 }), db), (e: unknown) => {
      assert.ok(e instanceof EmailError)
      assert.equal(e.code, 'EMAIL_FAILED')
      assert.match(e.message, /Could not log in to 127\.0\.0\.1/)
      return true
    })
    assert.deepEqual(await emailService.getSettings(SHOP, db), {
      provider: 'platform',
      effectiveEnabled: false,
      platformConfigured: false,
      platformFromEmail: null,
      smtp: null,
    })
  })

  test('a login needs its password: PASSWORD_REQUIRED when none is given and none is saved', async () => {
    await assert.rejects(
      emailService.useSmtp(SHOP, fx.smtpConfig({ username: 'login' }), db),
      refused('PASSWORD_REQUIRED'),
    )
    assert.equal((await emailService.getSettings(SHOP, db)).provider, 'platform')
  })
})

describe('the test message', () => {
  test('logs in, then sends to the person asking, from the shop’s address, and says both steps worked', async () => {
    const result = await emailService.test(SHOP, fx.smtpConfig(), 'staff@example.test', db)
    assert.deepEqual(result, {
      ok: true,
      steps: [
        { step: 'connect', ok: true },
        { step: 'send', ok: true },
      ],
    })
    assert.equal(received.length, 1)
    assert.deepEqual([received[0]?.to, received[0]?.from], [['staff@example.test'], 'shop@example.test'])
    assert.equal(received[0]?.subject, 'Test email from your shop')
    assert.equal((await emailService.getSettings(SHOP, db)).provider, 'platform', 'testing saves nothing')
  })

  test('a server that cannot be reached fails at connect and never tries to send', async () => {
    const result = await emailService.test(SHOP, fx.smtpConfig({ port: 1 }), 'staff@example.test', db)
    assert.equal(result.ok, false)
    assert.deepEqual(
      result.steps.map((s) => [s.step, s.ok]),
      [['connect', false]],
    )
    assert.ok(result.steps[0]?.error)
  })

  test('a server that refuses the recipient fails at send, after connecting', async () => {
    behavior.rejectRecipients = true
    const result = await emailService.test(SHOP, fx.smtpConfig(), 'staff@example.test', db)
    assert.equal(result.ok, false)
    assert.deepEqual(
      result.steps.map((s) => [s.step, s.ok]),
      [
        ['connect', true],
        ['send', false],
      ],
    )
  })

  test('a login without a password fails the whole test with PASSWORD_REQUIRED', async () => {
    await assert.rejects(
      emailService.test(SHOP, fx.smtpConfig({ username: 'login' }), 'staff@example.test', db),
      refused('PASSWORD_REQUIRED'),
    )
  })
})

describe('sending', () => {
  test('with neither platform nor shop SMTP active, nothing is sent and the answer says so', async () => {
    assert.deepEqual(await emailService.send(SHOP, { to: 'a@example.test', subject: 'Hi', html: '<p>x</p>' }, db), {
      sent: false,
    })
    await fx.turnOn({ provider: 'off' })
    assert.deepEqual(await emailService.send(SHOP, { to: 'a@example.test', subject: 'Hi', html: '<p>x</p>' }, db), {
      sent: false,
    })
    assert.equal(received.length, 0)
  })

  test('with shop SMTP on it goes through the shop’s server, from the shop’s name and address', async () => {
    await fx.turnOn()
    assert.deepEqual(
      await emailService.send(
        SHOP,
        {
          to: 'a@example.test',
          subject: 'Hello',
          html: '<p>x</p>',
          replyTo: 'r@example.test',
        },
        db,
      ),
      { sent: true },
    )
    assert.equal(received.length, 1)
    assert.deepEqual(
      [received[0]?.to, received[0]?.from, received[0]?.subject],
      [['a@example.test'], 'shop@example.test', 'Hello'],
    )
    assert.match(received[0]!.raw, /From: "?Test Shop"? <shop@example\.test>/)
    assert.match(received[0]!.raw, /Reply-To: r@example\.test/)
  })

  test('one shop’s setup is never used for another’s', async () => {
    await fx.otherShop()
    await fx.turnOn()
    assert.deepEqual(
      await emailService.send(fx.OTHER_SHOP, { to: 'a@example.test', subject: 'Hi', html: '<p>x</p>' }, db),
      { sent: false },
    )
    assert.equal(received.length, 0)
  })

  test('a server that refuses is EMAIL_FAILED naming the subject', async () => {
    await fx.turnOn()
    behavior.rejectRecipients = true
    await assert.rejects(
      emailService.send(SHOP, { to: 'a@example.test', subject: 'Receipt', html: '<p>x</p>' }, db),
      (e: unknown) => {
        assert.ok(e instanceof EmailError)
        assert.equal(e.code, 'EMAIL_FAILED')
        assert.match(e.message, /Could not send "Receipt"/)
        return true
      },
    )
  })

  test('a server that cannot be reached is EMAIL_FAILED too', async () => {
    await fx.turnOn({ config: fx.smtpConfig({ port: 1 }) })
    await assert.rejects(
      emailService.send(SHOP, { to: 'a@example.test', subject: 'Receipt', html: '<p>x</p>' }, db),
      refused('EMAIL_FAILED'),
    )
  })
})

describe('platform system email', () => {
  test('initial state is off/unset; test sends without saving; save validates, encrypts password, and toggles off cleanly', async () => {
    assert.deepEqual(await platformEmailService.getPlatformEmailSettings(db), {
      provider: 'off',
      source: 'unset',
      smtp: null,
    })

    const testResult = await platformEmailService.testPlatformEmail(
      fx.smtpConfig({ fromName: 'Platform Mail', fromEmail: 'noreply@platform.test' }),
      'admin@platform.test',
      db,
    )
    assert.equal(testResult.ok, true)
    assert.equal(received.length, 1)
    assert.equal((await platformEmailService.getPlatformEmailSettings(db)).source, 'unset', 'testing saves nothing')

    await assert.rejects(
      platformEmailService.usePlatformSmtp(fx.smtpConfig({ port: 1 }), db),
      refused('EMAIL_FAILED'),
    )
    assert.equal((await platformEmailService.getPlatformEmailSettings(db)).source, 'unset')

    const saved = await platformEmailService.usePlatformSmtp(
      fx.smtpConfig({ fromName: 'Platform Mail', fromEmail: 'noreply@platform.test' }),
      db,
    )
    assert.equal(saved.provider, 'smtp')
    assert.equal(saved.source, 'database')
    assert.equal(saved.smtp?.fromEmail, 'noreply@platform.test')

    // Encrypted password never leaks in settings response
    await fx.turnOnPlatform({
      password: encryptSecret('platform-super-secret'),
      config: fx.smtpConfig({ username: 'sysuser', fromName: 'Platform Mail', fromEmail: 'noreply@platform.test' }),
    })
    const withSecret = await platformEmailService.getPlatformEmailSettings(db)
    assert.equal(withSecret.smtp?.hasPassword, true)
    const [stored] = await db.select().from(platformEmailSettings)
    assert.ok(stored?.password && !stored.password.includes('platform-super-secret'))
    assert.equal(JSON.stringify(withSecret).includes('platform-super-secret'), false)
    assert.equal(JSON.stringify(withSecret).includes(stored.password), false)

    const turnedOff = await platformEmailService.turnOffPlatformEmail(db)
    assert.equal(turnedOff.provider, 'off')
    assert.equal(turnedOff.source, 'database')
    assert.equal(turnedOff.smtp?.fromEmail, 'noreply@platform.test')
  })

  test('shops default to platform system email with shop name as display name, and shop SMTP overrides it', async () => {
    await fx.otherShop()
    await platformEmailService.usePlatformSmtp(
      fx.smtpConfig({ fromName: 'Platform Fallback', fromEmail: 'system@platform.test' }),
      db,
    )

    // Shop without its own setup inherits system email without exposing platform credentials
    const settings = await emailService.getSettings(fx.OTHER_SHOP, db)
    assert.deepEqual(settings, {
      provider: 'platform',
      effectiveEnabled: true,
      platformConfigured: true,
      platformFromEmail: 'system@platform.test',
      smtp: null,
    })

    // Sent through system email using the shop's name as From display name and system From address
    assert.deepEqual(
      await emailService.send(fx.OTHER_SHOP, { to: 'buyer@example.test', subject: 'Welcome', html: '<p>hi</p>' }, db),
      { sent: true },
    )
    assert.equal(received.length, 1)
    assert.equal(received[0]?.from, 'system@platform.test')
    assert.match(received[0]!.raw, /From: "?Other"? <system@platform\.test>/)

    // Empty shop name falls back to platform's configured fromName
    await db.update(shops).set({ name: '   ' }).where(eq(shops.id, fx.OTHER_SHOP))
    try {
      await emailService.send(fx.OTHER_SHOP, { to: 'buyer@example.test', subject: 'Fallback', html: '<p>hi</p>' }, db)
      assert.match(received[1]!.raw, /From: "?Platform Fallback"? <system@platform\.test>/)
    } finally {
      await db.update(shops).set({ name: 'Other' }).where(eq(shops.id, fx.OTHER_SHOP))
    }

    // Shop configures its own SMTP: overrides platform system email
    await emailService.useSmtp(
      fx.OTHER_SHOP,
      fx.smtpConfig({ fromName: 'Custom Shop', fromEmail: 'custom@shop.test' }),
      db,
    )
    await emailService.send(fx.OTHER_SHOP, { to: 'buyer@example.test', subject: 'Custom', html: '<p>hi</p>' }, db)
    assert.equal(received[2]?.from, 'custom@shop.test')
    assert.match(received[2]!.raw, /From: "?Custom Shop"? <custom@shop\.test>/)

    // Shop explicitly turns email off: does NOT fall back to system email
    await emailService.turnOff(fx.OTHER_SHOP, db)
    assert.deepEqual(
      await emailService.send(fx.OTHER_SHOP, { to: 'buyer@example.test', subject: 'Off', html: '<p>hi</p>' }, db),
      { sent: false },
    )
    assert.equal(received.length, 3)

    // Shop switches back to platform: uses system email again while keeping saved shop SMTP
    const back = await emailService.usePlatform(fx.OTHER_SHOP, db)
    assert.equal(back.provider, 'platform')
    assert.equal(back.effectiveEnabled, true)
    assert.equal(back.smtp?.fromEmail, 'custom@shop.test')
    assert.deepEqual(
      await emailService.send(fx.OTHER_SHOP, { to: 'buyer@example.test', subject: 'Back', html: '<p>hi</p>' }, db),
      { sent: true },
    )
    assert.equal(received[3]?.from, 'system@platform.test')

    // Turning off platform stops platform-mode shops, while shop-SMTP shops keep sending
    await emailService.useSmtp(SHOP, fx.smtpConfig({ fromName: 'Own Shop', fromEmail: 'own@shop.test' }), db)
    await platformEmailService.turnOffPlatformEmail(db)
    assert.deepEqual(
      await emailService.send(fx.OTHER_SHOP, { to: 'buyer@example.test', subject: 'NoSys', html: '<p>hi</p>' }, db),
      { sent: false },
    )
    assert.deepEqual(
      await emailService.send(SHOP, { to: 'buyer@example.test', subject: 'StillOwn', html: '<p>hi</p>' }, db),
      { sent: true },
    )
    assert.equal(received[4]?.from, 'own@shop.test')
  })
})
