// Packs 2x2 ImageGen environment sheets into src/private/textures/{surface,sign}-atlas.ts
// Run via: npm run pack-textures
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas'

const SURFACE_SOURCES = {
  'masonry.png': ['brick', 'concrete', 'asphalt', 'stucco'],
  'interior.png': ['tile', 'wood', 'timber', 'plaster'],
  'metal-fabric.png': ['steel', 'shutter', 'canvas', 'glass'],
} as const

const SIGN_SOURCE = 'signs-queens.png'
const SIGN_KEYS = ['sign-grocery', 'sign-laundry', 'sign-shops', 'sign-posters'] as const
const SIGN_W = 512
const SIGN_H = 512
const SIGN_CROPS: Record<(typeof SIGN_KEYS)[number], readonly [number, number, number, number]> = {
  'sign-grocery': [0.011, 0.011, 0.478, 0.478],
  'sign-laundry': [0.514, 0.014, 0.470, 0.470],
  'sign-shops': [0.018, 0.542, 0.464, 0.415],
  'sign-posters': [0.508, 0.508, 0.484, 0.484],
}

const SIZE = 256
const OVERLAP = 16
const SIDE = SIZE + OVERLAP

const smoothstep = (t: number) => t * t * (3 - 2 * t)
const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)))

function quadrantPixels(image: Image, index: number) {
  const n = image.width / 2
  const canvas = createCanvas(n, n)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, -(index % 2) * n, -(index >> 1) * n)
  return { n, data: ctx.getImageData(0, 0, n, n).data }
}

function packSurfaceRgb(image: Image, index: number): { base64: string; meanRgb: [number, number, number] } {
  const { n, data } = quadrantPixels(image, index)
  const step = (n * 0.96) / SIDE
  const invArea = 1 / (step * step)

  function sampleRgb(x: number, y: number): [number, number, number] {
    const u = 0.02 * n + x * step
    const v = 0.02 * n + (SIDE - 1 - y) * step
    let sr = 0
    let sg = 0
    let sb = 0
    for (let j = Math.floor(v); j < v + step; j++) {
      const wj = Math.min(j + 1, v + step) - Math.max(j, v)
      const jj = Math.max(0, Math.min(n - 1, j))
      for (let i = Math.floor(u); i < u + step; i++) {
        const wi = Math.min(i + 1, u + step) - Math.max(i, u)
        const ii = Math.max(0, Math.min(n - 1, i))
        const w = wi * wj
        const k = (jj * n + ii) * 4
        sr += w * data[k]!
        sg += w * data[k + 1]!
        sb += w * data[k + 2]!
      }
    }
    return [sr * invArea, sg * invArea, sb * invArea]
  }

  const bytes = Buffer.allocUnsafe(SIZE * SIZE * 3)
  let sumR = 0
  let sumG = 0
  let sumB = 0

  for (let y = 0; y < SIZE; y++) {
    const wrapY = y < OVERLAP
    const wy = wrapY ? smoothstep((y + 0.5) / OVERLAP) : 1
    for (let x = 0; x < SIZE; x++) {
      const wrapX = x < OVERLAP
      const wx = wrapX ? smoothstep((x + 0.5) / OVERLAP) : 1
      let r: number
      let g: number
      let b: number
      if (!wrapX && !wrapY) {
        ;[r, g, b] = sampleRgb(x, y)
      } else if (wrapX && !wrapY) {
        const [r0, g0, b0] = sampleRgb(x, y)
        const [r1, g1, b1] = sampleRgb(x + SIZE, y)
        r = r0 * wx + r1 * (1 - wx)
        g = g0 * wx + g1 * (1 - wx)
        b = b0 * wx + b1 * (1 - wx)
      } else if (!wrapX && wrapY) {
        const [r0, g0, b0] = sampleRgb(x, y)
        const [r1, g1, b1] = sampleRgb(x, y + SIZE)
        r = r0 * wy + r1 * (1 - wy)
        g = g0 * wy + g1 * (1 - wy)
        b = b0 * wy + b1 * (1 - wy)
      } else {
        const [r00, g00, b00] = sampleRgb(x, y)
        const [r10, g10, b10] = sampleRgb(x + SIZE, y)
        const [r01, g01, b01] = sampleRgb(x, y + SIZE)
        const [r11, g11, b11] = sampleRgb(x + SIZE, y + SIZE)
        const w00 = wx * wy
        const w10 = (1 - wx) * wy
        const w01 = wx * (1 - wy)
        const w11 = (1 - wx) * (1 - wy)
        r = r00 * w00 + r10 * w10 + r01 * w01 + r11 * w11
        g = g00 * w00 + g10 * w10 + g01 * w01 + g11 * w11
        b = b00 * w00 + b10 * w10 + b01 * w01 + b11 * w11
      }
      const br = clampByte(r)
      const bg = clampByte(g)
      const bb = clampByte(b)
      const dst = (y * SIZE + x) * 3
      bytes[dst] = br
      bytes[dst + 1] = bg
      bytes[dst + 2] = bb
      sumR += br
      sumG += bg
      sumB += bb
    }
  }

  const count = SIZE * SIZE
  return {
    base64: bytes.toString('base64'),
    meanRgb: [
      Math.round((sumR / count) * 100) / 100,
      Math.round((sumG / count) * 100) / 100,
      Math.round((sumB / count) * 100) / 100,
    ],
  }
}

