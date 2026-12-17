import {
  defaultMaterialTints,
  proceduralBump,
  proceduralRoughness,
  proceduralSample,
  wetPuddleMask,
  type MaterialProvider,
  type MaterialSampleInput,
} from '../../automata/materials.ts'
import { surfaceAtlas, surfaceAtlasMeta } from './surface-atlas.ts'
import { signAtlas, signAtlasMeta } from './sign-atlas.ts'

export const DEFAULT_TEXTURE_SCALE = 0.5

export type SurfaceMaterialKey = keyof typeof surfaceAtlas
export type SignAtlasKey = keyof typeof signAtlas

interface SurfacePyramid {
  rgb: Uint8Array[]
  lum: Float32Array[]
  meanRgb: readonly [number, number, number]
  meanLum: number
}

interface RgbPyramid {
  width: number
  height: number
  levels: Uint8Array[]
}

interface MatTuning {
  tintStrength: number
  detailContrast: number
  lodBias: number
  bumpStrength: number
  bumpCutoffMm: number
}

export const SIZE = 256
const OVERLAP = 16
// Physical repeat in mm per tile at scale=1.0; at DEFAULT_TEXTURE_SCALE=0.5, tiles repeat twice as densely.
// Keep 0.96 * 256 / 272 matching the 2% edge inset + 16px periodic overlap crop factor.
export const CROP_SCALE = (0.96 * SIZE) / (SIZE + OVERLAP)

export const NOMINAL_MM: Record<SurfaceMaterialKey, number> = {
  brick: 2300,
  concrete: 3500,
  asphalt: 2200,
  stucco: 2800,
  tile: 3200,
  wood: 5200,
  timber: 2800,
  plaster: 3400,
  steel: 2400,
  shutter: 5000,
  canvas: 900,
  glass: 2400,
}

export const MAT_TUNING: Record<SurfaceMaterialKey, MatTuning> = {
  brick: { tintStrength: 0.82, detailContrast: 1.0, lodBias: 0, bumpStrength: 3.2, bumpCutoffMm: 260 },
  concrete: { tintStrength: 0.88, detailContrast: 0.65, lodBias: 0.25, bumpStrength: 1.7, bumpCutoffMm: 460 },
  asphalt: { tintStrength: 0.9, detailContrast: 0.84, lodBias: 0.15, bumpStrength: 1.4, bumpCutoffMm: 180 },
  stucco: { tintStrength: 0.9, detailContrast: 0.42, lodBias: 0.85, bumpStrength: 0.45, bumpCutoffMm: 220 },
  tile: { tintStrength: 0.84, detailContrast: 0.95, lodBias: 0, bumpStrength: 2.8, bumpCutoffMm: 360 },
  wood: { tintStrength: 0.84, detailContrast: 0.88, lodBias: 0.1, bumpStrength: 2.0, bumpCutoffMm: 420 },
  timber: { tintStrength: 0.85, detailContrast: 0.92, lodBias: 0.05, bumpStrength: 2.2, bumpCutoffMm: 320 },
  plaster: { tintStrength: 0.96, detailContrast: 0.14, lodBias: 1.5, bumpStrength: 0.12, bumpCutoffMm: 200 },
  steel: { tintStrength: 0.86, detailContrast: 0.95, lodBias: 0, bumpStrength: 2.4, bumpCutoffMm: 280 },
  shutter: { tintStrength: 0.84, detailContrast: 1.05, lodBias: 0, bumpStrength: 3.2, bumpCutoffMm: 170 },
  canvas: { tintStrength: 0.88, detailContrast: 0.85, lodBias: 0.15, bumpStrength: 1.3, bumpCutoffMm: 130 },
  glass: { tintStrength: 0.9, detailContrast: 0.4, lodBias: 0.65, bumpStrength: 0.18, bumpCutoffMm: 220 },
}

export const SNEKPRTY_BASE_ROUGHNESS: Record<SurfaceMaterialKey, number> = {
  brick: 0.88,
  concrete: 0.85,
  stucco: 0.90,
  asphalt: 0.78,
  tile: 0.40,
  plaster: 0.72,
  wood: 0.68,
  timber: 0.68,
  steel: 0.36,
  shutter: 0.36,
  canvas: 0.86,
  glass: 0.08,
}

