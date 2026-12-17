// Clean procedural surface sampler for Automata (zero private ImageGen or DUEL dependencies).
export const DEFAULT_TEXTURE_SCALE = 0.5

export interface MaterialSampleInput {
  material: string
  tint: number
  u: number
  v: number
  pixelM: number
  nx: number
  ny: number
  nz: number
  textureScale?: number
  reliefStrength?: number
  condition?: 'pristine' | 'weathered' | 'worn' | 'wet'
}

export interface MaterialProvider {
  sampleSurface(input: MaterialSampleInput): [number, number, number]
  sampleBump?(input: MaterialSampleInput): [number, number]
  sampleRoughness?(input: MaterialSampleInput): number
  sampleSign?(key: string, u: number, v: number, pixelUv: number): [number, number, number] | null
}

const clamp = (x: number) => Math.max(0, Math.min(1, x))
const smooth = (x: number) => x * x * (3 - 2 * x)
const band = (pixel: number, period: number) => smooth(clamp(1.6 - 3.2 * pixel / period))

function hash(i: number, j: number) {
  let n = Math.imul(i, 1597334677) ^ Math.imul(j, 3812015801)
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
  return (n ^ (n >>> 15)) / 2147483648
}

function noise(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j)
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) +
    (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v
}

function area(x: number, width: number) {
  const whole = Math.floor(x)
  return whole * width + Math.min(width, x - whole)
}

function stripe(x: number, p: number, width: number) {
  return (area(x + p * 0.5, width) - area(x - p * 0.5, width)) / Math.max(1e-6, p)
}

export const defaultMaterialTints: Record<string, number> = {
  brick: 0x9c4d3f,
  concrete: 0xb0aba0,
  asphalt: 0x464a54,
  stucco: 0xa09a8e,
  tile: 0xcad0ce,
  wood: 0x88623e,
  timber: 0x8c684a,
  plaster: 0xdcd0be,
  steel: 0x454b54,
  shutter: 0x7d838a,
  canvas: 0xc84a38,
  glass: 0x5d8eb8,
  fabric: 0x3a6f75,
}

const PROCEDURAL_BUMP_GAIN: Record<string, [number, number]> = {
  brick: [2.2, 0.28],
  concrete: [1.4, 0.45],
  asphalt: [1.1, 0.18],
  stucco: [0.35, 0.25],
  tile: [2.0, 0.36],
  wood: [1.6, 0.24],
  timber: [1.6, 0.24],
  plaster: [0.15, 0.3],
  steel: [1.5, 0.35],
  shutter: [2.4, 0.08],
  canvas: [0.9, 0.14],
  glass: [0.1, 0.3],
  fabric: [0.4, 0.15],
}

const BASE_ROUGHNESS: Record<string, number> = {
  brick: 0.88,
  concrete: 0.85,
  stucco: 0.90,
  asphalt: 0.78,
  tile: 0.42,
  plaster: 0.72,
  wood: 0.68,
  timber: 0.68,
  steel: 0.38,
  shutter: 0.38,
  canvas: 0.86,
  fabric: 0.86,
  glass: 0.08,
}

