/**
 * Browser-safe architectural & actor local point-light rig and evaluator.
 * Runs cleanly in both private studio and public Automata browser bundles.
 */

import { isRoom, sectorAnchor, sectorHeight, usesOrchard } from '../scene.ts'
import type { Sector } from '../sectors.ts'
import type { World, WorldBlock } from '@portable-scene/player'
import { wallBetween, type SectorOcclusionIndex } from './sector-occlusion.ts'
import type { SkyState } from './surfaces.ts'

export const LAMP_ARCHETYPES = {
  pendant: 0xffd59b,
  bulb: 0xffce7f,
  sodium: 0xffbc4e,
  fluorescent: 0xc6ecff,
  neonCyan: 0x74f5fd,
  neonWarm: 0xffbc4e,
  moon: 0x96b2d9,
  fill: 0x96b2d9,
} as const

const LIGHT_STEP = 0.035

function rgbFromHex(hex: number): readonly [number, number, number] {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]
}

const RGB_PENDANT = rgbFromHex(LAMP_ARCHETYPES.pendant)
const RGB_BULB = rgbFromHex(LAMP_ARCHETYPES.bulb)
const RGB_SODIUM = rgbFromHex(LAMP_ARCHETYPES.sodium)
const RGB_FLUOR = rgbFromHex(LAMP_ARCHETYPES.fluorescent)
const RGB_NEON_CYAN = rgbFromHex(LAMP_ARCHETYPES.neonCyan)
const RGB_NEON_WARM = rgbFromHex(LAMP_ARCHETYPES.neonWarm)

export interface ScenePointLight {
  x: number
  y: number
  z: number
  r: number
  g: number
  b: number
  radius: number
  intensity: number
  role: 'outside' | 'inside' | 'any'
  coneDown?: number
}

interface SectorExtents {
  x0: number
  z0: number
  x1: number
  z1: number
  floor: number
  ceiling: number
}

const WEATHER_SCALE: Record<string, { outside: number; inside: number }> = {
  Day: { outside: 0.14, inside: 0.45 },
  Rain: { outside: 0.55, inside: 0.65 },
  Dusk: { outside: 0.95, inside: 0.95 },
  Night: { outside: 1.38, inside: 1.15 },
  Fog: { outside: 0.50, inside: 0.60 },
}

const DEFAULT_SECTORS: Record<string, SectorExtents> = {
  grocery: { x0: -10, z0: 4, x1: 0, z1: 12, floor: 0.12, ceiling: 3.0 },
  laundry: { x0: 2, z0: 4, x1: 12, z1: 12, floor: 0.12, ceiling: 3.0 },
  vestibule: { x0: 0, z0: 4, x1: 2, z1: 4.4, floor: 0, ceiling: 6.2 },
  apartment: { x0: -10, z0: 4, x1: 0, z1: 12, floor: 3.2, ceiling: 6.2 },
  shops: { x0: 15, z0: 4, x1: 35, z1: 12, floor: 0, ceiling: 12.0 },
}

const DEFAULT_LAMP_BOUNDS: readonly [number, number, number, number, number, number] = [
  12.6, 0, -0.81, 12.9, 3.8, -0.51,
]

function sectorBox(block: WorldBlock, id: string): SectorExtents {
  const fallback = DEFAULT_SECTORS[id]!
  const sec = block.sectors.find(s => s.id === id)
  if (!sec || sec.loop.length === 0) return fallback
  let x0 = Infinity
  let x1 = -Infinity
  let z0 = Infinity
  let z1 = -Infinity
  for (let i = 0; i < sec.loop.length; i++) {
    const pt = sec.loop[i]!
    if (pt[0] < x0) x0 = pt[0]
    if (pt[0] > x1) x1 = pt[0]
    if (pt[1] < z0) z0 = pt[1]
    if (pt[1] > z1) z1 = pt[1]
  }
  return { x0, z0, x1, z1, floor: sec.floor, ceiling: sec.ceiling }
}

function pieceBounds(
  block: WorldBlock,
  id: string,
  fallback: readonly [number, number, number, number, number, number],
): readonly [number, number, number, number, number, number] {
  const piece = block.pieces.find(p => p.id === id)
  return piece ? piece.bounds : fallback
}