const surfacePyramids: Partial<Record<SurfaceMaterialKey, SurfacePyramid>> = {}
const signPyramids: Partial<Record<SignAtlasKey, RgbPyramid>> = {}

export function getSurfacePyramid(material: SurfaceMaterialKey): SurfacePyramid {
  return (surfacePyramids[material] ??= decodeSurface(material))
}

export function getSignPyramid(key: SignAtlasKey): RgbPyramid {
  return (signPyramids[key] ??= decodeSign(key))
}

const clamp = (x: number) => Math.max(0, Math.min(1, x))
const smooth = (x: number) => x * x * (3 - 2 * x)
const band = (pixel: number, period: number) => smooth(clamp(1.6 - (3.2 * pixel) / period))
const clampRatio = (x: number) => Math.max(0.06, Math.min(2.8, x))

function hash(i: number, j: number) {
  let n = Math.imul(i, 1597334677) ^ Math.imul(j, 3812015801)
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
  return (n ^ (n >>> 15)) / 2147483648
}

function noise(x: number, y: number) {
  const i = Math.floor(x)
  const j = Math.floor(y)
  const u = smooth(x - i)
  const v = smooth(y - j)
  return (
    (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) +
    (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v
  )
}

function decodeSurface(material: SurfaceMaterialKey): SurfacePyramid {
  const bytes = atob(surfaceAtlas[material])
  const pixelCount = SIZE * SIZE
  const baseRgb = new Uint8Array(pixelCount * 3)
  const baseLum = new Float32Array(pixelCount)
  let lumSum = 0
  for (let i = 0; i < pixelCount; i++) {
    const k = i * 3
    const r = bytes.charCodeAt(k)
    const g = bytes.charCodeAt(k + 1)
    const b = bytes.charCodeAt(k + 2)
    baseRgb[k] = r
    baseRgb[k + 1] = g
    baseRgb[k + 2] = b
    const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
    baseLum[i] = l
    lumSum += l
  }

  const rgbLevels: Uint8Array[] = [baseRgb]
  const lumLevels: Float32Array[] = [baseLum]

  for (let n = SIZE; n > 4; n >>= 1) {
    const prevRgb = rgbLevels[rgbLevels.length - 1]!
    const prevLum = lumLevels[lumLevels.length - 1]!
    const nw = n >> 1
    const nextRgb = new Uint8Array(nw * nw * 3)
    const nextLum = new Float32Array(nw * nw)
    for (let y = 0, k = 0, lk = 0; y < n; y += 2) {
      for (let x = 0; x < n; x += 2) {
        const i0 = (y * n + x) * 3
        const i1 = i0 + 3
        const i2 = i0 + n * 3
        const i3 = i2 + 3
        nextRgb[k++] = (prevRgb[i0]! + prevRgb[i1]! + prevRgb[i2]! + prevRgb[i3]!) >> 2
        nextRgb[k++] = (prevRgb[i0 + 1]! + prevRgb[i1 + 1]! + prevRgb[i2 + 1]! + prevRgb[i3 + 1]!) >> 2
        nextRgb[k++] = (prevRgb[i0 + 2]! + prevRgb[i1 + 2]! + prevRgb[i2 + 2]! + prevRgb[i3 + 2]!) >> 2

        const li = y * n + x
        nextLum[lk++] = (prevLum[li]! + prevLum[li + 1]! + prevLum[li + n]! + prevLum[li + n + 1]!) * 0.25
      }
    }
    rgbLevels.push(nextRgb)
    lumLevels.push(nextLum)
  }

  const meta = surfaceAtlasMeta[material]
  return {
    rgb: rgbLevels,
    lum: lumLevels,
    meanRgb: meta.meanRgb,
    meanLum: lumSum / pixelCount,
  }
}

function decodeSign(key: SignAtlasKey): RgbPyramid {
  const bytes = atob(signAtlas[key])
  const base = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) base[i] = bytes.charCodeAt(i)
  const meta = signAtlasMeta[key]
  let w: number = meta.width
  let h: number = meta.height
  const levels: Uint8Array[] = [base]
  while (w > 4 && h > 4) {
    const a = levels[levels.length - 1]!
    const nw = w >> 1
    const nh = h >> 1
    const b = new Uint8Array(nw * nh * 3)
    for (let y = 0, k = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        const i0 = (y * w + x) * 3
        const i1 = i0 + 3
        const i2 = i0 + w * 3
        const i3 = i2 + 3
        b[k++] = (a[i0]! + a[i1]! + a[i2]! + a[i3]!) >> 2
        b[k++] = (a[i0 + 1]! + a[i1 + 1]! + a[i2 + 1]! + a[i3 + 1]!) >> 2
        b[k++] = (a[i0 + 2]! + a[i1 + 2]! + a[i2 + 2]! + a[i3 + 2]!) >> 2
      }
    }
    levels.push(b)
    w = nw
    h = nh
  }
  return { width: meta.width, height: meta.height, levels }
}

