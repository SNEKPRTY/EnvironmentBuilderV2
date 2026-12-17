import { fabricAtlas } from './fabric-atlas.ts'

export const materials = ['denim', 'cotton', 'leather', 'satin', 'wool', 'mesh', 'rib', 'canvas'] as const
export type MaterialId = typeof materials[number]
export const hardwareIds = ['silver', 'gold', 'brass', 'black'] as const
export const patternIds = ['solid', 'stripe', 'check'] as const
export const patchIds = ['none', 'star', 'bar'] as const
export const conditionIds = ['pristine', 'faded', 'distressed', 'worn'] as const
export const maskIds = ['dirt', 'wet', 'sweat', 'dust', 'soot', 'snow', 'blood'] as const
export type MaskId = typeof maskIds[number]
export type SurfaceMasks = Partial<Record<MaskId, number>>
export type FinishRole = 'hardware' | 'u' | 'v' | 'patch'

export type Finish = {
  masks?: SurfaceMasks
  material: MaterialId
  color: string
  trim: string
  thread: string
  hardware: typeof hardwareIds[number]
  pattern: typeof patternIds[number]
  patch: typeof patchIds[number]
  condition: typeof conditionIds[number]
  textureScale: number
  _role?: FinishRole
}

// Each 90 mm quadrant has a 2% inset per edge and an eight-texel overlap.
// Y increases up the panel. Texel centers stay aligned at every mip level.
const repeatMm = 90 * 0.96 * 128 / 136
type Pyramid = Float32Array[]
const pyramids: Partial<Record<MaterialId, Pyramid>> = {}

function decode(material: MaterialId): Pyramid {
  const bytes = atob(fabricAtlas[material])
  const levels = [Float32Array.from(bytes, c => (c.charCodeAt(0) - 128) / 40)]
  for (let n = 128; n > 4; n >>= 1) {
    const a = levels[levels.length - 1]!
    const b = new Float32Array((n * n) / 4)
    for (let y = 0, k = 0; y < n; y += 2) {
      for (let x = 0; x < n; x += 2) {
        const i = y * n + x
        b[k++] = (a[i]! + a[i + 1]! + a[i + n]! + a[i + n + 1]!) * 0.25
      }
    }
    levels.push(b)
  }
  return levels
}