function coneAtten(dy: number, invD: number, coneDown: number | undefined): number {
  if (!coneDown || coneDown <= 0) return 1
  // dy = light.y - wy; positive dy * invD means the shaded point lies below the bulb.
  const down = dy * invD
  const shaped = (down + (1 - coneDown)) / (1.35 - 0.5 * coneDown)
  return shaped <= 0.06 ? 0.06 : shaped >= 1 ? 1 : shaped
}

function resolveScale(sky: SkyState, mode: string): { outside: number; inside: number } {
  const direct = WEATHER_SCALE[mode]
  if (direct) return direct
  if (sky.dusk) return WEATHER_SCALE.Night!
  if (sky.wet) return WEATHER_SCALE.Rain!
  return WEATHER_SCALE.Day!
}

function doorOpenOffset(
  world: Pick<World, 'transform'>,
  pieceId: string,
  restBounds: readonly [number, number, number, number, number, number],
): number {
  const tr = world.transform(pieceId)
  if (!tr) return 0
  const cx = (restBounds[0] + restBounds[3]) * 0.5
  const cy = (restBounds[1] + restBounds[4]) * 0.5
  const cz = (restBounds[2] + restBounds[5]) * 0.5
  const tx = tr[0]! * cx + tr[4]! * cy + tr[8]! * cz + tr[12]!
  const ty = tr[1]! * cx + tr[5]! * cy + tr[9]! * cz + tr[13]!
  const tz = tr[2]! * cx + tr[6]! * cy + tr[10]! * cz + tr[14]!
  return Math.hypot(tx - cx, ty - cy, tz - cz)
}

// Sector-local emitters are static. Weather and spill can change every frame.
const sectorRigs = new WeakMap<WorldBlock, ScenePointLight[]>()
function sectorRig(block: WorldBlock): ScenePointLight[] {
  const cached = sectorRigs.get(block)
  if (cached) return cached
  const lights: ScenePointLight[] = []
  for (const sector of block.sectors) {
    const role = isRoom(sector.kind) ? 'inside' : 'outside'
    const authored = (sector as Sector).lights
    if (authored === undefined && sector.kind === 'interior') {
      const { x, z, width, depth, floor, ceiling } = sectorAnchor(sector)
      const height = ceiling - floor
      lights.push({
        x, y: ceiling - Math.min(0.35, height * 0.15), z,
        r: RGB_PENDANT[0], g: RGB_PENDANT[1], b: RGB_PENDANT[2],
        radius: Math.hypot(height, 0.55 * Math.min(width, depth)), intensity: 1.05, role, coneDown: 0.35,
      })
    }
    for (const light of authored ?? []) {
      const x = sector.loop[0][0] + light.offset[0], z = sector.loop[0][1] + light.offset[2]
      const [r, g, b] = rgbFromHex(light.color)
      lights.push({
        x, y: sectorHeight(sector, x, z) + light.offset[1], z, r, g, b,
        radius: light.radius, intensity: light.intensity, role, coneDown: light.coneDown,
      })
    }
  }
  sectorRigs.set(block, lights)
  return lights
}

/**
 * Build the scene's localized tungsten, neon, fluorescent, and sodium point-light rig
 * parameterized from sector/piece geometry, weather scaling, and optional live door state.
 */