function proceduralField(material: string, x: number, y: number, p: number): { relief: number; mortar: number; cloud: number } {
  const cloud = noise(x * 1.3 + 7, y * 1.1 - 3) * band(p, 1.4)
  switch (material) {
    case 'brick': {
      const course = y / 0.14
      const row = Math.floor(course)
      const mortarY = stripe(course, p / 0.14, 0.16)
      const head = (x + (row & 1) * 0.22) / 0.44
      const mortarX = stripe(head, p / 0.44, 0.08)
      const mortar = clamp(mortarY + mortarX * (1 - mortarY))
      const tone = hash(Math.floor(head), row) * 0.22
      return { relief: (0.14 * (1 - mortar) - 0.34 * mortar + tone) * band(p, 0.22), mortar, cloud }
    }
    case 'concrete': {
      const sx = stripe(x / 1.4, p / 1.4, 0.03)
      const sy = stripe(y / 1.4, p / 1.4, 0.03)
      const joint = clamp(sx + sy)
      const grit = noise(x * 7.5, y * 7.5) * band(p, 0.25)
      return { relief: -0.25 * joint * band(p, 1.4) + 0.1 * grit + 0.06 * cloud, mortar: 0, cloud }
    }
    case 'asphalt': {
      const grit = noise(x * 11, y * 11) * band(p, 0.18)
      const patch = noise(x * 1.8, y * 1.8) * band(p, 1.2)
      return { relief: 0.16 * grit + 0.1 * patch, mortar: 0, cloud }
    }
    case 'tile': {
      const gx = stripe(x / 0.36, p / 0.36, 0.07)
      const gy = stripe(y / 0.36, p / 0.36, 0.07)
      const grout = clamp(gx + gy)
      const checker = ((Math.floor(x / 0.36) + Math.floor(y / 0.36)) & 1) ? 0.05 : -0.05
      return { relief: (-0.28 * grout + checker) * band(p, 0.36) + 0.03 * cloud, mortar: grout * 0.65, cloud }
    }
    case 'wood':
    case 'timber': {
      const plank = stripe(y / 0.18, p / 0.18, 0.08)
      const grain = noise(x * 2.5, y * 18) * band(p, 0.14)
      const varPlank = hash(Math.floor(x / 1.2), Math.floor(y / 0.18)) * 0.14
      return { relief: (-0.26 * plank + 0.14 * grain + varPlank) * band(p, 0.24), mortar: 0, cloud }
    }
    case 'shutter': {
      const slat = Math.sin((y / 0.08) * Math.PI * 2) * band(p, 0.08)
      return { relief: 0.22 * slat + 0.05 * cloud, mortar: 0, cloud }
    }
    case 'steel': {
      const seam = stripe(y / 1.1, p / 1.1, 0.04)
      return { relief: -0.18 * seam * band(p, 1.1) + 0.06 * cloud, mortar: 0, cloud }
    }
    case 'canvas': {
      const weave = (Math.sin(x * 40) + Math.sin(y * 40)) * 0.08 * band(p, 0.15)
      return { relief: weave + 0.06 * cloud, mortar: 0, cloud }
    }
    case 'plaster':
      return { relief: 0.03 * cloud, mortar: 0, cloud }
    case 'stucco':
      return { relief: 0.055 * cloud, mortar: 0, cloud }
    case 'fabric': {
      const weave = (Math.sin(x * 55) + Math.sin(y * 55)) * 0.035 * band(p, 0.12)
      return { relief: weave + 0.025 * cloud, mortar: 0, cloud }
    }
    default:
      return { relief: 0.07 * cloud, mortar: 0, cloud }
  }
}

export function proceduralSample(input: MaterialSampleInput): [number, number, number] {
  const scale = Math.max(0.1, input.textureScale ?? DEFAULT_TEXTURE_SCALE)
  const strength = input.reliefStrength ?? 1
  const x = input.u / scale
  const y = input.v / scale
  const p = Math.max(0.001, input.pixelM / scale)
  const tint = input.tint || defaultMaterialTints[input.material] || 0xb0aba0
  let r = (tint >> 16) & 255
  let g = (tint >> 8) & 255
  let b = tint & 255

  const { relief, mortar, cloud } = proceduralField(input.material, x, y, p)
  if (mortar > 0) {
    const k = (input.material === 'brick' ? 0.35 : 0.28) * mortar
    r = r * (1 - k) + 158 * k
    g = g * (1 - k) + 148 * k
    b = b * (1 - k) + 136 * k
  }

  let gain = 1 + relief * strength
  let lift = (input.material === 'plaster' ? 6 : 18) * relief * strength
  if (input.condition === 'worn' || input.condition === 'weathered') {
    const wear = clamp(0.45 + 0.4 * cloud)
    gain *= 1 - 0.09 * wear
    lift += (input.condition === 'worn' ? 16 : 9) * wear
  } else if (input.condition === 'wet') {
    gain *= 0.84
    lift += 8 * Math.max(0, input.ny)
  }
  return [
    Math.max(0, Math.min(255, r * gain + lift)),
    Math.max(0, Math.min(255, g * gain + lift)),
    Math.max(0, Math.min(255, b * gain + lift)),
  ]
}