function bilinearScalar(levels: Float32Array[], level: number, u: number, v: number): number {
  const a = levels[level]!
  const n = SIZE >> level
  const mask = n - 1
  const x = u * n - 0.5
  const y = v * n - 0.5
  const i = Math.floor(x)
  const j = Math.floor(y)
  const s = x - i
  const t = y - j
  const left = i & mask
  const right = (i + 1) & mask
  const bottom = (j & mask) * n
  const top = ((j + 1) & mask) * n
  return (
    (a[bottom + left]! * (1 - s) + a[bottom + right]! * s) * (1 - t) +
    (a[top + left]! * (1 - s) + a[top + right]! * s) * t
  )
}

function bilinearWrapRgb(levels: Uint8Array[], level: number, u: number, v: number, out: [number, number, number]): void {
  const a = levels[level]!
  const n = SIZE >> level
  const mask = n - 1
  const x = u * n - 0.5
  const y = v * n - 0.5
  const i = Math.floor(x)
  const j = Math.floor(y)
  const s = x - i
  const t = y - j
  const left = i & mask
  const right = (i + 1) & mask
  const bottom = (j & mask) * n
  const top = ((j + 1) & mask) * n
  const c00 = (bottom + left) * 3
  const c10 = (bottom + right) * 3
  const c01 = (top + left) * 3
  const c11 = (top + right) * 3
  const w00 = (1 - s) * (1 - t)
  const w10 = s * (1 - t)
  const w01 = (1 - s) * t
  const w11 = s * t
  out[0] = a[c00]! * w00 + a[c10]! * w10 + a[c01]! * w01 + a[c11]! * w11
  out[1] = a[c00 + 1]! * w00 + a[c10 + 1]! * w10 + a[c01 + 1]! * w01 + a[c11 + 1]! * w11
  out[2] = a[c00 + 2]! * w00 + a[c10 + 2]! * w10 + a[c01 + 2]! * w01 + a[c11 + 2]! * w11
}

function bilinearRgb(pyr: RgbPyramid, level: number, u: number, v: number): [number, number, number] {
  const a = pyr.levels[level]!
  const w = pyr.width >> level
  const h = pyr.height >> level
  const maxX = w - 1
  const maxY = h - 1
  const x = Math.max(0, Math.min(maxX, u * w - 0.5))
  const y = Math.max(0, Math.min(maxY, v * h - 0.5))
  const i = Math.floor(x)
  const j = Math.floor(y)
  const s = x - i
  const t = y - j
  const left = Math.min(maxX, Math.max(0, i))
  const right = Math.min(maxX, left + 1)
  const bottom = Math.min(maxY, Math.max(0, j)) * w
  const top = Math.min(maxY, Math.max(0, j + 1)) * w
  const c00 = (bottom + left) * 3
  const c10 = (bottom + right) * 3
  const c01 = (top + left) * 3
  const c11 = (top + right) * 3
  const w00 = (1 - s) * (1 - t)
  const w10 = s * (1 - t)
  const w01 = (1 - s) * t
  const w11 = s * t
  return [
    a[c00]! * w00 + a[c10]! * w10 + a[c01]! * w01 + a[c11]! * w11,
    a[c00 + 1]! * w00 + a[c10 + 1]! * w10 + a[c01 + 1]! * w01 + a[c11 + 1]! * w11,
    a[c00 + 2]! * w00 + a[c10 + 2]! * w10 + a[c01 + 2]! * w01 + a[c11 + 2]! * w11,
  ]
}

const rgbScratchA: [number, number, number] = [0, 0, 0]
const rgbScratchB: [number, number, number] = [0, 0, 0]

