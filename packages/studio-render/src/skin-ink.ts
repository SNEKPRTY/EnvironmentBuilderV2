import type { Cloud, Pose } from '@portable-scene/player'
import type { LitView, SkinMaterialMeta } from './lighting.ts'
import { DUEL_RAMPS, nearestInk, studioInk } from './palette.ts'

export type SkinInkMaterial = SkinMaterialMeta

export interface CastRim {
  outline: number
  ink: number
  hair: number
}

function lightSkin(colors: Uint8Array, lit: Uint8Array, p: number, dot: number): void {
  const a = dot < -0.28 ? 0.66 : dot < 0.08 ? 0.8 : dot < 0.42 ? 0.95 : dot < 0.75 ? 1.06 : 1.18
  lit[p] = Math.min(255, colors[p]! * a * 1.08)
  lit[p + 1] = Math.min(255, colors[p + 1]! * a * 0.97)
  lit[p + 2] = Math.min(255, colors[p + 2]! * a + 0.06 * colors[p]! + (dot < 0 ? 5 : 0))
}

/**
 * Band the lighting before projection. Treat hair/cloth/accessories (4..7, 11),
 * eyes/mouth/brows (8..10), and skin (0..3) separately so dark jackets retain folds,
 * eyes and brows stay neutral without pink shift, and warm skin stays readable.
 */
export function studioLight(
  { normals: n, colors, regions }: { normals: Float32Array; colors: Uint8Array; regions: Uint8Array },
  light: readonly number[],
): Uint8Array {
  const lit = colors.slice()
  const lx = light[0] ?? -0.48
  const ly = light[1] ?? 0.68
  const lz = light[2] ?? 0.56
  const lLen = Math.hypot(lx, ly, lz) || 1
  const x = lx / lLen
  const y = ly / lLen
  const z = lz / lLen
  for (let i = 0; i < regions.length; i++) {
    const p = i * 4
    const j = i * 3
    const region = regions[i]!
    const dot = x * n[j]! + y * n[j + 1]! + z * n[j + 2]!
    if (region === 4 || (region >= 5 && region <= 7) || region === 11) {
      const a = dot < -0.16 ? 0.58 : dot < 0.18 ? 0.78 : dot < 0.52 ? 1.0 : dot < 0.78 ? 1.19 : 1.36
      const high = dot > 0.78 ? (region === 4 ? 25 : 14) : dot > 0.52 ? 6 : 0
      const cool = dot < 0.18 ? 6 : 0
      lit[p] = Math.min(255, colors[p]! * a + high * 1.22)
      lit[p + 1] = Math.min(255, colors[p + 1]! * a + high)
      lit[p + 2] = Math.min(255, colors[p + 2]! * a + high + cool)
    } else if (region >= 8 && region <= 10) {
      const a = dot < -0.28 ? 0.78 : dot < 0.08 ? 0.87 : dot < 0.42 ? 0.96 : dot < 0.75 ? 1.04 : 1.12
      lit[p] = Math.min(255, colors[p]! * a)
      lit[p + 1] = Math.min(255, colors[p + 1]! * a)
      lit[p + 2] = Math.min(255, colors[p + 2]! * a)
    } else {
      lightSkin(colors, lit, p, dot)
    }
  }
  return lit
}

/**
 * Resolve skin and sclera DUEL ink ramps while the material identity is still known.
 * By post-composite finish, a cheek, painted lid, and jacket can share the same RGB.
 */
