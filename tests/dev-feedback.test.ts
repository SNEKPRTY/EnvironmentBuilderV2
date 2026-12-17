import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import { REPO_ROOT } from '../viewer/bundle.ts'
import { isAllowedFeedbackDir, isLoopbackOrigin } from '../viewer/dev.ts'
import { pinBounds, pixel, readReview, sameFrame, type State } from '../viewer/feedback-record.ts'

const PNG_PREFIX = 'data:image/png;base64,'

function makePngDataUrl(width: number, height: number): string {
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#224466'
  ctx.fillRect(0, 0, width, height)
  return canvas.toDataURL('image/png')
}

function makePngBuffer(width: number, height: number): Buffer {
  const dataUrl = makePngDataUrl(width, height)
  return Buffer.from(dataUrl.slice(PNG_PREFIX.length), 'base64')
}

function makeReviewPayload(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    id: 'review-01',
    created: '2026-12-14T19:00:00.000Z',
    kind: 'note',
    text: 'Check awning alignment',
    pin: { x: 0.5, y: 0.25 },
    png: makePngDataUrl(228, 128),
    state: {
      sector: 'street',
      tick: 12,
      width: 228,
      height: 128,
    },
    ...overrides,
  }
}

function makeFrameState(): State {
  return {
    sector: 'street',
    tick: 24,
    profile: 'snekprty',
    resolution: 'half',
    weather: 'day',
    renderMode: 'splat',
    outline: false,
    textureScale: 1,
    reliefStrength: 0.5,
    rgbSigns: true,
    spillEnabled: true,
    cutawayLayer: 0,
    hideCeilings: false,
    castMode: 'off',
    opened: false,
    width: 228,
    height: 128,
    camera: {
      id: 'street',
      label: 'Street',
      eye: [1.5, 2.2, 8.0],
      target: [0, 1.0, 0],
      fov: 45,
    },
    sunOverride: {
      enabled: true,
      azimuth: 135,
      elevation: 42,
      key: 1,
      fill: 0.4,
    },
    snapshot: {
      revision: 7,
      contacts: [{ id: 'a1', part: 'door-grocery' }],
    },
  }
}

test('readReview accepts a valid v1 review JSON with real decoded PNG', () => {
  const payload = makeReviewPayload()
  const review = readReview(payload)

  assert.equal(review.version, 1)
  assert.equal(review.id, 'review-01')
  assert.equal(review.created, '2026-12-14T19:00:00.000Z')
  assert.equal(review.kind, 'note')
  assert.equal(review.text, 'Check awning alignment')
  assert.deepEqual(review.pin, { x: 0.5, y: 0.25 })
  assert.equal(review.png, payload.png)
  assert.deepEqual(review.state, payload.state)

  const unpinned = readReview(makeReviewPayload({ kind: 'good', pin: null }))
  assert.equal(unpinned.kind, 'good')
  assert.equal(unpinned.pin, null)
})

test('readReview rejects mismatched and oversized PNG dimensions', () => {
  assert.throws(
    () => readReview(makeReviewPayload({ state: { sector: 'street', tick: 0, width: 229, height: 128 } })),
    /does not match the frame/i,
  )
  assert.throws(
    () => readReview(makeReviewPayload({ state: { sector: 'street', tick: 0, width: 228, height: 129 } })),
    /does not match the frame/i,
  )

  const oversizedPng = makePngDataUrl(600, 300)
  assert.throws(
    () => readReview(makeReviewPayload({ png: oversizedPng, state: { sector: 'street', tick: 0, width: 600, height: 300 } })),
    /Unsupported PNG dimensions/i,
  )
})

