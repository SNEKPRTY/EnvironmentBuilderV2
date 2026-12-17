import { studioInk } from './palette.ts'

export type StudioBloomMode = 'duel' | 'optical' | 'off'
export type StudioGradeWeather = 'Day' | 'Dusk' | 'Night' | 'Rain' | 'Fog'

export interface StudioActorRim {
  outline: number
  ink: number
  hair: number
}

export interface FinishStudioFrameOptions {
  outline?: boolean
  actorRims?: ReadonlyMap<number, StudioActorRim>
  envOutlineColor?: number
  weather?: StudioGradeWeather
  bloomMode?: StudioBloomMode
  sharpness?: number
  grade?: boolean
}

const SILHOUETTE_INK = 0x171627
const SIL_R = (SILHOUETTE_INK >> 16) & 255
const SIL_G = (SILHOUETTE_INK >> 8) & 255
const SIL_B = SILHOUETTE_INK & 255

const BAYER4 = [
  -7, 1, -5, 3,
  5, -3, 7, -1,
  -4, 4, -6, 2,
  8, 0, 6, -2,
]

const BLOOM_GAIN: Record<StudioGradeWeather, number> = {
  Day: 0.12,
  Rain: 0.32,
  Fog: 0.38,
  Dusk: 0.48,
  Night: 0.64,
}

interface GradeProfile {
  contrast: number
  highlights: number
  saturation: number
  vibrance: number
  darkLift: number
}

const GRADE_PROFILES: Record<StudioGradeWeather, GradeProfile> = {
  Day: { contrast: 1.02, highlights: 1.02, saturation: 1.03, vibrance: 0.06, darkLift: 0.0 },
  Dusk: { contrast: 1.06, highlights: 1.05, saturation: 1.06, vibrance: 0.1, darkLift: 0.008 },
  Night: { contrast: 1.05, highlights: 1.04, saturation: 1.05, vibrance: 0.08, darkLift: 0.02 },
  Rain: { contrast: 1.06, highlights: 1.03, saturation: 1.02, vibrance: 0.06, darkLift: 0.008 },
  Fog: { contrast: 0.98, highlights: 1.02, saturation: 0.96, vibrance: 0.04, darkLift: 0.012 },
}

function makeGaussianKernel(radius: number, sigma: number): Float32Array {
  const len = radius * 2 + 1
  const weights = new Float32Array(len)
  const denom = 2 * sigma * sigma
  let sum = 0
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp(-(k * k) / denom)
    weights[k + radius] = w
    sum += w
  }
  for (let i = 0; i < len; i++) {
    weights[i] = weights[i]! / sum
  }
  return weights
}

const KERNEL_R2 = makeGaussianKernel(2, 1.05)
const KERNEL_R4 = makeGaussianKernel(4, 2.0)

// Preallocated scratch buffers grown only on resolution increase so finishing stays allocation-free per frame.
let scratchCapacity = 0
let preScratch = new Uint8ClampedArray(0)
let sharpScratch = new Float32Array(0)
let brightR = new Float32Array(0)
let brightG = new Float32Array(0)
let brightB = new Float32Array(0)
let blurR = new Float32Array(0)
let blurG = new Float32Array(0)
let blurB = new Float32Array(0)

function ensureScratch(pixelCount: number): void {
  if (pixelCount <= scratchCapacity) return
  scratchCapacity = pixelCount
  preScratch = new Uint8ClampedArray(pixelCount * 4)
  sharpScratch = new Float32Array(pixelCount * 3)
  brightR = new Float32Array(pixelCount)
  brightG = new Float32Array(pixelCount)
  brightB = new Float32Array(pixelCount)
  blurR = new Float32Array(pixelCount)
  blurG = new Float32Array(pixelCount)
  blurB = new Float32Array(pixelCount)
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : v | 0
}

