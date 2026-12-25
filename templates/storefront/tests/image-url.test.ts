// `image_url` with a width: server-stored files get ?width=, other URLs stay as they are
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createLiquid } from '../src/core/liquid'

const dir = new URL('../themes/shopco', import.meta.url).pathname
const local = 'https://shop.test/api/files/default/a1b2.png'
const render = async (template: string, src = local) => {
  return createLiquid('shopco', dir).parseAndRender(template, { src, request: { origin: 'https://shop.test' } })
}

describe('image_url', () => {
  test('without a width it is the plain absolute URL', async () => {
    assert.equal(await render('{{ src | image_url }}'), local)
    assert.equal(await render('{{ "/api/files/default/a1b2.png" | image_url }}'), local)
  })
  test('width: adds ?width= to files stored on the server', async () => {
    assert.equal(await render('{{ src | image_url: width: 600 }}'), `${local}?width=600`)
    assert.equal(await render('{{ src | image_url: 600 }}'), `${local}?width=600`)
  })
  test('ignores a width that is not a positive number', async () => {
    assert.equal(await render('{{ src | image_url: width: 0 }}'), local)
    assert.equal(await render('{{ src | image_url: width: "big" }}'), local)
  })
  test('leaves other URLs (S3, a CDN) alone', async () => {
    const s3 = 'https://bucket.s3.example.com/default/a1b2.png'
    assert.equal(await render('{{ src | image_url: width: 600 }}', s3), s3)
  })
  test('maps pre-sliced tenant/shop cloud images and legacy v1 images to snapped 400/800/1600 WebP variants, leaving GIFs and plain URLs alone', async () => {
    const cloudJpg = 'https://cdn.platform.test/t1/s1/0b9e8d3c-1111-4222-8333-444455556666.jpg'
    assert.equal(await render('{{ src | image_url }}', cloudJpg), cloudJpg)
    assert.equal(
      await render('{{ src | image_url: width: 320 }}', cloudJpg),
      'https://cdn.platform.test/t1/s1/.resized/0b9e8d3c-1111-4222-8333-444455556666-400.webp',
    )
    assert.equal(
      await render('{{ src | image_url: width: 600 }}', cloudJpg),
      'https://cdn.platform.test/t1/s1/.resized/0b9e8d3c-1111-4222-8333-444455556666-800.webp',
    )
    assert.equal(
      await render('{{ src | image_url: width: 2400 }}', cloudJpg),
      'https://cdn.platform.test/t1/s1/.resized/0b9e8d3c-1111-4222-8333-444455556666-1600.webp',
    )
    const cloudGif = 'https://cdn.platform.test/t1/s1/0b9e8d3c-1111-4222-8333-444455556666.gif'
    assert.equal(await render('{{ src | image_url: width: 600 }}', cloudGif), cloudGif)

    const legacyV1 = 'https://cdn.platform.test/v1/t1/s1/a1b2-uuid.jpg'
    assert.equal(
      await render('{{ src | image_url: width: 600 }}', legacyV1),
      'https://cdn.platform.test/v1/.resized/t1/s1/a1b2-uuid-800.webp',
    )

    const external = 'https://cdn.external.test/images/products/hero.jpg'
    assert.equal(await render('{{ src | image_url: width: 600 }}', external), external)
  })
})