export function buildSceneLights(
  block: WorldBlock,
  sky: SkyState,
  mode: string,
  spillEnabled: boolean,
  world?: Pick<World, 'transform'>,
): ScenePointLight[] {
  const scale = resolveScale(sky, mode)
  if (!usesOrchard(block)) {
    return sectorRig(block).map(l => ({
      ...l, role: spillEnabled ? 'any' : l.role,
      intensity: l.intensity * (l.role === 'inside' ? scale.inside : scale.outside),
    }))
  }
  const outScale = scale.outside
  const inScale = scale.inside
  const anyScale = outScale * 0.65 + inScale * 0.35

  const grocery = sectorBox(block, 'grocery')
  const laundry = sectorBox(block, 'laundry')
  const vestibule = sectorBox(block, 'vestibule')
  const apartment = sectorBox(block, 'apartment')
  const shops = sectorBox(block, 'shops')

  const lampBounds = pieceBounds(block, 'lamp-central', DEFAULT_LAMP_BOUNDS)
  const doorGrocery = pieceBounds(block, 'door-grocery', [
    grocery.x1 - 3.8,
    grocery.floor,
    grocery.z0 - 0.04,
    grocery.x1 - 2.2,
    grocery.floor + 2.28,
    grocery.z0 + 0.04,
  ])
  const doorLaundry = pieceBounds(block, 'door-laundry', [
    laundry.x0 + 3.2,
    laundry.floor,
    laundry.z0 - 0.04,
    laundry.x0 + 4.8,
    laundry.floor + 2.28,
    laundry.z0 + 0.04,
  ])

  const lights: ScenePointLight[] = []

  // 1. Six exterior storefront gooseneck lamps (ORCHARD MARKET x2, LAVANDERÍA x2, CAFÉ SOL x2)
  const goosenecks: readonly [number, number, number][] = [
    [grocery.x0 + 3.5, 3.97, grocery.z0 - 0.63],
    [grocery.x0 + 6.5, 3.97, grocery.z0 - 0.63],
    [laundry.x0 + 1.875, 3.79, laundry.z0 - 0.57],
    [laundry.x0 + 4.925, 3.79, laundry.z0 - 0.57],
    [shops.x0 + 1.35, 3.32, shops.z0 - 0.465],
    [shops.x0 + Math.max(2.8, (shops.x1 - shops.x0) * 0.25) - 1.35, 3.32, shops.z0 - 0.465],
  ]
  for (let i = 0; i < goosenecks.length; i++) {
    const pos = goosenecks[i]!
    lights.push({
      x: pos[0],
      y: pos[1],
      z: pos[2],
      r: RGB_BULB[0],
      g: RGB_BULB[1],
      b: RGB_BULB[2],
      radius: 4.2,
      intensity: 0.78 * outScale,
      role: 'outside',
      coneDown: 0.45,
    })
  }

  // 2. 38-04 vestibule doorway lamp illuminating both vestibule stairs and sidewalk Cast
  const vestCx = (vestibule.x0 + vestibule.x1) * 0.5
  lights.push({
    x: vestCx,
    y: 2.52,
    z: vestibule.z0 + 0.05,
    r: RGB_BULB[0],
    g: RGB_BULB[1],
    b: RGB_BULB[2],
    radius: 4.5,
    intensity: 0.95 * anyScale,
    role: 'any',
    coneDown: 0.25,
  })

  // 3. Glowing storefront sign accents (ATM cyan-teal, OPEN warm gold, 24 H warm amber)
  lights.push(
    {
      x: grocery.x1 - 1.2,
      y: 1.93,
      z: grocery.z0 - 0.28,
      r: RGB_NEON_CYAN[0],
      g: RGB_NEON_CYAN[1],
      b: RGB_NEON_CYAN[2],
      radius: 2.6,
      intensity: 0.56 * outScale,
      role: 'outside',
    },
    {
      x: doorGrocery[3] - 0.46,
      y: doorGrocery[1] + 1.57,
      z: grocery.z0 - 0.24,
      r: RGB_NEON_WARM[0],
      g: RGB_NEON_WARM[1],
      b: RGB_NEON_WARM[2],
      radius: 2.8,
      intensity: 0.62 * outScale,
      role: 'outside',
    },
    {
      x: laundry.x0 + 1.655,
      y: 1.89,
      z: laundry.z0 - 0.24,
      r: RGB_NEON_WARM[0],
      g: RGB_NEON_WARM[1],
      b: RGB_NEON_WARM[2],
      radius: 3.0,
      intensity: 0.64 * outScale,
      role: 'outside',
    },
  )

  // 4. NYC streetlamp sodium pool (lamp-central cantilevered head over street/sidewalk)
  const lampCx = (lampBounds[0] + lampBounds[3]) * 0.5
  const lampCz = (lampBounds[2] + lampBounds[5]) * 0.5
  lights.push({
    x: lampCx,
    y: lampBounds[4] - 0.15,
    z: lampCz - 1.24,
    r: RGB_SODIUM[0],
    g: RGB_SODIUM[1],
    b: RGB_SODIUM[2],
    radius: 6.5,
    intensity: 1.25 * outScale,
    role: 'outside',
    coneDown: 0.25,
  })

  // 5. Interior ceiling pendants (apartment, grocery, laundry)
  const aptCeil = apartment.ceiling
  const grocCeil = grocery.ceiling
  const launCeil = laundry.ceiling
  lights.push(
    {
      x: apartment.x0 + 3.6,
      y: aptCeil - 0.55,
      z: apartment.z0 + 3.45,
      r: RGB_PENDANT[0],
      g: RGB_PENDANT[1],
      b: RGB_PENDANT[2],
      radius: 5.5,
      intensity: 0.88 * inScale,
      role: 'inside',
      coneDown: 0.22,
    },
    {
      x: apartment.x1 - 2.0,
      y: aptCeil - 0.55,
      z: apartment.z0 + 2.2,
      r: RGB_PENDANT[0],
      g: RGB_PENDANT[1],
      b: RGB_PENDANT[2],
      radius: 4.8,
      intensity: 0.72 * inScale,
      role: 'inside',
      coneDown: 0.22,
    },
    {
      x: grocery.x1 - 1.35,
      y: grocCeil - 0.5,
      z: grocery.z0 + 2.85,
      r: RGB_PENDANT[0],
      g: RGB_PENDANT[1],
      b: RGB_PENDANT[2],
      radius: 4.8,
      intensity: 0.82 * inScale,
      role: 'inside',
      coneDown: 0.22,
    },
    {
      x: grocery.x0 + 4.9,
      y: grocCeil - 0.52,
      z: grocery.z0 + 4.45,
      r: RGB_PENDANT[0],
      g: RGB_PENDANT[1],
      b: RGB_PENDANT[2],
      radius: 4.8,
      intensity: 0.82 * inScale,
      role: 'inside',
      coneDown: 0.22,
    },
    {
      x: grocery.x0 + 2.0,
      y: grocCeil - 0.52,
      z: grocery.z0 + 4.45,
      r: RGB_PENDANT[0],
      g: RGB_PENDANT[1],
      b: RGB_PENDANT[2],
      radius: 4.6,
      intensity: 0.78 * inScale,
      role: 'inside',
      coneDown: 0.22,
    },
    {
      x: laundry.x0 + 2.8,
      y: launCeil - 0.52,
      z: laundry.z0 + 4.4,
      r: RGB_FLUOR[0],
      g: RGB_FLUOR[1],
      b: RGB_FLUOR[2],
      radius: 5.0,
      intensity: 0.84 * inScale,
      role: 'inside',
      coneDown: 0.22,
    },
    {
      x: laundry.x0 + 6.8,
      y: launCeil - 0.52,
      z: laundry.z0 + 3.5,
      r: RGB_FLUOR[0],
      g: RGB_FLUOR[1],
      b: RGB_FLUOR[2],
      radius: 5.0,
      intensity: 0.84 * inScale,
      role: 'inside',
      coneDown: 0.22,
    },
  )

  // 6. Storefront doorway sidewalk spills & secondary interior bounce (toggled by spillEnabled)
  if (spillEnabled) {
    const shopsBayW = (shops.x1 - shops.x0) * 0.25
    lights.push(
      {
        x: (doorGrocery[0] + doorGrocery[3]) * 0.5,
        y: 1.35,
        z: grocery.z0 - 0.55,
        r: RGB_BULB[0],
        g: RGB_BULB[1],
        b: RGB_BULB[2],
        radius: 3.6,
        intensity: 0.68 * outScale,
        role: 'outside',
        coneDown: 0.2,
      },
      {
        x: grocery.x0 + 3.25,
        y: 1.45,
        z: grocery.z0 - 0.55,
        r: RGB_BULB[0],
        g: RGB_BULB[1],
        b: RGB_BULB[2],
        radius: 3.4,
        intensity: 0.52 * outScale,
        role: 'outside',
        coneDown: 0.2,
      },
      {
        x: (doorLaundry[0] + doorLaundry[3]) * 0.5,
        y: 1.35,
        z: laundry.z0 - 0.55,
        r: RGB_FLUOR[0],
        g: RGB_FLUOR[1],
        b: RGB_FLUOR[2],
        radius: 3.6,
        intensity: 0.66 * outScale,
        role: 'outside',
        coneDown: 0.2,
      },
      {
        x: laundry.x0 + 1.65,
        y: 1.45,
        z: laundry.z0 - 0.55,
        r: RGB_FLUOR[0],
        g: RGB_FLUOR[1],
        b: RGB_FLUOR[2],
        radius: 3.2,
        intensity: 0.48 * outScale,
        role: 'outside',
        coneDown: 0.2,
      },
      {
        x: laundry.x0 + 7.4,
        y: 1.45,
        z: laundry.z0 - 0.55,
        r: RGB_FLUOR[0],
        g: RGB_FLUOR[1],
        b: RGB_FLUOR[2],
        radius: 3.2,
        intensity: 0.48 * outScale,
        role: 'outside',
        coneDown: 0.2,
      },
      {
        x: shops.x0 + shopsBayW * 0.5,
        y: 1.45,
        z: shops.z0 - 0.55,
        r: RGB_NEON_WARM[0],
        g: RGB_NEON_WARM[1],
        b: RGB_NEON_WARM[2],
        radius: 3.6,
        intensity: 0.62 * outScale,
        role: 'outside',
        coneDown: 0.2,
      },
      {
        x: vestCx,
        y: 1.25,
        z: vestibule.z0 - 0.7,
        r: RGB_BULB[0],
        g: RGB_BULB[1],
        b: RGB_BULB[2],
        radius: 3.2,
        intensity: 0.5 * outScale,
        role: 'outside',
        coneDown: 0.15,
      },
      // Secondary interior floor/wall bounce
      {
        x: (grocery.x0 + grocery.x1) * 0.5,
        y: grocery.floor + 1.15,
        z: (grocery.z0 + grocery.z1) * 0.5,
        r: RGB_PENDANT[0],
        g: RGB_PENDANT[1],
        b: RGB_PENDANT[2],
        radius: 5.5,
        intensity: 0.42 * inScale,
        role: 'inside',
      },
      {
        x: (laundry.x0 + laundry.x1) * 0.5,
        y: laundry.floor + 1.15,
        z: (laundry.z0 + laundry.z1) * 0.5,
        r: RGB_FLUOR[0],
        g: RGB_FLUOR[1],
        b: RGB_FLUOR[2],
        radius: 5.5,
        intensity: 0.42 * inScale,
        role: 'inside',
      },
      {
        x: apartment.x0 + 4.8,
        y: apartment.floor + 1.15,
        z: (apartment.z0 + apartment.z1) * 0.5,
        r: RGB_PENDANT[0],
        g: RGB_PENDANT[1],
        b: RGB_PENDANT[2],
        radius: 5.2,
        intensity: 0.4 * inScale,
        role: 'inside',
      },
    )

    if (world) {
      const openDoors: readonly {
        id: string
        bounds: readonly [number, number, number, number, number, number]
        z0: number
        rgb: readonly [number, number, number]
      }[] = [
        { id: 'door-grocery', bounds: doorGrocery, z0: grocery.z0, rgb: RGB_PENDANT },
        { id: 'door-laundry', bounds: doorLaundry, z0: laundry.z0, rgb: RGB_FLUOR },
      ]
      for (let i = 0; i < openDoors.length; i++) {
        const d = openDoors[i]!
        const offset = doorOpenOffset(world, d.id, d.bounds)
        if (offset <= 0.15) continue
        const cx = (d.bounds[0] + d.bounds[3]) * 0.5
        lights.push(
          {
            x: cx,
            y: d.bounds[1] + 1.85,
            z: d.z0 + 0.35,
            r: d.rgb[0],
            g: d.rgb[1],
            b: d.rgb[2],
            radius: 5.4,
            intensity: 1.35 * outScale,
            role: 'any',
            coneDown: 0.15,
          },
          {
            x: d.bounds[0] + Math.min(offset * 0.5, (d.bounds[3] - d.bounds[0]) * 0.5),
            y: d.bounds[1] + 0.95,
            z: d.z0 - 0.25,
            r: d.rgb[0],
            g: d.rgb[1],
            b: d.rgb[2],
            radius: 3.4,
            intensity: 0.55 * outScale,
            role: 'outside',
            coneDown: 0.2,
          },
        )
      }
    }
  }

  return lights
}

