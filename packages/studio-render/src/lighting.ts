import type { View3d } from '@automataframework/splat/browser'
import type { Cloud, Pose } from '@portable-scene/player'

// Angles are in world space. Front is +Z, positive azimuth is stage +X.
// Integer control units keep JSON pins and the range inputs in lockstep.
export const lightRanges = {
  azimuth: [-180, 180],
  elevation: [-30, 90],
  key: [0, 160],
  fill: [0, 120],
  rim: [0, 150],
} as const

export const colors = {
  Studio: { key: [1.04, 0.98, 0.93], fill: [1, 0.98, 1.04], edge: [255, 216, 184] },
  Portrait: { key: [1.07, 0.98, 0.9], fill: [0.98, 1, 1.06], edge: [255, 224, 179] },
  Sunset: { key: [1.06, 0.98, 0.9], fill: [0.98, 0.91, 1.03], edge: [255, 177, 102] },
  Neon: { key: [0.86, 1.02, 1.17], fill: [0.91, 0.84, 1.15], edge: [65, 178, 227] },
} as const

export type Lighting = { look: keyof typeof colors } & Record<keyof typeof lightRanges, number>

export const lights = {
  Studio: { look: 'Studio', azimuth: -41, elevation: 43, key: 85, fill: 60, rim: 28 },
  Portrait: { look: 'Portrait', azimuth: 32, elevation: 24, key: 78, fill: 70, rim: 48 },
  Sunset: { look: 'Sunset', azimuth: -62, elevation: 16, key: 115, fill: 53, rim: 92 },
  Neon: { look: 'Neon', azimuth: 55, elevation: 28, key: 107, fill: 51, rim: 112 },
} as const satisfies Record<keyof typeof colors, Lighting>

export const channels = Object.keys(lightRanges) as (keyof typeof lightRanges)[]

export function validateLighting(s: unknown): asserts s is Lighting {
  const v = s as Lighting
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.getPrototypeOf(v) !== Object.prototype ||
    Reflect.ownKeys(v).length !== channels.length + 1 ||
    !Object.hasOwn(v, 'look') ||
    typeof v.look !== 'string' ||
    !Object.hasOwn(lights, v.look) ||
    channels.some(
      k =>
        !Object.hasOwn(v, k) ||
        !Number.isInteger(v[k]) ||
        v[k] < lightRanges[k][0] ||
        v[k] > lightRanges[k][1],
    )
  ) {
    throw Error('Invalid Cast lighting')
  }
}

export const matches = (a: Lighting, b: Lighting) => a.look === b.look && channels.every(k => a[k] === b[k])

export interface SkinMaterialMeta {
  end: number
  dye?: readonly [number, number, number] | null
  sourceColors?: Uint8Array
  eyes?: Uint8Array
  mouthBed?: Int32Array
  pigment?: Uint8Array
  hairStart?: number
  faceKey?: (pose: Pose, light: number[]) => (i: number) => number | undefined
}

export type LitView = View3d & {
  lamps?: ReturnType<typeof prepareLamps>
  hairInk?: (rgb: number) => number
}

// Fitted eyes share motion regions with skin on both rigs. Keep their
// material independent of the current iris, complexion and makeup colors.
export const eyeInk = { lid: 1, detail: 2, white: 3, glint: 4 } as const

export function skinKind(dye?: readonly number[] | null): 'skin' | 'dye' {
  const warm =
    !dye ||
    (dye[0]! > dye[1]! &&
      dye[0]! <= 2 * dye[1]! &&
      dye[1]! >= dye[2]! &&
      dye[1]! < 1.8 * dye[2]! &&
      dye[2]! < 0.84 * dye[0]!)
  return warm ? 'skin' : 'dye'
}

// Ordered DUEL inks from occlusion through the key. Index by illuminated
// pigment value, not just normal, so Deep never inherits Fair's highlights.
const neutral = [
  0x31222a, 0x492129, 0x5e414a, 0x784c49, 0x945d4f, 0xa96d58, 0xbf7e63,
  0xd28d7a, 0xe59a7c, 0xfbaa84, 0xebbd9d, 0xffd59b, 0xffe2cf, 0xfff3d6,
]
const sunset = [
  0x31222a, 0x49283d, 0x5a3c45, 0x784c49, 0x8a5258, 0xa76057, 0xbf7e63,
  0xd58d6b, 0xe59a7c, 0xf4a380, 0xfbaa84, 0xebbd9d, 0xffd59b, 0xfff3d6,
]
const neon = [
  0x26233d, 0x3b3855, 0x5e414a, 0x77535b, 0x945d4f, 0xac6f6e, 0xc17e7a,
  0xd28d7a, 0xe59a7c, 0xd5a39a, 0xebbd9d, 0xffe2cf, 0xffe2cf, 0xf5f7fa,
]

