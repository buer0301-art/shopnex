import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, before, describe, test } from 'node:test'
import sharp from 'sharp'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'platform-storage-settings-secret-0123456789'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { platformStorageBackends } = await import('../src/files.schema')
const { fileService, platformStorageService, storageService } = await import('../src')

const bucketObjects = new Map<string, { contentType: string; body: Buffer }>()
let s3Server: ReturnType<typeof createServer>
let endpoint = ''

before(async () => {
  await prepareDatabase()
  s3Server = createServer((req, res) => {
    const urlPath = (req.url ?? '/').replace(/^\/+/, '')
    if (req.method === 'PUT') {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        bucketObjects.set(urlPath, {
          contentType: String(req.headers['content-type'] ?? ''),
          body: Buffer.concat(chunks),
        })
        res.writeHead(200)
        res.end()
      })
      return
    }
    if (req.method === 'GET') {
      const found = bucketObjects.get(urlPath)
      if (!found) {
        res.writeHead(404)
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': found.contentType })
      res.end(found.body)
      return
    }
    if (req.method === 'DELETE') {
      bucketObjects.delete(urlPath)
      res.writeHead(204)
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => s3Server.listen(0, '127.0.0.1', resolve))
  const port = (s3Server.address() as { port: number }).port
  endpoint = `http://127.0.0.1:${port}`
})

after(async () => {
  await new Promise<void>((resolve) => s3Server.close(() => resolve()))
})

async function makePngFile(name: string) {
  const buf = await sharp({
    create: { width: 900, height: 600, channels: 3, background: '#108855' },
  })
    .png()
    .toBuffer()
  const bytes = new Uint8Array(buf.byteLength)
  bytes.set(buf)
  return new File([bytes], name, { type: 'image/png' })
}

describe('database-managed platform shared R2 / S3 storage', () => {
  test('encrypts credentials, switches shared buckets without stranding historical uploads, and switches back to local disk', async () => {
    const initial = await platformStorageService.getPlatformStorageSettings(db)
    assert.equal(initial.provider, 'local')
    assert.equal(initial.source, 'unset')

    // 1. Activate shared Bucket A via database settings
    const bucketAInput = {
      preset: 'r2' as const,
      endpoint,
      region: 'auto',
      bucket: 'shared-bucket-a',
      accessKeyId: 'r2-access-a',
      secretAccessKey: 'r2-secret-key-alpha',
      publicUrl: `${endpoint}/shared-bucket-a`,
      forcePathStyle: true,
      publicAcl: false,
    }

    const testA = await platformStorageService.testPlatformStorage(bucketAInput, db)
    assert.equal(testA.ok, true)
    assert.equal(testA.steps.length, 3)

    const activeA = await platformStorageService.usePlatformS3(bucketAInput, db)
    assert.equal(activeA.provider, 's3')
    assert.equal(activeA.source, 'database')
    assert.equal(activeA.s3?.bucket, 'shared-bucket-a')
    assert.equal(activeA.s3?.hasSecret, true)
    assert.ok(!('secretAccessKey' in (activeA.s3 ?? {})))

    // Secret in DB is AES-256-GCM encrypted
    const rowsAfterA = await db.select().from(platformStorageBackends)
    assert.equal(rowsAfterA.length, 1)
    assert.ok(!rowsAfterA[0]!.secretAccessKey.includes('r2-secret-key-alpha'))

    // Shops without a private bucket automatically inherit platform storage
    const shopStorage = await storageService.getSettings('default', db)
    assert.equal(shopStorage.provider, 'platform')
    assert.equal(shopStorage.platformDefault, true)

    const fileA = await fileService.upload('default', await makePngFile('product-a.png'), {}, db)
    assert.ok(fileA.url.startsWith(`${endpoint}/shared-bucket-a/default/default/`))

    // 2. Rotate to shared Bucket B: historical uploads in Bucket A remain readable and deletable
    const bucketBInput = {
      preset: 'r2' as const,
      endpoint,
      region: 'auto',
      bucket: 'shared-bucket-b',
      accessKeyId: 'r2-access-b',
      secretAccessKey: 'r2-secret-key-beta',
      publicUrl: `${endpoint}/shared-bucket-b`,
      forcePathStyle: true,
      publicAcl: false,
    }

    const activeB = await platformStorageService.usePlatformS3(bucketBInput, db)
    assert.equal(activeB.s3?.bucket, 'shared-bucket-b')

    const fileB = await fileService.upload('default', await makePngFile('product-b.png'), {}, db)
    assert.ok(fileB.url.startsWith(`${endpoint}/shared-bucket-b/default/default/`))

    // Listing resolves both historical Bucket A URLs and current Bucket B URLs simultaneously
    const listed = await fileService.list('default', { limit: 10, offset: 0 }, db)
    const listedUrls = new Map(listed.map((f) => [f.id, f.url]))
    assert.equal(listedUrls.get(fileA.id), fileA.url)
    assert.equal(listedUrls.get(fileB.id), fileB.url)

    // Deleting historical fileA removes its objects from Bucket A cleanly
    const removedA = await fileService.remove('default', fileA.id, db)
    assert.equal(removedA?.id, fileA.id)
    assert.equal(bucketObjects.has(`shared-bucket-a/${fileA.key}`), false)

    // 3. Switch platform default back to local disk while keeping Bucket B files intact
    const backToLocal = await platformStorageService.usePlatformLocal(db)
    assert.equal(backToLocal.provider, 'local')
    assert.equal(backToLocal.source, 'database')
    assert.equal(backToLocal.s3?.bucket, 'shared-bucket-b')

    const shopStorageAfterLocal = await storageService.getSettings('default', db)
    assert.equal(shopStorageAfterLocal.provider, 'platform')
    assert.equal(shopStorageAfterLocal.platformBackend, 'local')

    // File B uploaded before switching to local disk still resolves and deletes cleanly
    const listedAfterLocal = await fileService.list('default', { limit: 10, offset: 0 }, db)
    assert.equal(listedAfterLocal.find((f) => f.id === fileB.id)?.url, fileB.url)
    const removedB = await fileService.remove('default', fileB.id, db)
    assert.equal(removedB?.id, fileB.id)
    assert.equal(bucketObjects.has(`shared-bucket-b/${fileB.key}`), false)
  })
})