export function prepareSkinInk(
  { colors, regions }: { colors: Uint8Array; regions: Uint8Array },
  { end, dye, sourceColors, faceKey }: SkinInkMaterial,
) {
  // Retain deliberately saturated reds and non-skin hues on custom actors.
  if (dye && (dye[0]! > 2 * dye[1]! || dye[0]! <= dye[1]! || dye[1]! <= dye[2]!)) return
  const src = sourceColors ?? colors
  const selected: number[] = []
  const whites: number[] = []
  for (let i = 0; i < end; i++) {
    const p = i * 4
    const r = colors[p]!
    const g = colors[p + 1]!
    const b = colors[p + 2]!
    if (colors[p + 3] !== 255) continue
    // Test lid skin before lash fitting softens the baked ink into the lid.
    if (regions[i] === 8) {
      const red = src[p]!
      const green = src[p + 1]!
      const blue = src[p + 2]!
      if (!(red > 143 && red - blue > 55)) {
        // Include the shaded edge of the white, excluding the warm inner
        // corner, iris, and the separately fitted glints.
        if (green >= 160 && Math.max(red, green, blue) - Math.min(red, green, blue) < 32) {
          whites.push(p)
        }
        continue
      }
    }
    if (!dye) {
      // The original lid and face share warm skin. Exclude brow ink, iris,
      // glints and sclera, and leave the body's separate shadow ramp alone.
      if ((regions[i] !== 1 && regions[i] !== 8) || r < 205 || r - b < 68 || g - b < 20) continue
    } else {
      if (regions[i]! > 3 && regions[i] !== 8) continue
      // Check the fitted dye times the source value, allowing for channel
      // rounding and a clipped red. The eye tag includes several materials.
      const v = g / dye[1]!
      if (v < 0.8 || Math.abs(r - Math.min(255, dye[0]! * v)) > 1.5 || Math.abs(b - dye[2]! * v) > 1) continue
    }
    selected.push(p)
  }

  // Five archive inks in increasing light order. On Original, independent
  // RGB searches could jump to beige on the cheek or mauve inside the jaw.
  const original = [0xac6f6e, 0xd28d7a, 0xe59a7c, 0xfbaa84, 0xffd59b]
  const vivid = new Set([...DUEL_RAMPS[9]!, ...DUEL_RAMPS[18]!])
  const warm = [2, 11, 16, 19, 24].flatMap(i => DUEL_RAMPS[i]!)
  const choices = new Map<number, number>()

  return (posed: Uint8Array, lit: Uint8Array, pose?: Pose, light?: readonly number[]) => {
    const key = pose && light ? faceKey?.(pose, [...light]) : undefined
    // The skin red and blue fill would shift neutral whites to pink.
    // Use the existing green light band with the shadow of the moving lid.
    const lidShadow = 0.42 * Math.min(1, (pose?.face.blink ?? 0) + 0.5 * (pose?.face.squint ?? 0))
    for (const p of whites) {
      if (posed[p] !== colors[p] || posed[p + 1] !== colors[p + 1] || posed[p + 2] !== colors[p + 2] || posed[p + 3] !== 255) {
        continue
      }
      const value = lit[p + 1]! / 255 - lidShadow
      const ink = value < 0.74 ? 0xa6aeba : value < 1 ? 0xcdd2da : 0xf5f7fa
      lit[p] = (ink >> 16) & 255
      lit[p + 1] = (ink >> 8) & 255
      lit[p + 2] = ink & 255
    }
    for (const p of selected) {
      // Eye shadow and event paint can replace a fitted skin sample.
      if (posed[p] !== colors[p] || posed[p + 1] !== colors[p + 1] || posed[p + 2] !== colors[p + 2] || !posed[p + 3]) {
        continue
      }
      const dot = key?.(p / 4)
      if (dot !== undefined) lightSkin(colors, lit, p, dot)
      let ink: number
      if (!dye) {
        // Green is the unclipped channel without fill. Read the existing
        // studioLight band from it, also when studioSkinLight shaded the body.
        const a = (lit[p + 1]! + 0.5) / (colors[p + 1]! * 0.97)
        ink = original[a < 0.73 ? 0 : a < 0.875 ? 1 : a < 1.005 ? 2 : a < 1.12 ? 3 : 4]!
      } else {
        // Preserve the custom complexion unless it would hit a red/pink ramp.
        const c = (lit[p]! << 16) | (lit[p + 1]! << 8) | lit[p + 2]!
        let resolved = choices.get(c)
        if (resolved === undefined) {
          resolved = vivid.has(studioInk(c)) ? nearestInk(c, warm) : c
          choices.set(c, resolved)
        }
        ink = resolved
        if (ink === c) continue
      }
      lit[p] = (ink >> 16) & 255
      lit[p + 1] = (ink >> 8) & 255
      lit[p + 2] = ink & 255
    }
  }
}

const DEFAULT_OUTLINE = 0x171627

/** Compute silhouette contour and lit screen-right rim inks from actor look skin/base. */
export function castRim({ skin, base }: { base: string; skin?: string }): CastRim {
  const tone =
    !skin || skin === 'source'
      ? base === 'studio-f'
        ? 0xf3b48a
        : 0xf1ad84
      : parseInt(skin.slice(1), 16)
  const r = (tone >> 16) & 255
  const g = (tone >> 8) & 255
  const b = tone & 255
  // Lift toward peach. Roll the palest highlights off before the edge
  // becomes a white stripe on a dark jacket (Fair lands at #ffe6bf).
  const pale = Math.max(0, Math.min(r, g, b) - 160)
  const red = Math.round(r + 0.34 * (255 - r))
  const green = Math.round(g + 0.32 * (255 - g) - 0.11 * pale)
  const blue = Math.round(b + 0.25 * (255 - b) - 0.6 * pale)
  // Solid locks catch less light, especially against a fair complexion.
  const strength = 0.88 - (0.3 * r + 0.6 * g + 0.1 * b) / 800
  const hair = (c: number, shift: number) =>
    Math.round(c * strength + ((DEFAULT_OUTLINE >> shift) & 255) * (1 - strength))
  return {
    outline: DEFAULT_OUTLINE,
    ink: (red << 16) | (green << 8) | blue,
    hair: (hair(red, 16) << 16) | (hair(green, 8) << 8) | hair(blue, 0),
  }
}

/** Shade a posed Cast body cloud using view.lamps if active, else studioLight + optional skinMeta ink pass. */
export function shadeCastBody(
  cloud: Cloud,
  view: LitView,
  skinMeta?: SkinInkMaterial,
  pose?: Pose,
): Uint8Array {
  if (view.lamps) {
    const light = view.light ?? [-0.48, 0.68, 0.56]
    const face = pose && skinMeta?.faceKey ? skinMeta.faceKey(pose, [...light]) : undefined
    return view.lamps.cloud(cloud, face, skinMeta, pose?.face)
  }
  const light = view.light ?? [-0.48, 0.68, 0.56]
  const lit = studioLight(cloud, light)
  if (skinMeta) {
    const applyInk = prepareSkinInk(cloud, skinMeta)
    applyInk?.(cloud.colors, lit, pose, light)
  }
  return lit
}