/**
 * Evaluate additive localized RGB deltas `[0..255]` from `lights` at world point `(wx, wy, wz)`
 * with unit surface normal `(nx, ny, nz)` and interior/exterior membership `isInside`.
 * Optionally skips occluded lights via `wallBetween` and applies subtle shade stepping.
 */
export function evalSceneLights(
  lights: readonly ScenePointLight[],
  wx: number,
  wy: number,
  wz: number,
  nx: number,
  ny: number,
  nz: number,
  isInside: boolean,
  out: [number, number, number],
  occlusion?: SectorOcclusionIndex,
  stepLights = true,
): void {
  let accR = 0
  let accG = 0
  let accB = 0
  const sx = occlusion ? wx + nx * 0.03 : wx
  const sy = occlusion ? wy + ny * 0.03 : wy
  const sz = occlusion ? wz + nz * 0.03 : wz

  for (let i = 0; i < lights.length; i++) {
    const l = lights[i]!
    if (l.role === 'outside' && isInside) continue
    if (l.role === 'inside' && !isInside) continue

    const rad = l.radius
    const dx = l.x - wx
    if (dx >= rad || dx <= -rad) continue
    const dy = l.y - wy
    if (dy >= rad || dy <= -rad) continue
    const dz = l.z - wz
    if (dz >= rad || dz <= -rad) continue

    const d2 = dx * dx + dy * dy + dz * dz
    if (d2 >= rad * rad) continue

    if (d2 < 1e-8) {
      const gain = l.intensity
      accR += l.r * gain
      accG += l.g * gain
      accB += l.b * gain
      continue
    }

    if (occlusion && wallBetween(occlusion, sx, sy, sz, l.x, l.y, l.z)) continue

    const d = Math.sqrt(d2)
    const invD = 1 / d
    const fall = 1 - d / rad
    const atten = fall * fall
    const ndotl = (nx * dx + ny * dy + nz * dz) * invD
    const diff = 0.28 + 0.72 * (ndotl > 0 ? ndotl : 0)
    const cone = coneAtten(dy, invD, l.coneDown)
    const rawGain = atten * diff * cone * l.intensity
    const gain = stepLights
      ? Math.floor(rawGain / LIGHT_STEP + 0.5) * LIGHT_STEP * 0.24 + rawGain * 0.76
      : rawGain

    accR += l.r * gain
    accG += l.g * gain
    accB += l.b * gain
  }

  out[0] = accR <= 0 ? 0 : accR >= 255 ? 255 : accR
  out[1] = accG <= 0 ? 0 : accG >= 255 ? 255 : accG
  out[2] = accB <= 0 ? 0 : accB >= 255 ? 255 : accB
}

