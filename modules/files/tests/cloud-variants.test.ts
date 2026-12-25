import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, before, describe, test } from 'node:test'
import sharp from 'sharp'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'cloud-variants-test-secret-0123456789'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { fileService } = await import('../src')

interface StoredObject {
  contentType: string
  cacheControl: string
  body: Buffer
}

const bucketObjects = new Map<string, StoredObject>()
let s3Server: ReturnType<typeof createServer>

before(async () => {
  await prepareDatabase()
  s3Server = createServer((req, res) => {
    const objectPath = (req.url ?? '/').replace(/^\/test-bucket\//, '')
    if (req.method === 'PUT') {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        bucketObjects.set(objectPath, {
          contentType: String(req.headers['content-type'] ?? ''),
          cacheControl: String(req.headers['cache-control'] ?? ''),
          body: Buffer.concat(chunks),
        })
        res.writeHead(200)
        res.end()
      })
      return
    }
    if (req.method === 'DELETE') {
      bucketObjects.delete(objectPath)
      res.writeHead(204)
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => s3Server.listen(0, '127.0.0.1', resolve))
  const port = (s3Server.address() as { port: number }).port

  process.env.PLATFORM_S3_ENDPOINT = `http://127.0.0.1:${port}`
  process.env.PLATFORM_S3_BUCKET = 'test-bucket'
  process.env.PLATFORM_S3_ACCESS_KEY_ID = 'test-access-key'
  process.env.PLATFORM_S3_SECRET_ACCESS_KEY = 'test-secret-key'
  process.env.PLATFORM_S3_PUBLIC_URL = 'https://cdn.platform.test'
  process.env.PLATFORM_S3_FORCE_PATH_STYLE = 'true'
})

after(async () => {
  delete process.env.PLATFORM_S3_ENDPOINT
  delete process.env.PLATFORM_S3_BUCKET
  delete process.env.PLATFORM_S3_ACCESS_KEY_ID
  delete process.env.PLATFORM_S3_SECRET_ACCESS_KEY
  delete process.env.PLATFORM_S3_PUBLIC_URL
  await new Promise<void>((resolve) => s3Server.close(() => resolve()))
})

describe('R2 / S3 pre-sliced WebP variants', () => {
  test('pre-generates 400w, 800w and 1600w WebP objects on upload (never enlarging) and deletes all 4 objects on remove', async () => {
    const rawPng = await sharp({
      create: { width: 1200, height: 600, channels: 3, background: '#2266aa' },
    })
      .png()
      .toBuffer()

    const bytes = new Uint8Array(rawPng.byteLength)
    bytes.set(rawPng)
    const uploaded = await fileService.upload('default', new File([bytes], 'hero.png', { type: 'image/png' }), {}, db)

    assert.match(uploaded.key, /^default\/default\/[0-9a-f-]+\.png$/)
    assert.equal(uploaded.url, `https://cdn.platform.test/${uploaded.key}`)
    assert.equal(bucketObjects.size, 4)

    const filenameBase = uploaded.key.split('/').pop()!.replace(/\.png$/, '')
    const expectedWidths = [
      [400, 400],
      [800, 800],
      [1600, 1200], // original is 1200px wide, so 1600w tier is capped at 1200px
    ] as const

    for (const [tier, actualWidth] of expectedWidths) {
      const variantKey = `default/default/.resized/${filenameBase}-${tier}.webp`
      const obj = bucketObjects.get(variantKey)
      assert.ok(obj, `missing variant ${variantKey}`)
      assert.equal(obj.contentType, 'image/webp')
      assert.equal(obj.cacheControl, 'public, max-age=31536000, immutable')
      const meta = await sharp(obj.body).metadata()
      assert.equal(meta.format, 'webp')
      assert.equal(meta.width, actualWidth)
    }

    await fileService.remove('default', uploaded.id, db)
    assert.equal(bucketObjects.size, 0)
  })
})