const byte = (x: number) => Math.max(0, Math.min(255, Math.round(x)))
const clamp = (v: number) => Math.max(0, Math.min(1, v))
const clampRange = (v: number, [lo, hi]: readonly [number, number]) =>
  Math.max(lo, Math.min(hi, Math.round(v)))

/** Derive a Lighting preset from a scene weather mode and light direction vector. */
export function lightingFromScene(
  weatherName: string,
  lightDir: readonly number[],
  options?: { key?: number; fill?: number; rim?: number },
): Lighting {
  const lx = lightDir[0] ?? -0.4
  const ly = lightDir[1] ?? 0.65
  const lz = lightDir[2] ?? -0.63
  const len = Math.hypot(lx, ly, lz) || 1
  const x = lx / len
  const y = ly / len
  const z = lz / len
  const azimuth = clampRange((Math.atan2(x, z) * 180) / Math.PI, lightRanges.azimuth)
  const clampedY = Math.max(-0.5, Math.min(1, y))
  const elevation = clampRange((Math.asin(clampedY) * 180) / Math.PI, lightRanges.elevation)
  const look: Lighting['look'] =
    weatherName === 'Dusk' ? 'Sunset' : weatherName === 'Night' ? 'Neon' : 'Studio'
  const base = lights[look]
  const key = clampRange(options?.key ?? base.key, lightRanges.key)
  const fill = clampRange(options?.fill ?? base.fill, lightRanges.fill)
  const rim = clampRange(options?.rim ?? base.rim, lightRanges.rim)
  return { look, azimuth, elevation, key, fill, rim }
}

/** One draw owns the light and the view vector. Legacy Studio pin matches skip lamp overrides. */
export function applyLighting(view: LitView, s: Lighting): void {
  // Use the original renderer verbatim for old pins and Reset.
  if (matches(s, lights.Studio)) return
  const a = (s.azimuth * Math.PI) / 180
  const e = (s.elevation * Math.PI) / 180
  const x = Math.sin(a) * Math.cos(e)
  const y = Math.sin(e)
  const z = Math.cos(a) * Math.cos(e)
  // Fade the archived response out over the first few control steps.
  const amount =
    s.look === 'Studio'
      ? clamp(Math.max(...channels.map(k => Math.abs(s[k] - lights.Studio[k]))) / 16)
      : 1
  const axis = [x, y, z]
  if (amount < 1 && view.light) {
    for (let i = 0; i < 3; i++) axis[i] = view.light[i]! * (1 - amount) + axis[i]! * amount
  }
  view.light = axis
  view.lamps = prepareLamps(view, s, axis[0]!, axis[1]!, axis[2]!, amount)
}

/** Unconditionally apply Studio/Scene lighting and prepare lamps on view (for EnvironmentBuilderV2). */
export function applySceneLighting(view: LitView, s: Lighting): void {
  const a = (s.azimuth * Math.PI) / 180
  const e = (s.elevation * Math.PI) / 180
  const x = Math.sin(a) * Math.cos(e)
  const y = Math.sin(e)
  const z = Math.cos(a) * Math.cos(e)
  view.light = [x, y, z]
  view.lamps = prepareLamps(view, s, x, y, z, 1)
}

export const applyStudioLighting = applySceneLighting

