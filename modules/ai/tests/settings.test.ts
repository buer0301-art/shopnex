// Settings → AI (tenant-scoped): managed per tenant, shared automatically across all shops belonging to that tenant,
// and isolated from shops in other tenants.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { shops, tenants } from '@shopnex/core/schema'
import * as fx from './fixtures'

const { db, SHOP, TENANT, aiSettings } = fx
const { bindConn } = await import('@shopnex/kit')
const aiSettingsService = bindConn((await import('../src')).aiSettingsService, db)
const { AiError } = await import('../src/ai.errors')
const { decryptSecret, encryptSecret } = await import('@shopnex/db/secrets')
const { eq } = await import('drizzle-orm')

const refused = (code: string) => (e: unknown) => e instanceof AiError && e.code === code
const row = async () => (await db.select().from(aiSettings).where(eq(aiSettings.tenantId, TENANT)))[0]
const saved = (patch: Partial<typeof aiSettings.$inferInsert> = {}) =>
  db.insert(aiSettings).values({
    tenantId: TENANT,
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    brandVoice: 'Friendly',
    apiKey: encryptSecret('sk-secret-key'),
    ...patch,
  })

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

describe('tenant-level AI settings', () => {
  test('with nothing saved: no settings, and the text + visual providers tenant admins can pick', async () => {
    const { tenantId, shopsCount, settings, providers, imageProviders } = await aiSettingsService.getSettings(TENANT)
    assert.equal(tenantId, TENANT)
    assert.ok(shopsCount >= 1)
    assert.equal(settings, null)
    assert.deepEqual(
      providers.map((p) => [p.id, p.name]),
      [
        ['openai_compatible', 'OpenAI Compatible (Custom Endpoint)'],
        ['openai', 'OpenAI'],
        ['anthropic', 'Claude'],
        ['gemini', 'Google Gemini'],
      ],
    )
    assert.deepEqual(
      imageProviders.map((p) => p.id),
      ['gemini', 'openai'],
    )
  })

  test('saved settings include custom request Base URLs and never expose secret keys', async () => {
    await saved({
      baseUrl: 'https://ai-gateway.acme.test/v1',
      imageProvider: 'gemini',
      imageBaseUrl: 'https://gemini-proxy.acme.test/v1beta',
      imageModel: 'gemini-2.5-flash-image',
      imageApiKey: encryptSecret('gem-secret-key'),
    })
    const { settings } = await aiSettingsService.getSettings(TENANT)
    assert.deepEqual(settings, {
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      baseUrl: 'https://ai-gateway.acme.test/v1',
      brandVoice: 'Friendly',
      enabled: true,
      imageProvider: 'gemini',
      imageBaseUrl: 'https://gemini-proxy.acme.test/v1beta',
      imageModel: 'gemini-2.5-flash-image',
      hasImageKey: true,
    })
    const serialized = JSON.stringify(await aiSettingsService.getSettings(TENANT))
    assert.ok(!serialized.includes('sk-secret-key'))
    assert.ok(!serialized.includes('gem-secret-key'))
  })

  test('the key is stored encrypted', async () => {
    await saved()
    const stored = (await row())!.apiKey
    assert.notEqual(stored, 'sk-secret-key')
    assert.equal(decryptSecret(stored), 'sk-secret-key')
  })

  test('saving needs a key: none saved, or the provider changed without a new one', async () => {
    await assert.rejects(aiSettingsService.save(TENANT, { provider: 'anthropic' }), refused('KEY_REQUIRED'))
    await saved()
    await assert.rejects(aiSettingsService.save(TENANT, { provider: 'openai' }), refused('KEY_REQUIRED'))
    assert.equal((await row())!.provider, 'anthropic', 'nothing changed')
  })

  test('openai_compatible requires a valid request Base URL', async () => {
    await assert.rejects(
      aiSettingsService.save(TENANT, { provider: 'openai_compatible', apiKey: 'sk-compat' }),
      refused('BASE_URL_REQUIRED'),
    )
    await assert.rejects(
      aiSettingsService.save(TENANT, { provider: 'openai_compatible', apiKey: 'sk-compat', baseUrl: 'not-a-url' }),
      refused('BASE_URL_REQUIRED'),
    )
  })

  test('a separate image provider requires an image API key when it differs from the main provider', async () => {
    await assert.rejects(
      aiSettingsService.save(TENANT, {
        provider: 'anthropic',
        apiKey: 'sk-ant',
        imageProvider: 'gemini',
      }),
      refused('KEY_REQUIRED'),
    )
  })

  test('an empty key from the form means none given, not a key', async () => {
    await assert.rejects(aiSettingsService.save(TENANT, { provider: 'anthropic', apiKey: '' }), refused('KEY_REQUIRED'))
    await saved()
    await assert.rejects(aiSettingsService.save(TENANT, { provider: 'openai', apiKey: '' }), refused('KEY_REQUIRED'))
  })

  test('turning it off keeps the key and stops answering across the tenant', async () => {
    await saved()
    assert.ok(await aiSettingsService.active(SHOP))
    const { settings } = await aiSettingsService.turnOff(TENANT)
    assert.equal(settings?.enabled, false)
    assert.equal(decryptSecret((await row())!.apiKey), 'sk-secret-key')
    assert.equal(await aiSettingsService.active(SHOP), null)
    assert.equal(await aiSettingsService.activeImage(SHOP), null)
  })

  test('multiple shops under the same tenant share one AI configuration, while other tenants remain isolated', async () => {
    const secondShopId = `branch-shop-${Date.now()}`
    const otherTenantId = `other-tenant-${Date.now()}`
    const otherShopId = `other-shop-${Date.now()}`

    await db.insert(shops).values({
      id: secondShopId,
      tenantId: TENANT,
      name: 'Branch Shop 2',
      slug: secondShopId,
      subdomain: secondShopId,
    })
    await db.insert(tenants).values({
      id: otherTenantId,
      name: 'Other Tenant',
      slug: otherTenantId,
    })
    await db.insert(shops).values({
      id: otherShopId,
      tenantId: otherTenantId,
      name: 'Other Tenant Shop',
      slug: otherShopId,
      subdomain: otherShopId,
    })

    try {
      await saved({
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        baseUrl: 'https://gateway.tenant1.test/v1beta',
      })

      const info = await aiSettingsService.getSettings(TENANT)
      assert.ok(info.shopsCount >= 2, 'counts all shops belonging to the tenant')

      // Both shops in TENANT share the exact same text & visual AI capabilities
      const shop1Ai = await aiSettingsService.active(SHOP)
      const shop2Ai = await aiSettingsService.active(secondShopId)
      assert.equal(shop1Ai?.name, 'Google Gemini')
      assert.equal(shop2Ai?.name, 'Google Gemini')
      assert.equal((await aiSettingsService.activeImage(SHOP))?.provider, 'gemini')
      assert.equal((await aiSettingsService.activeImage(secondShopId))?.provider, 'gemini')

      // Other tenant and its shop do NOT see or inherit TENANT's AI settings
      assert.equal((await aiSettingsService.getSettings(otherTenantId)).settings, null)
      assert.equal(await aiSettingsService.active(otherShopId), null)
      assert.equal(await aiSettingsService.activeImage(otherShopId), null)

      // Turning off AI for TENANT turns it off for both shops simultaneously
      await aiSettingsService.turnOff(TENANT)
      assert.equal(await aiSettingsService.active(SHOP), null)
      assert.equal(await aiSettingsService.active(secondShopId), null)
    } finally {
      await db.delete(shops).where(eq(shops.id, secondShopId))
      await db.delete(shops).where(eq(shops.id, otherShopId))
      await db.delete(tenants).where(eq(tenants.id, otherTenantId))
    }
  })
})