export function surfaceSample(material: SurfaceMaterialKey, xMm: number, yMm: number, pixelMm: number): number {
  const repeatMm = NOMINAL_MM[material] * CROP_SCALE
  if (pixelMm >= repeatMm / 4) return 0
  const pyr = (surfacePyramids[material] ??= decodeSurface(material))
  const lod = Math.max(0, Math.min(pyr.lum.length - 1.0001, Math.log2((pixelMm * SIZE) / repeatMm)))
  const l = Math.floor(lod)
  const t = lod - l
  const u = xMm / repeatMm
  const v = yMm / repeatMm
  const a = bilinearScalar(pyr.lum, l, u, v)
  const val = (t === 0 ? a : a + (bilinearScalar(pyr.lum, l + 1, u, v) - a) * t) - pyr.meanLum
  const distFade = band(pixelMm, repeatMm / 2) / (1 + (pixelMm * 14) / repeatMm)
  return val * 4.5 * distFade
}

export function sampleSignRgb(key: string, u: number, v: number, pixelUv: number): [number, number, number] | null {
  if (!Object.hasOwn(signAtlas, key)) return null
  const k = key as SignAtlasKey
  const pyr = (signPyramids[k] ??= decodeSign(k))
  const lod = Math.max(0, Math.min(pyr.levels.length - 1.0001, Math.log2(Math.max(1e-4, pixelUv) * pyr.width) - 0.55))
  const l = Math.floor(lod)
  const t = lod - l
  const cu = clamp(u)
  const cv = clamp(v)
  const a = bilinearRgb(pyr, l, cu, cv)
  if (t === 0) return a
  const b = bilinearRgb(pyr, l + 1, cu, cv)
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

export function sampleSnekprtySurface(input: MaterialSampleInput): [number, number, number] {
  if (!Object.hasOwn(surfaceAtlas, input.material)) return proceduralSample(input)
  const mat = input.material as SurfaceMaterialKey
  const pyr = (surfacePyramids[mat] ??= decodeSurface(mat))
  const tune = MAT_TUNING[mat]
  const scale = Math.max(0.1, input.textureScale ?? DEFAULT_TEXTURE_SCALE)
  const strength = Math.max(0, input.reliefStrength ?? 1)
  const repeatMm = NOMINAL_MM[mat] * CROP_SCALE
  const xMm = (input.u * 1000) / scale
  const yMm = (input.v * 1000) / scale
  const pixelMm = Math.max(0.5, (input.pixelM * 1000) / scale)
  const u = xMm / repeatMm
  const v = yMm / repeatMm

  const lod = Math.max(
    0,
    Math.min(pyr.rgb.length - 1.0001, Math.log2((pixelMm * SIZE) / repeatMm) + tune.lodBias),
  )
  const l = Math.floor(lod)
  const t = lod - l
  bilinearWrapRgb(pyr.rgb, l, u, v, rgbScratchA)
  let sr = rgbScratchA[0]
  let sg = rgbScratchA[1]
  let sb = rgbScratchA[2]
  if (t > 0) {
    bilinearWrapRgb(pyr.rgb, l + 1, u, v, rgbScratchB)
    sr += (rgbScratchB[0] - sr) * t
    sg += (rgbScratchB[1] - sg) * t
    sb += (rgbScratchB[2] - sb) * t
  }

  const [mr, mg, mb] = pyr.meanRgb
  const distAtten = band(pixelMm, repeatMm * 0.75)
  const detailMix = Math.min(1.5, tune.detailContrast * strength) * (0.25 + 0.75 * distAtten)
  let tr = mr + (sr - mr) * detailMix
  let tg = mg + (sg - mg) * detailMix
  let tb = mb + (sb - mb) * detailMix

  const tint = input.tint || defaultMaterialTints[mat] || 0xb0aba0
  const tintR = (tint >> 16) & 255
  const tintG = (tint >> 8) & 255
  const tintB = tint & 255

  const rRatio = clampRatio(tintR / Math.max(16, mr))
  const gRatio = clampRatio(tintG / Math.max(16, mg))
  const bRatio = clampRatio(tintB / Math.max(16, mb))

  let effTintStrength = tune.tintStrength
  let mortarMask = 0
  if (mat === 'brick') {
    const chroma = Math.max(tr, tg, tb) - Math.min(tr, tg, tb)
    mortarMask = smooth(clamp((44 - chroma) / 16))
    effTintStrength *= 1 - 0.88 * mortarMask
    if (mortarMask > 0.01) {
      const lum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb
      const mMix = 0.52 * mortarMask
      tr = tr * (1 - mMix) + lum * 1.09 * mMix
      tg = tg * (1 - mMix) + lum * 1.04 * mMix
      tb = tb * (1 - mMix) + lum * 0.97 * mMix
    }
  } else if (mat === 'tile') {
    const lum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb
    const groutMask = smooth(clamp((168 - lum) / 36))
    effTintStrength *= 1 - 0.85 * groutMask
  }

  const rr = tr * rRatio
  const rg = tg * gRatio
  const rb = tb * bRatio
  let outR = tr + (rr - tr) * effTintStrength
  let outG = tg + (rg - tg) * effTintStrength
  let outB = tb + (rb - tb) * effTintStrength

  // Macro-weathering in world/UV space (band-limited via pixelMm, preserving crisp 256x256 micro-detail)
  if (mat === 'brick') {
    const brickFace = 1 - mortarMask
    if (brickFace > 0.01) {
      const batchNoise = noise(xMm / 2200 + 4.3, yMm / 1800 - 2.1) * band(pixelMm, 2200)
      const warmShift = batchNoise * 0.085 * brickFace
      outR *= 1 + warmShift
      outG *= 1 + warmShift * 0.35
      outB *= 1 - warmShift * 0.65

      const dripFade = band(pixelMm, 340) * brickFace
      if (dripFade > 0.005) {
        const dripX = noise(xMm / 260 + 9.7, yMm / 2200 + 3.1)
        const dripMod = noise(xMm / 720 - 4.1, yMm / 1300 + 8.3)
        const coursePhase = ((input.v % 3.2) + 3.2) % 3.2
        const upperBias = clamp(0.45 + 0.55 * smooth(clamp(coursePhase / 2.8)))
        const darkDrip = clamp((dripX - 0.12) / 0.48) * upperBias * dripFade
        const effl = clamp((-dripX - 0.18) / 0.45) * clamp(dripMod + 0.35) * upperBias * dripFade
        outR = outR * (1 - 0.10 * darkDrip - 0.04 * effl) + 198 * 0.10 * effl
        outG = outG * (1 - 0.11 * darkDrip - 0.04 * effl) + 194 * 0.10 * effl
        outB = outB * (1 - 0.12 * darkDrip - 0.04 * effl) + 184 * 0.10 * effl
      }
    }
  } else if (mat === 'concrete') {
    const patch = noise(xMm / 1900 - 2.3, yMm / 1900 + 5.1) * band(pixelMm, 900)
    const curbGrime =
      input.ny > 0.7
        ? smooth(clamp((0.72 - Math.abs(input.v + 1)) / 0.72)) *
          clamp(0.65 + 0.35 * noise(xMm / 900, yMm / 900)) *
          band(pixelMm, 1200)
        : 0
    const grime = 1 - 0.03 * clamp(patch + 0.35) - 0.08 * curbGrime
    const pathBand =
      input.ny > 0.7
        ? Math.exp(-Math.pow((input.v - 1.7) / 1.1, 2)) *
          clamp(0.55 + 0.45 * noise(xMm / 2600 + 3.7, yMm / 1900 - 1.4)) *
          band(pixelMm, 1400)
        : 0
    const polish = 1 + 0.04 * pathBand
    outR = outR * grime * polish + 4 * pathBand
    outG = outG * grime * polish + 4 * pathBand
    outB = outB * grime * polish + 3 * pathBand
  } else if (mat === 'asphalt') {
    const wheelTrack =
      input.ny > 0.7
        ? Math.pow(0.5 + 0.5 * Math.sin((input.v + 1.8) * 3.9), 2) *
          clamp(0.65 + 0.35 * noise(xMm / 4500, yMm / 2400)) *
          band(pixelMm, 600)
        : 0
    let tarMask = 0
    const tarFade = band(pixelMm, 95)
    if (tarFade > 0.005) {
      const warpU = input.u + 0.55 * noise(input.u * 0.35 + 2.1, input.v * 0.35 - 1.3)
      const warpV = input.v + 0.55 * noise(input.u * 0.35 - 5.7, input.v * 0.35 + 4.8)
      const du = Math.abs((((warpU / 4.2) % 1) + 1) % 1 - 0.5) * 4.2
      const dv = Math.abs((((warpV / 3.4) % 1) + 1) % 1 - 0.5) * 3.4
      const sw = Math.max(0.016, input.pixelM * 1.4)
      const seamLine = Math.max(
        smooth(clamp((sw - du) / (sw * 0.55))),
        smooth(clamp((sw - dv) / (sw * 0.55))),
      )
      const seamGate = smooth(clamp((noise(input.u * 0.55 - 3.2, input.v * 0.55 + 7.1) - 0.05) / 0.3))
      tarMask = seamLine * seamGate * tarFade
    }
    const aspDark = 1 - 0.10 * wheelTrack - 0.18 * tarMask
    outR *= aspDark
    outG *= aspDark
    outB *= aspDark
  } else if (mat === 'wood' || mat === 'timber') {
    const woodFade = band(pixelMm, 420)
    if (woodFade > 0.005) {
      const plankRow = Math.floor(yMm / 240)
      const plankSpan = Math.floor((xMm + (plankRow & 1) * 900) / 1800)
      const plankHash = hash(plankSpan, plankRow)
      const groupNoise = noise(xMm / 3400 + 6.1, yMm / 2600 - 3.9)
      const tempShift = (plankHash * 0.55 + groupNoise * 0.45) * woodFade
      const lumShift = (hash(plankSpan + 17, plankRow - 9) * 0.45 + groupNoise * 0.55) * woodFade
      outR *= 1 + 0.075 * lumShift + 0.05 * tempShift
      outG *= 1 + 0.07 * lumShift + 0.015 * tempShift
      outB *= 1 + 0.06 * lumShift - 0.055 * tempShift
    }
  }

  const cloud = noise(xMm / 2100 + 17, yMm / 2400) * band(pixelMm, 2600)
  if (mat !== 'plaster' && mat !== 'stucco') {
    const cloudMod = 1 + 0.025 * (cloud - 0.5)
    outR *= cloudMod
    outG *= cloudMod
    outB *= cloudMod
  }

  if (input.condition === 'worn' || input.condition === 'weathered') {
    const wear = clamp(0.45 + 0.4 * (cloud - 0.5))
    const wearDark = mat === 'plaster' ? 0.02 : input.condition === 'worn' ? 0.09 : 0.045
    const wearLift = mat === 'plaster' ? 1.5 : input.condition === 'worn' ? 9 : 4.5
    outR = outR * (1 - wearDark * wear) + wearLift * wear
    outG = outG * (1 - wearDark * wear) + wearLift * wear
    outB = outB * (1 - wearDark * wear) + wearLift * wear
  } else if (input.condition === 'wet') {
    const wetLift = 8 * Math.pow(Math.max(0, input.ny), 3)
    outR = outR * 0.78 + wetLift * 0.88
    outG = outG * 0.8 + wetLift * 0.94
    outB = outB * 0.84 + wetLift * 1.05
  }

  return [
    Math.max(0, Math.min(255, outR)),
    Math.max(0, Math.min(255, outG)),
    Math.max(0, Math.min(255, outB)),
  ]
}

/** Sample band-limited tangent height slope [dL/du, dL/dv] from the 256x256 luminance pyramid. */
export function sampleSnekprtyBump(input: MaterialSampleInput): [number, number] {
  if (!Object.hasOwn(surfaceAtlas, input.material)) return proceduralBump(input)
  const mat = input.material as SurfaceMaterialKey
  const tune = MAT_TUNING[mat]
  const strength = input.reliefStrength ?? 1
  if (strength <= 0 || tune.bumpStrength <= 0) return [0, 0]

  const scale = Math.max(0.1, input.textureScale ?? DEFAULT_TEXTURE_SCALE)
  const pixelMm = Math.max(0.5, (input.pixelM * 1000) / scale)
  const fade = band(pixelMm, tune.bumpCutoffMm)
  if (fade <= 0.001) return [0, 0]

  const pyr = (surfacePyramids[mat] ??= decodeSurface(mat))
  const repeatMm = NOMINAL_MM[mat] * CROP_SCALE
  const u = (input.u * 1000) / scale / repeatMm
  const v = (input.v * 1000) / scale / repeatMm
  const lod = Math.max(
    0,
    Math.min(pyr.lum.length - 1.0001, Math.log2((pixelMm * SIZE) / repeatMm) + 0.25),
  )
  const l = Math.floor(lod)
  const t = lod - l

  const step0 = 1 / (SIZE >> l)
  let du = (bilinearScalar(pyr.lum, l, u + step0, v) - bilinearScalar(pyr.lum, l, u - step0, v)) * 0.5
  let dv = (bilinearScalar(pyr.lum, l, u, v + step0) - bilinearScalar(pyr.lum, l, u, v - step0)) * 0.5
  if (t > 0) {
    const step1 = 1 / (SIZE >> (l + 1))
    const du1 = (bilinearScalar(pyr.lum, l + 1, u + step1, v) - bilinearScalar(pyr.lum, l + 1, u - step1, v)) * 0.5
    const dv1 = (bilinearScalar(pyr.lum, l + 1, u, v + step1) - bilinearScalar(pyr.lum, l + 1, u, v - step1)) * 0.5
    du += (du1 - du) * t
    dv += (dv1 - dv) * t
  }

  const gain = tune.bumpStrength * strength * fade
  return [
    Math.max(-0.85, Math.min(0.85, du * gain)),
    Math.max(-0.85, Math.min(0.85, dv * gain)),
  ]
}

/** Sample band-limited surface roughness `[0.04..0.98]` from luminance pyramid & organic fBm wet puddles. */
export function sampleSnekprtyRoughness(input: MaterialSampleInput): number {
  if (!Object.hasOwn(surfaceAtlas, input.material)) return proceduralRoughness(input)
  const mat = input.material as SurfaceMaterialKey
  if (mat === 'glass') return 0.08

  const pyr = (surfacePyramids[mat] ??= decodeSurface(mat))
  const tune = MAT_TUNING[mat]
  const scale = Math.max(0.1, input.textureScale ?? DEFAULT_TEXTURE_SCALE)
  const repeatMm = NOMINAL_MM[mat] * CROP_SCALE
  const xMm = (input.u * 1000) / scale
  const yMm = (input.v * 1000) / scale
  const pixelMm = Math.max(0.5, (input.pixelM * 1000) / scale)
  const u = xMm / repeatMm
  const v = yMm / repeatMm

  const lod = Math.max(
    0,
    Math.min(pyr.lum.length - 1.0001, Math.log2((pixelMm * SIZE) / repeatMm) + tune.lodBias),
  )
  const l = Math.floor(lod)
  const t = lod - l
  let lum = bilinearScalar(pyr.lum, l, u, v)
  if (t > 0) {
    lum += (bilinearScalar(pyr.lum, l + 1, u, v) - lum) * t
  }
  const lumDelta = (lum - pyr.meanLum) * band(pixelMm, repeatMm * 0.75)
  const cloud = noise(xMm / 2100 + 17, yMm / 2400) * band(pixelMm, 2600)

  const base = SNEKPRTY_BASE_ROUGHNESS[mat]
  let rough = base + (mat === 'brick' ? Math.abs(lumDelta) * 0.18 : -lumDelta * 0.22) + cloud * 0.035
  if (input.condition === 'worn') {
    rough -= 0.04 * clamp(0.45 + 0.4 * cloud)
  } else if (input.condition === 'pristine') {
    rough -= 0.03
  }
  rough = Math.max(0.04, Math.min(0.98, rough))

  if (input.condition === 'wet') {
    const dampFactor =
      mat === 'steel' || mat === 'shutter' ? 0.62
      : mat === 'tile' ? 0.72
      : mat === 'wood' || mat === 'timber' ? 0.46
      : 0.41
    const damp = Math.max(0.18, Math.min(0.44, rough * dampFactor))
    if (input.ny > 0.7) {
      const pMask = wetPuddleMask(input.u, input.v, input.pixelM)
      const up = smooth(clamp((input.ny - 0.7) / 0.15))
      return damp + (0.08 - damp) * pMask * up
    }
    return Math.max(0.18, Math.min(0.82, rough * 0.70))
  }
  return rough
}

export const snekprtyMaterials: MaterialProvider = {
  sampleSurface: sampleSnekprtySurface,
  sampleBump: sampleSnekprtyBump,
  sampleRoughness: sampleSnekprtyRoughness,
  sampleSign: sampleSignRgb,
}