/**
 * Sample nearby outdoor and `any`-role local light hitting a Cast actor around chest height
 * (`pos[1] + 0.9`) for local tinting under storefront, vestibule, and streetlamp pools.
 */
export function sampleActorPointLight(
  lights: readonly ScenePointLight[],
  pos: readonly [number, number, number],
  occlusion?: SectorOcclusionIndex,
): { r: number; g: number; b: number; strength: number } {
  const wx = pos[0]
  const wy = pos[1] + 0.9
  const wz = pos[2]
  let sumR = 0
  let sumG = 0
  let sumB = 0
  let sumGain = 0

  for (let i = 0; i < lights.length; i++) {
    const l = lights[i]!
    if (l.role === 'inside') continue

    const rad = l.radius
    const dx = l.x - wx
    if (dx >= rad || dx <= -rad) continue
    const dy = l.y - wy
    if (dy >= rad || dy <= -rad) continue
    const dz = l.z - wz
    if (dz >= rad || dz <= -rad) continue

    const d2 = dx * dx + dy * dy + dz * dz
    if (d2 >= rad * rad) continue

    let gain: number
    if (d2 < 1e-8) {
      gain = l.intensity
    } else {
      if (occlusion && wallBetween(occlusion, wx, wy, wz, l.x, l.y, l.z)) continue
      const d = Math.sqrt(d2)
      const invD = 1 / d
      const fall = 1 - d / rad
      gain = fall * fall * coneAtten(dy, invD, l.coneDown) * l.intensity
    }

    if (gain <= 0) continue
    sumR += l.r * gain
    sumG += l.g * gain
    sumB += l.b * gain
    sumGain += gain
  }

  if (sumGain <= 1e-6) {
    return { r: 0, g: 0, b: 0, strength: 0 }
  }

  const inv = 1 / sumGain
  return {
    r: Math.min(255, Math.max(0, Math.round(sumR * inv))),
    g: Math.min(255, Math.max(0, Math.round(sumG * inv))),
    b: Math.min(255, Math.max(0, Math.round(sumB * inv))),
    strength: sumGain >= 1 ? 1 : sumGain,
  }
}
