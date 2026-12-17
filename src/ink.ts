import { createRequire } from 'node:module'
import type { Bounds } from './sectors.ts'
import type { Paint, Vec3 } from './scenery/paint.ts'

// The pinned authoring toolkit has a CommonJS entry. It never enters the player or browser.
const studio = createRequire(import.meta.url)('@shapeshift-labs/ink-studio')

export interface SplatTemplate {
  positions: Float32Array
  normals: Float32Array
  radii: Float32Array
  colors: Uint8Array
  count: number
}

export interface FractureCellSpec {
  id: number
  center: Vec3
  bounds: Bounds
  template: SplatTemplate
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type StudioRuntime = { makeBuilder: any; makeSculpt: any; KIT: any }
let runtime: StudioRuntime | undefined
function loadStudio(): StudioRuntime {
  if (!runtime) runtime = studio.load()
  return runtime!
}

const templateCache = new Map<string, SplatTemplate>()
const fractureCache = new Map<string, FractureCellSpec[]>()

let orbTemplate: Vec3[] | undefined
function orb() {
  if (orbTemplate) return orbTemplate
  const { makeBuilder, makeSculpt, KIT } = loadStudio()
  const b = makeBuilder(73)
  const sculpt = KIT.sculpt(makeSculpt(b))
  sculpt.ball([0, 0, 0], 1, { r: [1, 2, 3, 4] }, { res: 0.26 })
  sculpt.bake()
  const { data, count } = b.finish({ cam: { target: [0, 0, 0], dist: 10, pitch: 0.2, yaw: 0.4 }, detail: 14 })
  if (!count || data.length !== 16 * count) throw Error('Check pinned Ink Studio sample layout')
  orbTemplate = []
  for (let i = 0; i < count; i++) orbTemplate.push([data[16 * i]!, data[16 * i + 1]!, data[16 * i + 2]!])
  return orbTemplate
}

/** Ellipsoidal lamp shade or cushion with inverse-scale surface normals. */
export function soft(p: Paint, at: Vec3, r: Vec3, color: number) {
  for (const n of orb()) {
    const v = n.map((x, i) => x / r[i]!)
    const len = Math.hypot(...v)
    p.dot(
      n.map((x, i) => at[i]! + r[i]! * x) as Vec3,
      Math.max(...r) * 0.235,
      color,
      v.map(x => x / len) as Vec3,
    )
  }
}

function extractTemplate(
  data: Float32Array,
  count: number,
  normalAt: (x: number, y: number, z: number) => Vec3,
  filter?: (x: number, y: number, z: number) => boolean,
): SplatTemplate {
  const xyz: number[] = []
  const nrm: number[] = []
  const rad: number[] = []
  const col: number[] = []
  for (let i = 0; i < count; i++) {
    const o = i * 16
    const x = data[o]!
    const y = data[o + 1]!
    const z = data[o + 2]!
    if (!Number.isFinite(x + y + z)) continue
    if (filter && !filter(x, y, z)) continue
    const cov = Math.max(data[o + 4]!, data[o + 8]!, data[o + 10]!, 1e-5)
    const r = Math.max(0.008, Math.min(0.45, Math.sqrt(cov)))
    const [nx, ny, nz] = normalAt(x, y, z)
    const packed = data[o + 7]! | 0
    xyz.push(x, y, z)
    nrm.push(nx, ny, nz)
    rad.push(r)
    col.push(packed & 255, (packed >>> 8) & 255, (packed >>> 16) & 255, 255)
  }
  return {
    positions: new Float32Array(xyz),
    normals: new Float32Array(nrm),
    radii: new Float32Array(rad),
    colors: new Uint8Array(col),
    count: rad.length,
  }
}

function sdfNormal(sdf: (x: number, y: number, z: number) => number, x: number, y: number, z: number): Vec3 {
  const e = 0.005
  const gx = sdf(x + e, y, z) - sdf(x - e, y, z)
  const gy = sdf(x, y + e, z) - sdf(x, y - e, z)
  const gz = sdf(x, y, z + e) - sdf(x, y, z - e)
  const len = Math.hypot(gx, gy, gz)
  if (!Number.isFinite(len) || len < 1e-6) return [0, 1, 0]
  return [gx / len, gy / len, gz / len]
}

/**
 * Bake an Ink Studio SDF/CSG sculpt into a reusable, deterministic local-space
 * splat template with finite-difference outward normals.
 */
export function sculptTemplate(
  cacheKey: string,
  seed: number,
  palette: number[],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  buildFn: (S: any, KIT: any) => void,
  options: { res?: number; radiusScale?: number; filter?: (x: number, y: number, z: number) => boolean } = {},
): SplatTemplate {
  const cached = templateCache.get(cacheKey)
  if (cached) return cached
  const { makeBuilder, makeSculpt, KIT } = loadStudio()
  const b = makeBuilder(seed, palette)
  const S = KIT.sculpt(makeSculpt(b))
  if (options.res !== undefined) S.res = options.res
  S.amb = 0.35
  S.sky = 0.25
  S.sunK = 0.40
  S.aoK = 0.45
  S.shK = 1.5
  S.shSteps = 6
  buildFn(S, KIT)
  S.bake()
  const { data, count } = b.finish({ cam: { target: [0, 0, 0], dist: 12, pitch: 0.2, yaw: 0.4 }, detail: 14 })
  const tpl = extractTemplate(data, count, (x, y, z) => sdfNormal(S.sdf, x, y, z), options.filter)
  if (options.radiusScale && options.radiusScale !== 1) {
    for (let i = 0; i < tpl.radii.length; i++) tpl.radii[i] = Math.max(0.008, Math.min(0.45, tpl.radii[i]! * options.radiusScale))
  }
  templateCache.set(cacheKey, tpl)
  return tpl
}

export function stampTemplate(
  paint: Paint,
  tpl: SplatTemplate,
  origin: Vec3,
  options: {
    yaw?: number
    scale?: number | Vec3
    color?: number
    radiusMul?: number
  } = {},
) {
  const yaw = options.yaw ?? 0
  const cy = Math.cos(yaw)
  const sy = Math.sin(yaw)
  const s = options.scale ?? 1
  const sx = typeof s === 'number' ? s : s[0]
  const syy = typeof s === 'number' ? s : s[1]
  const sz = typeof s === 'number' ? s : s[2]
  const rScale = (options.radiusMul ?? 1) * Math.max(Math.abs(sx), Math.abs(syy), Math.abs(sz))
  for (let i = 0; i < tpl.count; i++) {
    const j = i * 3
    const k = i * 4
    const lx = tpl.positions[j]! * sx
    const ly = tpl.positions[j + 1]! * syy
    const lz = tpl.positions[j + 2]! * sz
    const wx = origin[0] + lx * cy + lz * sy
    const wy = origin[1] + ly
    const wz = origin[2] - lx * sy + lz * cy

    const lnx = tpl.normals[j]! / sx
    const lny = tpl.normals[j + 1]! / syy
    const lnz = tpl.normals[j + 2]! / sz
    const rx = lnx * cy + lnz * sy
    const ry = lny
    const rz = -lnx * sy + lnz * cy
    const nLen = Math.hypot(rx, ry, rz) || 1
    const rgb =
      options.color !== undefined
        ? options.color
        : (tpl.colors[k]! << 16) | (tpl.colors[k + 1]! << 8) | tpl.colors[k + 2]!
    const radius = Math.max(0.006, Math.min(0.45, tpl.radii[i]! * rScale))
    paint.dot([wx, wy, wz], radius, rgb, [rx / nLen, ry / nLen, rz / nLen])
  }
}

/**
 * Progressive Voronoi fracture using Ink Studio's KIT.fracture + KIT.fracture.put.
 * Preserves closed convex cell templates and distinct outer vs newly-exposed inner face colors.
 */
export function fracturePiece(
  cacheKey: string,
  bounds: Bounds,
  options: {
    n?: number
    at?: Vec3
    seed?: number
    gap?: number
    res?: number
    outerPalette: number[]
    innerPalette: number[]
  },
): FractureCellSpec[] {
  const cached = fractureCache.get(cacheKey)
  if (cached) return cached

  const [x, y, z, X, Y, Z] = bounds
  const hx = (X - x) * 0.5
  const hy = (Y - y) * 0.5
  const hz = (Z - z) * 0.5
  const cx = (x + X) * 0.5
  const cy = (y + Y) * 0.5
  const cz = (z + Z) * 0.5
  const hostDepth = Math.max(hz, Math.hypot(hx, hy) * 0.25)

  const { makeBuilder, makeSculpt, KIT } = loadStudio()
  const palette = [...options.outerPalette, ...options.innerPalette]
  const outerIdx = options.outerPalette.map((_, i) => i)
  const innerIdx = options.innerPalette.map((_, i) => options.outerPalette.length + i)

  const bHost = makeBuilder(options.seed ?? 17, palette)
  const S = KIT.sculpt(makeSculpt(bHost))
  const res = options.res ?? Math.max(0.06, Math.min(hx, hy) * 0.25)
  S.res = res
  const held = S.box([0, 0, 0], [hx, hy, hostDepth], { r: outerIdx }, { hold: true })
  const localAt: Vec3 = options.at
    ? [options.at[0] - cx, options.at[1] - cy, Math.max(-hostDepth, Math.min(hostDepth, options.at[2] - cz))]
    : [0, 0, 0]
  const fr = KIT.fracture(S, held, {
    n: options.n ?? 12,
    at: localAt,
    seed: options.seed ?? 17,
    gap: options.gap ?? 0.015,
  })

  const out: FractureCellSpec[] = []
  for (let i = 0; i < fr.cells.length; i++) {
    const cell = fr.cells[i]
    const bCell = makeBuilder((options.seed ?? 17) + i * 31, palette)
    const SC = KIT.sculpt(makeSculpt(bCell))
    SC.res = res
    SC.amb = 0.38
    SC.sky = 0.25
    SC.sunK = 0.37
    KIT.fracture.put(SC, cell, {}, { r: outerIdx }, { inner: { r: innerIdx }, src: fr.src, res })
    SC.bake()
    const { data, count } = bCell.finish({ cam: { target: [0, 0, 0], dist: 10, pitch: 0.2, yaw: 0.4 }, detail: 14 })
    const cbc = cell.bc as Vec3
    const tpl = extractTemplate(
      data,
      count,
      (px, py, pz) => sdfNormal(cell.sd, px, py, pz),
      (px, py, pz) => Math.abs(px) <= hx + 0.02 && Math.abs(py) <= hy + 0.02 && Math.abs(pz) <= hz + 0.02,
    )
    if (!tpl.count) continue
    let bx0 = Infinity, by0 = Infinity, bz0 = Infinity
    let bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity
    for (let k = 0; k < tpl.count; k++) {
      const o = k * 3
      const lx = tpl.positions[o]! - cbc[0]
      const ly = tpl.positions[o + 1]! - cbc[1]
      const lz = tpl.positions[o + 2]! - cbc[2]
      tpl.positions[o] = lx
      tpl.positions[o + 1] = ly
      tpl.positions[o + 2] = lz
      const wx = cx + cbc[0] + lx
      const wy = cy + cbc[1] + ly
      const wz = cz + cbc[2] + lz
      bx0 = Math.min(bx0, wx); by0 = Math.min(by0, wy); bz0 = Math.min(bz0, wz)
      bx1 = Math.max(bx1, wx); by1 = Math.max(by1, wy); bz1 = Math.max(bz1, wz)
    }
    out.push({
      id: i,
      center: [cx + cbc[0], cy + cbc[1], cz + cbc[2]],
      bounds: [bx0, by0, bz0, Math.max(bx0 + 0.04, bx1), Math.max(by0 + 0.04, by1), Math.max(bz0 + 0.02, bz1)],
      template: tpl,
    })
  }
  fractureCache.set(cacheKey, out)
  return out
}