test('readReview rejects invalid PNG data URLs, forged headers, APNG chunks, and trailing bytes', () => {
  assert.throws(
    () => readReview(makeReviewPayload({ png: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' })),
    /Expected a PNG capture/i,
  )

  const forgedHeader = PNG_PREFIX + Buffer.from('FAKE_PNG_HEADER_BYTES_0123456789').toString('base64')
  assert.throws(
    () => readReview(makeReviewPayload({ png: forgedHeader })),
    /Invalid PNG header/i,
  )

  const validPng = makePngBuffer(228, 128)
  const acTlChunk = Buffer.alloc(12 + 8)
  acTlChunk.writeUInt32BE(8, 0)
  acTlChunk.write('acTL', 4, 'ascii')
  const apngPng = PNG_PREFIX + Buffer.concat([validPng.subarray(0, 33), acTlChunk, validPng.subarray(33)]).toString('base64')
  assert.throws(
    () => readReview(makeReviewPayload({ png: apngPng })),
    /single frozen PNG/i,
  )

  const trailingShort = PNG_PREFIX + Buffer.concat([validPng, Buffer.from([1, 2, 3, 4])]).toString('base64')
  assert.throws(
    () => readReview(makeReviewPayload({ png: trailingShort })),
    /PNG/i,
  )

  const trailingLong = PNG_PREFIX + Buffer.concat([validPng, Buffer.alloc(16, 0xaa)]).toString('base64')
  assert.throws(
    () => readReview(makeReviewPayload({ png: trailingLong })),
    /PNG/i,
  )
})

test('sameFrame compares scalar and nested frame fields accurately', () => {
  const a = makeFrameState()
  const b = makeFrameState()
  assert.equal(sameFrame(a, b), true)

  assert.equal(sameFrame(a, { ...makeFrameState(), textureScale: 2 }), false)
  assert.equal(sameFrame(a, { ...makeFrameState(), weather: 'rain' }), false)
  assert.equal(sameFrame(a, { ...makeFrameState(), renderMode: 'hybrid' }), false)
  assert.equal(
    sameFrame(a, {
      ...makeFrameState(),
      camera: { id: 'street', label: 'Street', eye: [2.5, 2.2, 8.0], target: [0, 1.0, 0], fov: 45 },
    }),
    false,
  )
  assert.equal(
    sameFrame(a, {
      ...makeFrameState(),
      sunOverride: { enabled: true, azimuth: 135, elevation: 18, key: 1, fill: 0.4 },
    }),
    false,
  )
  assert.equal(
    sameFrame(a, {
      ...makeFrameState(),
      snapshot: { revision: 8, contacts: [{ id: 'a1', part: 'door-grocery' }] },
    }),
    false,
  )
})

test('pinBounds returns clamped 33x33 bounds for a pin and full frame for null', () => {
  assert.deepEqual(pinBounds(null, 228, 128), { left: 0, top: 0, right: 228, bottom: 128 })

  const cx = pixel(0.5, 228)
  const cy = pixel(0.25, 128)
  const centered = pinBounds({ x: 0.5, y: 0.25 }, 228, 128)
  assert.deepEqual(centered, {
    left: cx - 16,
    top: cy - 16,
    right: cx + 17,
    bottom: cy + 17,
  })
  assert.equal(centered.right - centered.left, 33)
  assert.equal(centered.bottom - centered.top, 33)

  assert.deepEqual(pinBounds({ x: 0, y: 0 }, 228, 128), { left: 0, top: 0, right: 17, bottom: 17 })
  assert.deepEqual(pinBounds({ x: 1, y: 1 }, 228, 128), { left: 211, top: 111, right: 228, bottom: 128 })
})

test('isLoopbackOrigin accepts only exact HTTP loopback origins on the active port', () => {
  assert.equal(isLoopbackOrigin('http://127.0.0.1:5174', 5174), true)
  assert.equal(isLoopbackOrigin('http://localhost:5174', 5174), true)

  assert.equal(isLoopbackOrigin('http://127.0.0.1:5175', 5174), false)
  assert.equal(isLoopbackOrigin('http://localhost:5175', 5174), false)
  assert.equal(isLoopbackOrigin('https://127.0.0.1:5174', 5174), false)
  assert.equal(isLoopbackOrigin('http://evil.example:5174', 5174), false)
  assert.equal(isLoopbackOrigin('http://localhost:5174/path', 5174), false)
  assert.equal(isLoopbackOrigin(undefined, 5174), false)
  assert.equal(isLoopbackOrigin('http://127.0.0.1:0', 0), false)
})

test('isAllowedFeedbackDir rejects repo, ancestors, blockDir, symlinks, and allows external tmpdirs', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'fb-suite-'))
  const external = mkdtempSync(join(tmpdir(), 'fb-'))
  t.after(() => {
    rmSync(tmp, { recursive: true, force: true })
    rmSync(external, { recursive: true, force: true })
  })

  const blockDir = join(tmp, 'block')
  mkdirSync(blockDir, { recursive: true })

  assert.equal(isAllowedFeedbackDir('', REPO_ROOT, blockDir), false)
  assert.equal(isAllowedFeedbackDir('   ', REPO_ROOT, blockDir), false)
  assert.equal(isAllowedFeedbackDir(REPO_ROOT, REPO_ROOT, blockDir), false)
  assert.equal(isAllowedFeedbackDir(join(REPO_ROOT, 'notes'), REPO_ROOT, blockDir), false)
  assert.equal(isAllowedFeedbackDir(dirname(REPO_ROOT), REPO_ROOT, blockDir), false)
  assert.equal(isAllowedFeedbackDir(blockDir, REPO_ROOT, blockDir), false)
  assert.equal(isAllowedFeedbackDir(join(blockDir, 'notes'), REPO_ROOT, blockDir), false)

  const linkIntoRepo = join(external, 'repo-link')
  symlinkSync(REPO_ROOT, linkIntoRepo)
  assert.equal(isAllowedFeedbackDir(linkIntoRepo, REPO_ROOT, blockDir), false)
  assert.equal(isAllowedFeedbackDir(join(linkIntoRepo, 'notes'), REPO_ROOT, blockDir), false)

  assert.equal(isAllowedFeedbackDir(external, REPO_ROOT, blockDir), true)
  assert.equal(isAllowedFeedbackDir(join(external, 'new-notes'), REPO_ROOT, blockDir), true)
})