function clampRoundByte(v: number): number {
  const r = Math.round(v)
  return r <= 0 ? 0 : r >= 255 ? 255 : r
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function blendToward(
  data: Uint8ClampedArray,
  p: number,
  tr: number,
  tg: number,
  tb: number,
  alpha: number,
): void {
  const inv = 1 - alpha
  data[p] = Math.round(data[p]! * inv + tr * alpha)
  data[p + 1] = Math.round(data[p + 1]! * inv + tg * alpha)
  data[p + 2] = Math.round(data[p + 2]! * inv + tb * alpha)
}

function isNonCastFiniteNeighbor(
  owner: Int32Array,
  depth: Float32Array,
  idx: number,
  centerZ: number,
  maxDz: number,
): boolean {
  const nO = owner[idx]!
  if (nO >= 1000 && nO < 2000) return false
  const nz = depth[idx]!
  return Number.isFinite(nz) && Math.abs(nz - centerZ) <= maxDz
}

/**
 * Apply 5-tap unsharp mask strictly to interior non-Cast environment pixels
 * whose 4 cardinal neighbors share the non-Cast class and continuous depth.
 */
function applyUnsharpMask(
  data: Uint8ClampedArray,
  owner: Int32Array,
  depth: Float32Array,
  width: number,
  height: number,
  sharpness: number,
): void {
  const size = width * height
  preScratch.set(data.subarray(0, size * 4))
  for (let y = 1; y < height - 1; y++) {
    const rowOff = y * width
    for (let x = 1; x < width - 1; x++) {
      const i = rowOff + x
      const o = owner[i]!
      if (o >= 1000 && o < 2000) continue
      const z = depth[i]!
      if (!Number.isFinite(z)) continue
      const maxDz = Math.max(0.25, z * 0.12)
      if (
        !isNonCastFiniteNeighbor(owner, depth, i - 1, z, maxDz) ||
        !isNonCastFiniteNeighbor(owner, depth, i + 1, z, maxDz) ||
        !isNonCastFiniteNeighbor(owner, depth, i - width, z, maxDz) ||
        !isNonCastFiniteNeighbor(owner, depth, i + width, z, maxDz)
      ) {
        continue
      }
      const p = i * 4
      const pL = p - 4
      const pR = p + 4
      const pU = p - width * 4
      const pD = p + width * 4
      const cR = preScratch[p]!
      const cG = preScratch[p + 1]!
      const cB = preScratch[p + 2]!
      const blurAvgR = (preScratch[pL]! + preScratch[pR]! + preScratch[pU]! + preScratch[pD]!) * 0.25
      const blurAvgG = (preScratch[pL + 1]! + preScratch[pR + 1]! + preScratch[pU + 1]! + preScratch[pD + 1]!) * 0.25
      const blurAvgB = (preScratch[pL + 2]! + preScratch[pR + 2]! + preScratch[pU + 2]! + preScratch[pD + 2]!) * 0.25
      data[p] = clampRoundByte(cR + sharpness * (cR - blurAvgR))
      data[p + 1] = clampRoundByte(cG + sharpness * (cG - blurAvgG))
      data[p + 2] = clampRoundByte(cB + sharpness * (cB - blurAvgB))
    }
  }
}

/**
 * Apply subtle film-stock grade (contrast, highlights, saturation, vibrance, shadow lift)
 * strictly to finite-depth environment pixels while skipping Cast actors (`1000..1999`).
 */
function applyWeatherGrade(
  data: Uint8ClampedArray,
  owner: Int32Array,
  depth: Float32Array,
  pixelCount: number,
  weather: StudioGradeWeather,
): void {
  const profile = GRADE_PROFILES[weather]
  for (let i = 0; i < pixelCount; i++) {
    if (!Number.isFinite(depth[i]!)) continue
    const o = owner[i]!
    if (o >= 1000 && o < 2000) continue
    const p = i * 4
    const inR = data[p]!
    const inG = data[p + 1]!
    const inB = data[p + 2]!

    let r = clamp01((inR / 255 - 0.5) * profile.contrast + 0.5 + profile.darkLift)
    let g = clamp01((inG / 255 - 0.5) * profile.contrast + 0.5 + profile.darkLift)
    let b = clamp01((inB / 255 - 0.5) * profile.contrast + 0.5 + profile.darkLift)

    let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    const hiMul = 1 + (profile.highlights - 1) * smoothstep(0.5, 1.0, luma)
    r = clamp01(r * hiMul)
    g = clamp01(g * hiMul)
    b = clamp01(b * hiMul)

    luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    const sat = Math.max(r, g, b) - Math.min(r, g, b)
    const chromaMul = profile.saturation * (1 + profile.vibrance * (1 - sat))
    r = clamp01(luma + (r - luma) * chromaMul)
    g = clamp01(luma + (g - luma) * chromaMul)
    b = clamp01(luma + (b - luma) * chromaMul)

    data[p] = clampRoundByte(r * 255)
    data[p + 1] = clampRoundByte(g * 255)
    data[p + 2] = clampRoundByte(b * 255)
  }
}

function applyOutlines(
  data: Uint8ClampedArray,
  owner: Int32Array,
  depth: Float32Array,
  width: number,
  height: number,
  options: FinishStudioFrameOptions,
): void {
  const envInk = options.envOutlineColor ?? 0x222323
  const ir = (envInk >> 16) & 255
  const ig = (envInk >> 8) & 255
  const ib = envInk & 255
  for (let y = 0; y < height; y++) {
    const rowOff = y * width
    for (let x = 0; x < width; x++) {
      const i = rowOff + x
      const o = owner[i]!
      const z = depth[i]!
      const p = i * 4
      if (o >= 1000 && o < 2000) {
        const far = z + Math.max(0.08, z * 0.04)
        const edge =
          (x > 0 && owner[i - 1] !== o && depth[i - 1]! > far) ||
          (x < width - 1 && owner[i + 1] !== o && depth[i + 1]! > far) ||
          (y > 0 && owner[i - width] !== o && depth[i - width]! > far) ||
          (y < height - 1 && owner[i + width] !== o && depth[i + width]! > far)
        if (edge) {
          const rim = options.actorRims?.get(o)
          const rightOwner = x < width - 1 ? owner[i + 1]! : 0
          const ink =
            x < width - 1 &&
            rightOwner !== o &&
            depth[i + 1]! > z + 0.08 &&
            rim &&
            (rightOwner < 1000 || rightOwner >= 2000)
              ? rim.ink
              : (rim?.outline ?? SILHOUETTE_INK)
          data[p] = (ink >> 16) & 255
          data[p + 1] = (ink >> 8) & 255
          data[p + 2] = ink & 255
        }
      } else if (o >= 2000) {
        if (!Number.isFinite(z)) continue
        const silFar = z + Math.max(0.16, z * 0.075)
        const silEdge =
          (x > 0 && owner[i - 1] !== o && depth[i - 1]! > silFar) ||
          (x < width - 1 && owner[i + 1] !== o && depth[i + 1]! > silFar) ||
          (y > 0 && owner[i - width] !== o && depth[i - width]! > silFar) ||
          (y < height - 1 && owner[i + width] !== o && depth[i + width]! > silFar)
        if (silEdge) {
          blendToward(data, p, SIL_R, SIL_G, SIL_B, 0.62)
        } else {
          const seamMinZ = z - 0.015
          const seamEdge =
            (x < width - 1 && owner[i + 1]! >= 2000 && owner[i + 1] !== o && depth[i + 1]! >= seamMinZ) ||
            (y < height - 1 && owner[i + width]! >= 2000 && owner[i + width] !== o && depth[i + width]! >= seamMinZ)
          if (seamEdge) {
            blendToward(data, p, SIL_R, SIL_G, SIL_B, 0.32)
          } else if (
            y < height - 1 &&
            owner[i + width]! === -1 &&
            Math.abs(depth[i + width]! - z) < 0.06
          ) {
            // Ground/wall contact crease darkening where solid geometry meets a surface seam
            blendToward(data, p, SIL_R, SIL_G, SIL_B, 0.16)
          }
        }
      } else if (Number.isFinite(z)) {
        const far = z + Math.max(0.55, z * 0.22)
        const edge =
          (x > 0 && depth[i - 1]! > far) ||
          (x < width - 1 && depth[i + 1]! > far) ||
          (y > 0 && depth[i - width]! > far) ||
          (y < height - 1 && depth[i + width]! > far)
        if (edge) {
          blendToward(data, p, ir, ig, ib, 0.5)
        } else if (
          y > 0 &&
          owner[i - width]! >= 2000 &&
          Math.abs(depth[i - width]! - z) < 0.06
        ) {
          blendToward(data, p, SIL_R, SIL_G, SIL_B, 0.14)
        }
      }
    }
  }
}

/**
 * Extract dual-key (white peak + warm bulb) emitters on finite-depth non-Cast pixels and blur separably.
 * Returns `false` when no emitters are present so both blur passes and frame addition can be skipped.
 */
function extractAndBlurBloom(
  data: Uint8ClampedArray,
  owner: Int32Array,
  depth: Float32Array,
  width: number,
  height: number,
): boolean {
  const size = width * height
  let anyEmit = false
  for (let i = 0; i < size; i++) {
    const o = owner[i]!
    if (!Number.isFinite(depth[i]!) || (o >= 1000 && o < 2000)) {
      brightR[i] = 0
      brightG[i] = 0
      brightB[i] = 0
      continue
    }
    const p = i * 4
    const r = data[p]!
    const g = data[p + 1]!
    const b = data[p + 2]!
    const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
    const white = clamp01((luma - 0.94) / 0.06)
    const warm = clamp01(((r - b) / 255 - 0.36) / 0.64) * (Math.max(r, g) / 255)
    const emit = Math.max(white, warm)
    if (emit > 0) anyEmit = true
    brightR[i] = r * emit
    brightG[i] = g * emit
    brightB[i] = b * emit
  }

  if (!anyEmit) return false

  const radius = width >= 320 ? 4 : 2
  const kernel = width >= 320 ? KERNEL_R4 : KERNEL_R2

  // Horizontal pass: brightR/G/B -> sharpScratch (RGB interleaved)
  for (let y = 0; y < height; y++) {
    const rowOff = y * width
    for (let x = 0; x < width; x++) {
      let ar = 0
      let ag = 0
      let ab = 0
      for (let k = -radius; k <= radius; k++) {
        const sx = x + k < 0 ? 0 : x + k >= width ? width - 1 : x + k
        const si = rowOff + sx
        const w = kernel[k + radius]!
        ar += brightR[si]! * w
        ag += brightG[si]! * w
        ab += brightB[si]! * w
      }
      const dst = (rowOff + x) * 3
      sharpScratch[dst] = ar
      sharpScratch[dst + 1] = ag
      sharpScratch[dst + 2] = ab
    }
  }

  // Vertical pass: sharpScratch -> blurR/G/B
  for (let y = 0; y < height; y++) {
    const rowOff = y * width
    for (let x = 0; x < width; x++) {
      let ar = 0
      let ag = 0
      let ab = 0
      for (let k = -radius; k <= radius; k++) {
        const sy = y + k < 0 ? 0 : y + k >= height ? height - 1 : y + k
        const src = (sy * width + x) * 3
        const w = kernel[k + radius]!
        ar += sharpScratch[src]! * w
        ag += sharpScratch[src + 1]! * w
        ab += sharpScratch[src + 2]! * w
      }
      const dst = rowOff + x
      blurR[dst] = ar
      blurG[dst] = ag
      blurB[dst] = ab
    }
  }
  return true
}

function addBloomToFrame(
  data: Uint8ClampedArray,
  owner: Int32Array,
  pixelCount: number,
  gain: number,
): void {
  for (let i = 0; i < pixelCount; i++) {
    const o = owner[i]!
    if (o >= 1000 && o < 2000) continue
    const br = blurR[i]!
    const bg = blurG[i]!
    const bb = blurB[i]!
    if (br === 0 && bg === 0 && bb === 0) continue
    const p = i * 4
    data[p] = clampRoundByte(data[p]! + br * gain)
    data[p + 1] = clampRoundByte(data[p + 1]! + bg * gain)
    data[p + 2] = clampRoundByte(data[p + 2]! + bb * gain)
  }
}

function quantizeAndDither(
  data: Uint8ClampedArray,
  owner: Int32Array,
  depth: Float32Array,
  width: number,
  height: number,
  errThreshold: number,
  usePrologueDither: boolean,
): void {
  for (let y = 0; y < height; y++) {
    const rowOff = y * width
    const by = (y & 3) << 2
    for (let x = 0; x < width; x++) {
      const i = rowOff + x
      const o = owner[i]!
      const p = i * 4
      const origR = data[p]!
      const origG = data[p + 1]!
      const origB = data[p + 2]!
      const orig = (origR << 16) | (origG << 8) | origB
      const q0 = studioInk(orig)
      let q = q0
      // Apply midpoint-gated ordered dither strictly to backdrop surfaces straddling a DUEL transition
      // (never Cast 1000..1999, crisp anatomy solids >= 2000, or exact/close-to-ink concrete/plaster/sky pixels)
      if (o < 1000 && Number.isFinite(depth[i]!)) {
        const dr = origR - ((q0 >> 16) & 255)
        const dg = origG - ((q0 >> 8) & 255)
        const db = origB - (q0 & 255)
        const err = 2 * dr * dr + 3 * dg * dg + db * db
        if (err > errThreshold) {
          if (usePrologueDither) {
            const luma = (0.2126 * origR + 0.7152 * origG + 0.0722 * origB) / 255
            const shadowTaper = smoothstep(0.05, 0.16, luma)
            const lumaScale = 1 - 0.42 * luma
            const d = BAYER4[by + (x & 3)]! * 0.3 * shadowTaper * lumaScale
            if (d !== 0) {
              const r = clampRoundByte(origR + d)
              const g = clampRoundByte(origG + d)
              const b = clampRoundByte(origB + d)
              q = studioInk((r << 16) | (g << 8) | b)
            }
          } else {
            const d = BAYER4[by + (x & 3)]! * 0.28
            const r = clampByte(origR + d)
            const g = clampByte(origG + d)
            const b = clampByte(origB + d)
            q = studioInk((r << 16) | (g << 8) | b)
          }
        }
      }
      if (q !== orig) {
        data[p] = (q >> 16) & 255
        data[p + 1] = (q >> 8) & 255
        data[p + 2] = q & 255
      }
    }
  }
}

/**
 * Apply optional unsharp detail pass, film-stock weather grade, silhouette + cast rims (1000..1999),
 * anatomy seam ink (>= 2000), architecture depth ink (< 1000), dual-key separable bloom,
 * and shadow-tapered midpoint-gated DUEL palette quantization.
 */
export function finishStudioFrame(
  data: Uint8ClampedArray,
  owner: Int32Array,
  depth: Float32Array,
  width: number,
  height: number,
  options: FinishStudioFrameOptions = {},
): void {
  const pixelCount = width * height
  if (pixelCount <= 0) return

  const legacyBareCall =
    options.weather === undefined &&
    options.bloomMode === undefined &&
    options.sharpness === undefined &&
    options.grade === undefined

  const sharpness = legacyBareCall ? 0 : (options.sharpness ?? 0.24)
  const gradeEnabled = legacyBareCall ? false : (options.grade ?? true)
  const bloomMode: StudioBloomMode = legacyBareCall ? 'off' : (options.bloomMode ?? 'duel')

  if (sharpness > 0 || bloomMode !== 'off') {
    ensureScratch(pixelCount)
  }

  if (sharpness > 0) {
    applyUnsharpMask(data, owner, depth, width, height, sharpness)
  }

  if (gradeEnabled && options.weather) {
    applyWeatherGrade(data, owner, depth, pixelCount, options.weather)
  }

  if (options.outline !== false) {
    applyOutlines(data, owner, depth, width, height, options)
  }

  const bloomGain = BLOOM_GAIN[options.weather ?? 'Day']
  let hasBloom = false
  if (bloomMode !== 'off') {
    hasBloom = extractAndBlurBloom(data, owner, depth, width, height)
    if (hasBloom && bloomMode === 'duel') {
      addBloomToFrame(data, owner, pixelCount, bloomGain)
    }
  }

  const errThreshold = options.weather ? 180 : 200
  const usePrologueDither = Boolean(options.weather) || gradeEnabled || bloomMode !== 'off'
  quantizeAndDither(data, owner, depth, width, height, errThreshold, usePrologueDither)

  if (hasBloom && bloomMode === 'optical') {
    addBloomToFrame(data, owner, pixelCount, bloomGain)
  }
}

/** Legacy FigureBuilderV2 single-figure finish pass. */
export function finishStudio(
  data: Uint8ClampedArray,
  owner: Int32Array,
  depth: Float32Array,
  w: number,
  h: number,
  cast?: { outline: number; ink: number },
): void {
  for (let i = w + 1; i < w * (h - 1) - 1; i++) {
    const o = owner[i]
    if (o !== 0 && o !== 1) continue
    const p = i * 4
    const color = (data[p]! << 16) | (data[p + 1]! << 8) | data[p + 2]!
    let out = studioInk(color)
    const rim = depth[i + 1]! > depth[i]! + 0.18 && owner[i + 1] !== o
    // Cast replaces only splat's outline on the figure against open stage.
    if (rim && cast) {
      if (o === 0 && owner[i + 1] === -1 && i % w !== w - 1 && color === cast.outline) out = cast.ink
    } else if (rim && data[p + 1]! < 90 && data[p + 2]! > data[p]!) {
      out = 0x55b1f1
    }
    data[p] = (out >> 16) & 255
    data[p + 1] = (out >> 8) & 255
    data[p + 2] = out & 255
  }
}