function sheetPixels(image: Image) {
  const canvas = createCanvas(image.width, image.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0)
  return { w: image.width, h: image.height, data: ctx.getImageData(0, 0, image.width, image.height).data }
}

function packSignRgb(
  sheet: { w: number; h: number; data: Uint8ClampedArray },
  crop: readonly [number, number, number, number],
) {
  const { w: imgW, h: imgH, data } = sheet
  const [sx, sy, sw, sh] = crop
  const cropX = sx * imgW
  const cropY = sy * imgH
  const stepX = (sw * imgW) / SIGN_W
  const stepY = (sh * imgH) / SIGN_H
  const inv = 1 / (stepX * stepY)
  const polish = (v: number) => clampByte((v - 108) * 1.1 + 113)
  const bytes = Buffer.allocUnsafe(SIGN_W * SIGN_H * 3)
  for (let y = 0; y < SIGN_H; y++) {
    const v = cropY + (SIGN_H - 1 - y) * stepY
    for (let x = 0; x < SIGN_W; x++) {
      const u = cropX + x * stepX
      let sr = 0, sg = 0, sb = 0
      for (let j = Math.floor(v); j < v + stepY; j++) {
        const wj = Math.min(j + 1, v + stepY) - Math.max(j, v)
        const jj = Math.max(0, Math.min(imgH - 1, j))
        for (let i = Math.floor(u); i < u + stepX; i++) {
          const wi = Math.min(i + 1, u + stepX) - Math.max(i, u)
          const ii = Math.max(0, Math.min(imgW - 1, i))
          const weight = wi * wj
          const k = (jj * imgW + ii) * 4
          sr += weight * data[k]!
          sg += weight * data[k + 1]!
          sb += weight * data[k + 2]!
        }
      }
      const dst = (y * SIGN_W + x) * 3
      bytes[dst] = polish(sr * inv)
      bytes[dst + 1] = polish(sg * inv)
      bytes[dst + 2] = polish(sb * inv)
    }
  }
  return bytes.toString('base64')
}

const root = new URL('../', import.meta.url)
const srcDir = new URL('assets/private-textures/', root)
const outDir = new URL('src/private/textures/', root)
mkdirSync(outDir, { recursive: true })

let surfHeader = '// Generated private ImageGen 256x256 environment RGB tiles. Run: npm run pack-textures\n'
const surfEntries: string[] = []
const surfMeta: Record<string, { source: string; sha256: string; width: number; height: number; meanRgb: [number, number, number] }> = {}

for (const [name, keys] of Object.entries(SURFACE_SOURCES)) {
  const bytes = readFileSync(new URL(name, srcDir))
  const image = await loadImage(bytes)
  if (image.width !== image.height || image.width % 2) throw Error('Expected square 2x2 atlas: ' + name)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  surfHeader += `// ${name} ${image.width} square, SHA-256 ${sha256}\n`
  keys.forEach((key, i) => {
    const packed = packSurfaceRgb(image, i)
    surfEntries.push(`  ${key}: '${packed.base64}',`)
    surfMeta[key] = { source: name, sha256, width: SIZE, height: SIZE, meanRgb: packed.meanRgb }
  })
}

const surfOutput =
  surfHeader +
  `export const surfaceAtlasMeta = ${JSON.stringify(surfMeta, null, 2)} as const\n` +
  `export const surfaceAtlas = {\n${surfEntries.join('\n')}\n} as const\n`
writeFileSync(new URL('surface-atlas.ts', outDir), surfOutput)

const signBytes = readFileSync(new URL(SIGN_SOURCE, srcDir))
const signImage = await loadImage(signBytes)
if (signImage.width !== signImage.height || signImage.width % 2) throw Error('Expected square 2x2 atlas: ' + SIGN_SOURCE)
const signSha = createHash('sha256').update(signBytes).digest('hex')
const signSheet = sheetPixels(signImage)
const signEntries: string[] = []
const signMeta: Record<string, { source: string; sha256: string; width: number; height: number }> = {}
SIGN_KEYS.forEach(key => {
  signEntries.push(`  '${key}': '${packSignRgb(signSheet, SIGN_CROPS[key])}',`)
  signMeta[key] = { source: SIGN_SOURCE, sha256: signSha, width: SIGN_W, height: SIGN_H }
})
const signOutput =
  `// Generated private ImageGen Queens storefront RGB sign atlas. Run: npm run pack-textures\n` +
  `// ${SIGN_SOURCE} ${signImage.width} square, SHA-256 ${signSha}\n` +
  `export const signAtlasMeta = ${JSON.stringify(signMeta, null, 2)} as const\n` +
  `export const signAtlas = {\n${signEntries.join('\n')}\n} as const\n`
writeFileSync(new URL('sign-atlas.ts', outDir), signOutput)

console.log('Packed', Object.keys(surfMeta).length, 'surface materials and', SIGN_KEYS.length, 'sign boards')