/** Procedural tangent height slope [du, dv] matching the public procedural surface patterns. */
export function proceduralBump(input: MaterialSampleInput): [number, number] {
  const strength = input.reliefStrength ?? 1
  if (strength <= 0) return [0, 0]
  const [bumpGain, cutoff] = PROCEDURAL_BUMP_GAIN[input.material] ?? [0.4, 0.25]
  const scale = Math.max(0.1, input.textureScale ?? DEFAULT_TEXTURE_SCALE)
  const p = Math.max(0.001, input.pixelM / scale)
  const fade = band(p, cutoff)
  if (fade <= 0.001) return [0, 0]

  const x = input.u / scale
  const y = input.v / scale
  const step = Math.max(0.008, p * 0.65)
  const hx0 = proceduralField(input.material, x - step, y, p).relief
  const hx1 = proceduralField(input.material, x + step, y, p).relief
  const hy0 = proceduralField(input.material, x, y - step, p).relief
  const hy1 = proceduralField(input.material, x, y + step, p).relief
  const k = 0.5 * bumpGain * strength * fade
  return [
    Math.max(-0.85, Math.min(0.85, (hx1 - hx0) * k)),
    Math.max(-0.85, Math.min(0.85, (hy1 - hy0) * k)),
  ]
}

/** Organic 3-octave rotated fBm puddle mask `[0..1]` in UV/world meters with distance band-limiting. */
export function wetPuddleMask(u: number, v: number, pixelM = 0.01): number {
  const o1 = noise(u * 0.42 + 3.1, v * 0.42 - 1.7)
  const u2 = u * 0.8 - v * 0.6
  const v2 = u * 0.6 + v * 0.8
  const o2 = noise(u2 * 0.95 + 11.3, v2 * 0.95 + 5.9) * band(pixelM, 1.1)
  const u3 = u * 0.6 + v * 0.8
  const v3 = -u * 0.8 + v * 0.6
  const o3 = noise(u3 * 2.1 - 7.4, v3 * 2.1 + 13.2) * band(pixelM, 0.5)
  const fbm = o1 * 0.58 + o2 * 0.28 + o3 * 0.14
  return smooth(clamp((fbm - 0.04) / 0.19))
}

/** Procedural surface roughness `[0.04..0.98]` with organic fBm wet puddle masking. */
export function proceduralRoughness(input: MaterialSampleInput): number {
  if (input.material === 'glass') return 0.08
  const scale = Math.max(0.1, input.textureScale ?? DEFAULT_TEXTURE_SCALE)
  const x = input.u / scale
  const y = input.v / scale
  const p = Math.max(0.001, input.pixelM / scale)
  const base = BASE_ROUGHNESS[input.material] ?? 0.76
  const { relief, mortar, cloud } = proceduralField(input.material, x, y, p)
  let rough = base + mortar * 0.08 - relief * 0.07 + cloud * 0.03
  if (input.condition === 'worn') {
    rough -= 0.04 * clamp(0.45 + 0.4 * cloud)
  } else if (input.condition === 'pristine') {
    rough -= 0.03
  }
  rough = Math.max(0.04, Math.min(0.98, rough))

  if (input.condition === 'wet') {
    const dampFactor =
      input.material === 'steel' || input.material === 'shutter' ? 0.62
      : input.material === 'tile' ? 0.76
      : 0.46
    const damp = Math.max(0.18, Math.min(0.48, rough * dampFactor))
    if (input.ny > 0.7) {
      const pMask = wetPuddleMask(input.u, input.v, input.pixelM)
      const up = smooth(clamp((input.ny - 0.7) / 0.15))
      return damp + (0.08 - damp) * pMask * up
    }
    return Math.max(0.18, Math.min(0.85, rough * 0.72))
  }
  return rough
}

export const automataMaterials: MaterialProvider = {
  sampleSurface: proceduralSample,
  sampleBump: proceduralBump,
  sampleRoughness: proceduralRoughness,
  sampleSign: () => null,
}