export function prepareLamps(view: LitView, s: Lighting, x: number, y: number, z: number, amount = 1) {
  const ramp = s.look === 'Sunset' ? sunset : s.look === 'Neon' ? neon : neutral
  const tint = colors[s.look]
  const key = s.key / 100
  const fill = s.fill / 100
  const rim = s.rim / 100
  const ex = view.eye[0]! - view.target[0]!
  const ey = view.eye[1]! - view.target[1]!
  const ez = view.eye[2]! - view.target[2]!
  const length = Math.hypot(ex, ey, ez) || 1
  const vx = ex / length
  const vy = ey / length
  const vz = ez / length
  // A rear strip on the side opposite the key. Fade it across the
  // silhouette with the actual view normal, including under camera orbit.
  const rx = -x
  const ry = 0.46
  const rz = -0.55
  const inv = 1 / Math.hypot(rx, ry, rz)

  function shade(
    material: 'skin' | 'hair' | 'cloth' | 'eye' | 'dye' | 'mouth',
    r: number,
    g: number,
    b: number,
    nx: number,
    ny: number,
    nz: number,
    dot = nx * x + ny * y + nz * z,
  ): number {
    const hair = material === 'hair'
    const skin = material === 'skin' || material === 'dye' || material === 'mouth'
    const diffuse = clamp((dot + 0.22) / 1.22)
    if (material === 'eye') {
      const gain = 0.79 + 0.17 * fill + 0.12 * key * diffuse
      return (byte(r * gain) << 16) | (byte(g * gain) << 8) | byte(b * gain)
    }
    const facing = clamp(1 - Math.abs(nx * vx + ny * vy + nz * vz))
    const back = clamp((nx * rx + ny * ry + nz * rz) * inv)
    const edge = rim * facing * facing * back
    const d2 = diffuse * diffuse
    if (skin) {
      const gain = 0.17 + fill * (0.79 + 0.1 * ny) + key * 0.56 * diffuse
      const high = key * d2 * d2 * 6
      if (material === 'skin') {
        const source = 0.3 * r + 0.6 * g + 0.1 * b
        // A pale fitted swatch may already have clipped red at rest.
        const base = source > 200 ? 200 + 0.4 * (source - 200) : source
        const value = base * gain + high + edge * (30 + 0.28 * base)
        // Compress the shoulder. Ivory belongs to small highlights, not
        // the whole cheek on the illuminated side of the head.
        const level = value > 175 ? 175 + (value - 175) * 0.6 : value
        return ramp[Math.max(0, Math.min(ramp.length - 1, Math.floor((level - 28) / 16)))]!
      }
      if (material === 'mouth') {
        // Keep the fitted pigment under the same key as skin. A little
        // reflected shadow color keeps the rolls distinct from the cavity.
        const k = gain + edge * 0.28
        const bounce = clamp(0.64 - k)
        const c = ramp[0]!
        const litDiff = k + bounce * 0.2
        return (
          (byte(r * litDiff + high + (c >> 16) * bounce) << 16) |
          (byte(g * litDiff + high + ((c >> 8) & 255) * bounce) << 8) |
          byte(b * litDiff + high + (c & 255) * bounce)
        )
      }
      // A non-natural dye keeps its hue all the way to the DUEL quantizer.
      const k = gain + edge * 0.28
      return (byte(r * k + high) << 16) | (byte(g * k + high) << 8) | byte(b * k + high)
    }
    // Keep the actual texture as the midtone, with a restrained stage
    // tint and the brightest color reserved for the grazing strip.
    const sky = 0.11 + fill * (0.84 + 0.12 * ny)
    const direct = key * diffuse * (hair ? 0.92 : 0.78)
    const spec = key * d2 * d2 * (hair ? 22 : 13)
    const strip = (s.look === 'Neon' ? rim * facing * back : edge) * (hair ? 0.74 : 0.58)
    const a = tint.fill
    const k = tint.key
    const c = tint.edge
    const rgb =
      (byte(r * sky * a[0] + (r * direct + spec) * k[0] + strip * c[0]) << 16) |
      (byte(g * sky * a[1] + (g * direct + spec) * k[1] + strip * c[1]) << 8) |
      byte(b * sky * a[2] + (b * direct + spec) * k[2] + strip * c[2])
    if (amount === 1) return rgb
    // Match the card and textile responses near the archived Studio key.
    const light = hair
      ? dot < -0.16
        ? 0.6
        : dot < 0.18
          ? 0.79
          : dot < 0.52
            ? 1
            : dot < 0.78
              ? 1.16
              : 1.28
      : 0.82 + 0.35 * dot + 0.12 * Math.max(0, dot)
    const hi = hair ? (dot > 0.78 ? 10 : dot > 0.52 ? 4 : 0) : Math.max(0, dot - 0.68) * 36
    const cool = hair ? (dot < 0.18 ? 6 : 0) : Math.max(0, -dot) * 6
    return mixInk(
      (byte(r * light + hi * (hair ? 1.22 : 1)) << 16) |
        (byte(g * light + hi) << 8) |
        byte(b * light + hi + cool),
      rgb,
    )
  }

  function mixInk(studio: number, lit: number): number {
    if (amount === 1) return lit
    return (
      (byte((studio >> 16) * (1 - amount) + (lit >> 16) * amount) << 16) |
      (byte(((studio >> 8) & 255) * (1 - amount) + ((lit >> 8) & 255) * amount) << 8) |
      byte((studio & 255) * (1 - amount) + (lit & 255) * amount)
    )
  }

  function cloud(
    { colors: c, regions, normals: n }: Cloud,
    face?: (i: number) => number | undefined,
    fit?: SkinMaterialMeta,
    expression?: { blink?: number; squint?: number },
  ): Uint8Array {
    const lit = c.slice()
    const dye = fit?.dye
    const bind = fit?.pigment
    const bed = fit?.mouthBed
    const end = fit?.end ?? Infinity
    const skin = skinKind(dye)
    const blink = clamp((expression?.blink ?? 0) + 0.5 * (expression?.squint ?? 0))
    for (let i = 0; i < regions.length; i++) {
      const p = i * 4
      const j = i * 3
      const tag = regions[i]!
      if (!c[p + 3]) continue
      const eye = fit?.eyes?.[i]
      const r = c[p]!
      const g = c[p + 1]!
      const b = c[p + 2]!
      const painted = Boolean(bind && c !== bind && (r !== bind[p] || g !== bind[p + 1] || b !== bind[p + 2]))
      let rgb: number
      if (eye === eyeInk.glint && !painted) {
        rgb = 0xf5f7fa
      } else if (eye === eyeInk.white && !painted) {
        const dot = n[j]! * x + n[j + 1]! * y + n[j + 2]! * z
        const value = (g / 255) * (0.63 + 0.24 * fill + 0.31 * key * clamp(dot)) - 0.42 * blink
        rgb = value < 0.74 ? 0xa6aeba : value < 1 ? 0xcdd2da : 0xf5f7fa
      } else {
        // Short groom fibres already include the underlying complexion.
        // Preserve this mix instead of applying a scalp specular to stubble.
        const groom = !fit || i >= (fit.hairStart ?? Infinity)
        const mouth = i >= end && bed !== undefined && i - end < bed.length
        if (mouth && bed[i - end]! >= 0 && !painted) {
          // The fitted face precedes the procedural rolls. Copy its already
          // shaded skin, including custom dyes and the posed cheek planes.
          const q = 4 * bed[i - end]!
          lit[p] = lit[q]!
          lit[p + 1] = lit[q + 1]!
          lit[p + 2] = lit[q + 2]!
          continue
        }
        const accent = painted || eye === eyeInk.detail || (tag >= 8 && tag <= 10 && eye !== eyeInk.lid)
        const kind =
          tag === 4
            ? 'hair'
            : (tag >= 5 && tag <= 7) || tag === 11
              ? 'cloth'
              : !groom && mouth
                ? 'mouth'
                : accent
                  ? 'eye'
                  : groom
                    ? 'dye'
                    : skin
        const keyDot = !groom && (tag === 1 || eye === eyeInk.lid) && kind === skin ? face?.(i) : undefined
        rgb = shade(kind, r, g, b, n[j]!, n[j + 1]!, n[j + 2]!, keyDot)
      }
      lit[p] = (rgb >> 16) & 255
      lit[p + 1] = (rgb >> 8) & 255
      lit[p + 2] = rgb & 255
    }
    return lit
  }

  // The old screen-right ink is fixed. Let the physical strip own the
  // moving rim instead, with plain contour ink on both silhouette edges.
  const ink = view.outline ?? 0x171627
  const contour = { outline: ink, ink, hair: ink }
  function transition(lit: Uint8Array, original: () => Uint8Array, rim?: typeof contour): void {
    const studio = original()
    for (let p = 0; p < lit.length; p++) lit[p] = Math.round(studio[p]! * (1 - amount) + lit[p]! * amount)
    if (rim) {
      contour.ink = mixInk(rim.ink, ink)
      contour.hair = mixInk(rim.hair, ink)
    }
  }

  return {
    shade,
    cloud,
    contour,
    mixInk,
    amount,
    key,
    fill,
    transition: amount < 1 ? transition : undefined,
  }
}
