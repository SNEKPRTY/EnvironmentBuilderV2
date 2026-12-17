import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { automataMaterials, DEFAULT_TEXTURE_SCALE as AUTOMATA_SCALE } from '../src/automata/materials.ts'
import { DEFAULT_TEXTURE_SCALE, sampleSignRgb, snekprtyMaterials, surfaceSample } from '../src/private/textures/materials.ts'
import { signAtlas, signAtlasMeta } from '../src/private/textures/sign-atlas.ts'
import { surfaceAtlas, surfaceAtlasMeta } from '../src/private/textures/surface-atlas.ts'

test('0.5 default texture scale and SHA-256 provenance hold across private atlases', () => {
  assert.equal(DEFAULT_TEXTURE_SCALE, 0.5)
  assert.equal(AUTOMATA_SCALE, 0.5)
  assert.equal(Object.keys(surfaceAtlas).length, 12)
  assert.equal(Object.keys(signAtlas).length, 4)

  for (const [key, meta] of Object.entries(surfaceAtlasMeta)) {
    const raw = Buffer.from(surfaceAtlas[key as keyof typeof surfaceAtlas], 'base64')
    assert.equal(raw.length, meta.width * meta.height * 3, key)
    assert.equal(meta.meanRgb.length, 3, key)
    const pngPath = new URL(`../assets/private-textures/${meta.source}`, import.meta.url)
    if (existsSync(pngPath)) {
      const actualSha = createHash('sha256').update(readFileSync(pngPath)).digest('hex')
      assert.equal(actualSha, meta.sha256, key)
    }
  }
  for (const [key, meta] of Object.entries(signAtlasMeta)) {
    const raw = Buffer.from(signAtlas[key as keyof typeof signAtlas], 'base64')
    assert.equal(raw.length, meta.width * meta.height * 3, key)
    const pngPath = new URL(`../assets/private-textures/${meta.source}`, import.meta.url)
    if (existsSync(pngPath)) {
      const actualSha = createHash('sha256').update(readFileSync(pngPath)).digest('hex')
      assert.equal(actualSha, meta.sha256, key)
    }
  }
})

test('private RGB textures and bump gradients wrap cleanly and attenuate at distance', () => {
  for (const mat of Object.keys(surfaceAtlas) as (keyof typeof surfaceAtlas)[]) {
    const left = surfaceSample(mat, 0, 400, 1.5)
    const right = surfaceSample(mat, 1800 * 0.96 * 128 / 136, 400, 1.5)
    assert.ok(Number.isFinite(left) && Number.isFinite(right))
    const sampleIn = { material: mat, tint: 0x9e4539, u: 1.2, v: 1.4, pixelM: 0.004, nx: 0, ny: 0, nz: -1 }
    const farIn = { ...sampleIn, pixelM: 50 }
    const close = snekprtyMaterials.sampleSurface(sampleIn)
    const far = snekprtyMaterials.sampleSurface(farIn)
    assert.ok(close.every(c => Number.isFinite(c) && c >= 0 && c <= 255))
    assert.ok(far.every(c => Number.isFinite(c) && c >= 0 && c <= 255))
    assert.ok(surfaceSample(mat, 120, 120, 5000) === 0, mat + ' should fade out at extreme distance')

    const bumpClose = snekprtyMaterials.sampleBump?.(sampleIn)
    const bumpFar = snekprtyMaterials.sampleBump?.(farIn)
    assert.ok(bumpClose && bumpClose.length === 2 && bumpClose.every(Number.isFinite), mat + ' bump close')
    assert.ok(bumpFar && bumpFar.length === 2 && bumpFar.every(Number.isFinite), mat + ' bump far')
    assert.ok(Math.hypot(bumpFar[0], bumpFar[1]) <= Math.hypot(bumpClose[0], bumpClose[1]) + 1e-6)
  }
  const sign = sampleSignRgb('sign-grocery', 0.5, 0.5, 0.01)
  assert.ok(sign && sign.every(c => c >= 0 && c <= 255))
})

test('clean automata material provider operates procedurally with bump support and zero RGB sign atlas', () => {
  const input = { material: 'brick', tint: 0x9e4539, u: 0.5, v: 0.3, pixelM: 0.01, nx: 0, ny: 0, nz: -1 }
  const brick = automataMaterials.sampleSurface(input)
  const bump = automataMaterials.sampleBump?.(input)
  assert.ok(brick.every(c => Number.isFinite(c) && c >= 0 && c <= 255))
  assert.ok(bump && bump.length === 2 && bump.every(Number.isFinite))
  assert.equal(automataMaterials.sampleSign?.('sign-grocery', 0.5, 0.5, 0.01), null)
})