function bilinear(levels: Pyramid, l: number, u: number, v: number): number {
  const a = levels[l]!
  const n = 128 >> l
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

let activeMaterial: MaterialId | undefined
let activeLevels: Pyramid | undefined

// The rasterizer supplies the longer projected pixel axis, including at
// grazing angles. Fade the last broad mottling before a tile spans 4 px.
export function fabricSample(material: MaterialId, xMm: number, yMm: number, pixelMm: number): number {
  if (pixelMm >= repeatMm / 4) return 0
  if (material !== activeMaterial) {
    activeLevels = pyramids[material] ??= decode(material)
    activeMaterial = material
  }
  const levels = activeLevels!
  const lod = Math.max(0, Math.log2((pixelMm * 128) / repeatMm))
  const l = Math.floor(lod)
  const t = lod - l
  const u = xMm / repeatMm
  const v = yMm / repeatMm
  const a = bilinear(levels, l, u, v)
  if (t === 0) return a * band(pixelMm, repeatMm / 2)
  return (a + (bilinear(levels, l + 1, u, v) - a) * t) * band(pixelMm, repeatMm / 2)
}

const contrast: Record<MaterialId, number> = {
  leather: 0.165,
  canvas: 0.16,
  denim: 0.17,
  rib: 0.105,
  cotton: 0.105,
  wool: 0.125,
  satin: 0.045,
  mesh: 0.14,
}

// Keep render-only distinctions out of saved outfits, while supporting bundled _role metadata.
const roles = new WeakMap<Finish, FinishRole>()

function surface(f: Finish, role: FinishRole): Finish {
  const copy = { ...f }
  roles.set(copy, role)
  return copy
}

export const isHardware = (f: Finish): boolean => (f._role ?? roles.get(f)) === 'hardware'
export const hardwareFinish = (f: Finish): Finish => surface(f, 'hardware')
export const stitchFinish = (f: Finish, axis: 'u' | 'v' = 'u'): Finish => surface(f, axis)
export const patchFinish = (f: Finish): Finish => surface(f, 'patch')

/** Attach any WeakMap render role directly onto _role for serialization. */
export function withFinishRole(f: Finish): Finish {
  const r = f._role ?? roles.get(f)
  return r ? { ...f, _role: r } : { ...f }
}

/** Restore a deserialized Finish and register its _role in the runtime WeakMap. */
export function restoreFinish(f: Finish): Finish {
  const r = f._role ?? roles.get(f)
  const copy: Finish = { ...f }
  if (r) {
    copy._role = r
    roles.set(copy, r)
  }
  return copy
}

const metals: Record<Finish['hardware'], number> = {
  silver: 0xa8adb3,
  gold: 0xc79644,
  brass: 0x997042,
  black: 0x38383c,
}

const clamp = (x: number) => Math.max(0, Math.min(1, x))
const smooth = (x: number) => x * x * (3 - 2 * x)
const byte = (x: number) => Math.max(0, Math.min(255, Math.round(x)))
const parse = (s: string) => parseInt(s.slice(1), 16)

// Panel runs share the same finish. Also check the strings for in-place edits.
let last: Finish | undefined
let base = ''
let trim = ''
let thread = ''
let dye = 0
let edge = 0
let yarn = 0
let role: FinishRole | undefined

function prepare(f: Finish): void {
  const nextRole = f._role ?? roles.get(f)
  if (last !== f || role !== nextRole) {
    last = f
    role = nextRole
  }
  if (base !== f.color) {
    base = f.color
    dye = parse(base)
  }
  if (trim !== f.trim) {
    trim = f.trim
    edge = parse(trim)
  }
  if (thread !== f.thread) {
    thread = f.thread
    yarn = parse(thread)
  }
}

function tint(a: number, b: number, t: number, gain: number, lift: number): number {
  const s = (1 - t) * gain
  const k = t * gain
  return (
    (byte((a >> 16) * s + (b >> 16) * k + lift) << 16) |
    (byte(((a >> 8) & 255) * s + ((b >> 8) & 255) * k + lift) << 8) |
    byte((a & 255) * s + (b & 255) * k + lift)
  )
}

function hash(i: number, j: number): number {
  let n = Math.imul(i, 1597334677) ^ Math.imul(j, 3812015801)
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
  return (n ^ (n >>> 15)) / 2147483648
}

function noise(x: number, y: number): number {
  const i = Math.floor(x)
  const j = Math.floor(y)
  const u = smooth(x - i)
  const v = smooth(y - j)
  return (
    (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) +
    (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v
  )
}

// Suppress a band before its period drops below two samples.
const band = (pixel: number, period: number) => smooth(clamp(1.6 - (3.2 * pixel) / period))

function wave(x: number): number {
  return 2 * smooth(Math.abs(x - Math.floor(x) - 0.5) * 2) - 1
}

// Box average of a periodic rectangular stripe, including fractional endpoints.
function area(x: number, width: number): number {
  const whole = Math.floor(x)
  return whole * width + Math.min(width, x - whole)
}

function stripe(x: number, p: number, width: number): number {
  return (area(x + p * 0.5, width) - area(x - p * 0.5, width)) / p
}

function badge(f: Finish, u: number, v: number, pixel: number): number {
  const x = Math.abs(u - 0.5)
  const y = v - 0.5
  const aa = Math.max(0.002, pixel / 0.05)
  if (f.patch === 'bar') return clamp(0.5 + Math.min(0.36 - x, 0.092 - Math.abs(y)) / aa)
  if (f.patch === 'none') return 0
  // Fold five equal sectors onto the edge from an outer tip to an inner valley.
  const sector = (2 * Math.PI) / 5
  const angle = Math.atan2(x, y)
  const a = Math.abs(angle - sector * Math.round(angle / sector))
  const r = Math.hypot(x, y)
  return clamp(0.5 + (0.43 * 0.309 - r * Math.cos(a - 1.257)) / aa)
}

// Posed normals sample a fixed studio softbox and a cooler side reflector.
// Only add the material response here. The rasterizer owns diffuse lighting.
export function shade(
  f: Finish,
  u: number,
  v: number,
  nx: number,
  ny: number,
  nz: number,
  footprint: number,
): number {
  prepare(f)
  const z = Math.abs(nz)
  const h = clamp(-0.272 * nx + 0.385 * ny + 0.882 * z)
  const h2 = h * h
  const h4 = h2 * h2
  const h8 = h4 * h4
  const h16 = h8 * h8
  const h32 = h16 * h16
  const side = clamp(0.89 * nx + 0.18 * ny + 0.417 * z)
  const side4 = side * side * side * side
  const side8 = side4 * side4
  if (role === 'hardware') {
    const metal = metals[f.hardware]
    return tint(metal, 0, 0, 0.64 + 0.32 * h4 + 0.23 * side8, 53 * h32 * h32 + 26 * side8 * side8)
  }

  const scale = 1000 / f.textureScale
  const x = u * scale
  const y = v * scale
  const p = Math.max(0.001, footprint * scale)
  if (role === 'u' || role === 'v') {
    const run = role === 'u' ? x : y
    const coverage = 0.76 + band(p, 4.8) * (stripe(run / 4.8, p / 4.8, 0.76) - 0.76)
    return tint(edge, yarn, coverage, 0.97 + 0.05 * band(p, 2.4) * wave(run / 2.4), 6 * h8)
  }
  if (role === 'patch') {
    const embroidery = band(p, 1.6) * wave(((u + v * 0.22) * 31) / f.textureScale)
    return tint(edge, yarn, badge(f, u, v, footprint), 1 + 0.09 * embroidery, 9 * h8)
  }

  let pattern = 0
  if (f.pattern !== 'solid') {
    const a = stripe(y / 38, p / 38, 0.26)
    if (f.pattern === 'stripe') {
      pattern = 0.84 * a
    } else {
      const b = stripe(x / 38, p / 38, 0.26)
      pattern = 0.43 * (a + b) + 0.14 * a * b
    }
  }

  // Separate dye variation from yarn relief so distant garments retain
  // direction and body even when the individual fibers are subpixel.
  const cloud = noise(x / 31 + 17, y / 37) * band(p, 62)
  const relief = fabricSample(f.material, x, y, p)
  const amount = contrast[f.material] * relief
  // A small neutral component keeps fiber relief visible on dark dyes.
  let gain = 1 + 0.042 * cloud + amount
  let lift = 24 * amount
  switch (f.material) {
    case 'leather':
      lift += (12 * h8 + 34 * h32 + 18 * h32 * h32 + 16 * side8) * Math.max(0.25, 1 + 0.26 * relief)
      break
    case 'denim':
      lift += 4 + 4 * h8
      break
    case 'canvas':
      lift += 5 * h4
      break
    case 'rib':
      lift += 4 * h8
      break
    case 'mesh':
      lift += 7 * h8 + 5 * side8
      break
    case 'wool':
      lift += 3 * h4 + 7 * (1 - z) * (1 - z)
      break
    case 'satin': {
      const ribbon = clamp(1 - 2.7 * (ny - 0.31) * (ny - 0.31))
      lift += (46 * ribbon * ribbon * h4 + 22 * side8) * (1 + 0.08 * relief)
      break
    }
    case 'cotton':
      lift += 3 * h4
      break
  }
  if (f.condition !== 'pristine') {
    const grain = p < 8 ? noise((0.8 * x - 0.6 * y) / 6, (0.6 * x + 0.8 * y) / 8) * band(p, 14) : 0
    const wash = clamp(0.55 + 0.5 * cloud + 0.24 * grain)
    if (f.condition === 'faded') {
      gain *= 0.84
      lift += 25 + 16 * wash
    } else if (f.condition === 'worn') {
      const rub = wash * wash
      gain *= 1 - 0.12 * rub
      lift += rub * (26 + 12 * h8)
    } else {
      const scuff = noise(x / 23 + 8, y / 3) * band(p, 7)
      const fray = smooth(clamp((wash + 0.36 * scuff + 0.06 * relief - 0.74) * 2.9))
      gain *= 0.94 - 0.21 * fray
      lift += 10 + 57 * fray
    }
  }
  return tint(dye, edge, pattern, gain, lift)
}
