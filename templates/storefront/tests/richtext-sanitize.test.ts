import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { sanitizeRichText } from '../src/core/drops'

describe('sanitizeRichText', () => {
  test('strips unquoted, entity-encoded, nested and SVG XSS vectors while keeping safe rich text', () => {
    const dirty = [
      '<p>Hello <strong>world</strong>!</p>',
      '<a href=javascript:alert(1)>unquoted</a>',
      '<a href="&#106;avascript:alert(2)">entity</a>',
      '<scr<script>ipt>alert(3)</script>',
      '<svg/onload=alert(4)>',
      '<img src="https://example.com/pic.jpg" alt="Pic" onerror=alert(5)>',
      '<a href="https://example.com/ok">safe</a>',
    ].join(' ')

    const clean = sanitizeRichText(dirty)
    assert.ok(!clean.includes('javascript:'), clean)
    assert.ok(!clean.includes('<script'), clean)
    assert.ok(!clean.includes('<svg'), clean)
    assert.ok(!clean.includes('onload'), clean)
    assert.ok(!clean.includes('onerror'), clean)
    assert.ok(clean.includes('<p>Hello <strong>world</strong>!</p>'), clean)
    assert.ok(clean.includes('<a href="https://example.com/ok">safe</a>'), clean)
    assert.ok(clean.includes('<img src="https://example.com/pic.jpg" alt="Pic" />'), clean)
  })
})
