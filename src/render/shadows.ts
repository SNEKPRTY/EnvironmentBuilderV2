/**
 * Browser-safe sun shadow map, prop ground contact shadows, and depth-buffer SSAO.
 * Runs cleanly in both private studio and public Automata browser bundles.
 */

import { buildSunShadowMatrix } from './gl/math.ts'
import type { SceneBounds } from '../scene.ts'
import type { View3d } from '@automataframework/splat/browser'
import type { World } from '@portable-scene/player'
import type { AnatomyPack, AnatomyPartRecord } from '../anatomy/mesh-codec.ts'
import type { CompiledSurfaces, Vec3 } from '../surfaces.ts'
import { buildCameraBasis } from './surfaces.ts'

export interface SunShadowMap {
  size: number
  depth: Float32Array
  lx: number
  ly: number
  lz: number
  rx: number
  ry: number
  rz: number
  ux: number
  uy: number
  uz: number
  cx: number
  cy: number
  cz: number
  halfX: number
  halfY: number
  zMin: number
  zMax: number
  valid: boolean
}

export interface PropShadowPool {
  cx: number
  groundY: number
  cz: number
  rx: number
  rz: number
  darkness: number
  pieceId?: string
  assembly: string
}

const Z_NEAR = 0.05

const PCF_TAPS: readonly (readonly [number, number])[] = [
  [-0.85, -0.35],
  [0.85, 0.35],
  [-0.35, 0.85],
  [0.35, -0.85],
]

// Reusable scratch buffers for zero per-frame allocations during shadow bake & prop shadow passes.
let bakeVertsScratch = new Float32Array(0)
let propShadowField = new Float32Array(0)

// Precomputed 8 rotated 8-tap (4 opposite pairs) SSAO offset tables: [r2Pair0, r2Pair1, r5Pair0, r5Pair1].
const SSAO_OFFSETS: readonly Int8Array[] = (() => {
  const tables: Int8Array[] = []
  for (let rot = 0; rot < 8; rot++) {
    const a0 = (rot * Math.PI) / 8
    const a1 = a0 + Math.PI / 4
    const arr = new Int8Array(8)
    arr[0] = Math.round(Math.cos(a0) * 2)
    arr[1] = Math.round(Math.sin(a0) * 2)
    arr[2] = Math.round(-Math.sin(a0) * 2)
    arr[3] = Math.round(Math.cos(a0) * 2)
    arr[4] = Math.round(Math.cos(a1) * 5)
    arr[5] = Math.round(Math.sin(a1) * 5)
    arr[6] = Math.round(-Math.sin(a1) * 5)
    arr[7] = Math.round(Math.cos(a1) * 5)
    tables.push(arr)
  }
  return tables
})()

const SKIP_TRIM_KEYWORDS = [
  'pilaster',
  'wainscot',
  'bulkhead',
  'baseboard',
  'sill-plinth',
  'threshold',
  'door-frame',
  'shutter-frame',
  'curb',
  'riser',
  'newel',
  'flashing',
  'antenna',
  'rug',
  'stile',
  'pier',
  'tank-foot',
] as const

const PROP_KEYWORDS = [
  'couch',
  'table',
  'bed',
  'bench',
  'folding',
  'hydrant',
  'grocery-produce',
  'produce-stand',
  'machines',
  'washer',
  'soap-vending',
  'checkout',
  'display',
  'island',
  'shelves',
  'coolers',
  'bus-stop',
  'lamp-central',
  'column-',
  'trash',
  'crate',
  'bollard',
  'radiator',
  'sink',
  'fridge',
  'range',
  'stove',
  'pallet',
  'stanchion',
  'cart',
  'bin',
  'rack',
] as const

const LEG_KEYWORDS = ['leg', 'foot', 'post', 'caster', 'shoe', 'runner'] as const

function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v)
}

function ensureBakeScratch(vertCount: number): void {
  const needed = vertCount * 3
  if (bakeVertsScratch.length < needed) {
    bakeVertsScratch = new Float32Array(Math.max(needed, bakeVertsScratch.length * 2, 2048 * 3))
  }
}

function rasterShadowTri(
  depth: Float32Array,
  size: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): void {
  const minFX = Math.min(ax, bx, cx)
  const maxFX = Math.max(ax, bx, cx)
  const minFY = Math.min(ay, by, cy)
  const maxFY = Math.max(ay, by, cy)
  if (maxFX < 0 || minFX >= size || maxFY < 0 || minFY >= size) return

  const dx1 = bx - ax
  const dy1 = by - ay
  const dx2 = cx - ax
  const dy2 = cy - ay
  const det = dx1 * dy2 - dy1 * dx2
  if (Math.abs(det) < 1e-10) return

  const minX = Math.max(0, Math.ceil(minFX - 0.5))
  const maxX = Math.min(size - 1, Math.floor(maxFX - 0.5))
  const minY = Math.max(0, Math.ceil(minFY - 0.5))
  const maxY = Math.min(size - 1, Math.floor(maxFY - 0.5))
  if (maxX < minX || maxY < minY) return

  const invDet = 1 / det
  for (let row = minY; row <= maxY; row++) {
    const py = row + 0.5 - ay
    const rowOff = row * size
    for (let col = minX; col <= maxX; col++) {
      const px = col + 0.5 - ax
      const alpha = (px * dy2 - py * dx2) * invDet
      if (alpha < -1e-5) continue
      const beta = (py * dx1 - px * dy1) * invDet
      if (beta < -1e-5) continue
      const t = 1 - alpha - beta
      if (t < -1e-5) continue

      const z = az * t + bz * alpha + cz * beta
      const idx = rowOff + col
      if (z < depth[idx]!) {
        depth[idx] = z
      }
    }
  }
}

function transformPoint(tr: readonly number[], p: Vec3): Vec3 {
  return [
    tr[0]! * p[0] + tr[4]! * p[1] + tr[8]! * p[2] + tr[12]!,
    tr[1]! * p[0] + tr[5]! * p[1] + tr[9]! * p[2] + tr[13]!,
    tr[2]! * p[0] + tr[6]! * p[1] + tr[10]! * p[2] + tr[14]!,
  ]
}

/** Fit both renderers to the actual meshes, including props beyond the sector footprint. */
export function shadowBounds(surfaces: CompiledSurfaces, anatomy: AnatomyPack | null): SceneBounds {
  const b: SceneBounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  const expand = (x: number, y: number, z: number) => {
    b[0] = Math.min(b[0], x)
    b[1] = Math.min(b[1], y)
    b[2] = Math.min(b[2], z)
    b[3] = Math.max(b[3], x)
    b[4] = Math.max(b[4], y)
    b[5] = Math.max(b[5], z)
  }
  for (const faces of [surfaces.tris, surfaces.quads]) {
    for (const face of faces) for (const v of face.verts) expand(...v)
  }
  if (anatomy) {
    const p = anatomy.positions
    for (let i = 0; i < p.length; i += 3) expand(p[i], p[i + 1], p[i + 2])
  }
  return Number.isFinite(b[0]) ? b : [0, 0, 0, 0, 0, 0]
}

/** Bake an orthographic directional sun shadow depth map covering the block bounds. */
export function bakeSunShadowMap(
  surfaces: CompiledSurfaces,
  anatomy: AnatomyPack | null,
  world: Pick<World, 'transform'>,
  lightDir: readonly number[],
  opts?: { size?: number; skipPieceIds?: ReadonlySet<string> },
): SunShadowMap {
  const size = Math.max(1, Math.floor(opts?.size ?? 1024))
  const { lightViewProj: _, ...projection } = buildSunShadowMatrix(lightDir, shadowBounds(surfaces, anatomy))
  if (!projection.valid) return { ...projection, size, depth: new Float32Array(0) }
  const { lx, ly, lz, rx, ry, rz, ux, uy, uz, cx, cy, cz, halfX, halfY } = projection
  const fx = -lx, fy = -ly, fz = -lz
  const scaleX = size / (2 * halfX)
  const scaleY = size / (2 * halfY)
  const halfSize = size * 0.5

  const depth = new Float32Array(size * size).fill(Infinity)
  const skip = opts?.skipPieceIds

  const projectTri = (p0: Vec3, p1: Vec3, p2: Vec3): void => {
    const d0x = p0[0] - cx
    const d0y = p0[1] - cy
    const d0z = p0[2] - cz
    const d1x = p1[0] - cx
    const d1y = p1[1] - cy
    const d1z = p1[2] - cz
    const d2x = p2[0] - cx
    const d2y = p2[1] - cy
    const d2z = p2[2] - cz

    rasterShadowTri(
      depth,
      size,
      halfSize + (d0x * rx + d0y * ry + d0z * rz) * scaleX,
      halfSize - (d0x * ux + d0y * uy + d0z * uz) * scaleY,
      d0x * fx + d0y * fy + d0z * fz,
      halfSize + (d1x * rx + d1y * ry + d1z * rz) * scaleX,
      halfSize - (d1x * ux + d1y * uy + d1z * uz) * scaleY,
      d1x * fx + d1y * fy + d1z * fz,
      halfSize + (d2x * rx + d2y * ry + d2z * rz) * scaleX,
      halfSize - (d2x * ux + d2y * uy + d2z * uz) * scaleY,
      d2x * fx + d2y * fy + d2z * fz,
    )
  }

  for (const tri of surfaces.tris) {
    if (tri.opacity < 1 || tri.role === 'floor') continue
    projectTri(tri.verts[0], tri.verts[1], tri.verts[2])
  }

  for (const quad of surfaces.quads) {
    if (quad.opacity < 1 || quad.role === 'floor' || quad.role === 'sign') continue
    let v0 = quad.verts[0]
    let v1 = quad.verts[1]
    let v2 = quad.verts[2]
    let v3 = quad.verts[3]
    if (quad.pieceId !== undefined) {
      if (skip?.has(quad.pieceId)) continue
      const tr = world.transform(quad.pieceId)
      if (!tr) continue
      v0 = transformPoint(tr, v0)
      v1 = transformPoint(tr, v1)
      v2 = transformPoint(tr, v2)
      v3 = transformPoint(tr, v3)
    }
    projectTri(v0, v1, v2)
    projectTri(v0, v2, v3)
  }

  if (anatomy) {
    const { positions, indices, groups } = anatomy
    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi]!
      if (group.opacity < 0.99 || group.triCount === 0 || group.vertCount === 0) continue

      let tr: number[] | null = null
      if (group.pieceId !== undefined) {
        if (skip?.has(group.pieceId)) continue
        tr = world.transform(group.pieceId)
        if (!tr) continue
      }

      const vOff = group.vertOffset
      const vCount = group.vertCount
      ensureBakeScratch(vCount)

      if (tr) {
        const m0 = tr[0]!, m1 = tr[1]!, m2 = tr[2]!
        const m4 = tr[4]!, m5 = tr[5]!, m6 = tr[6]!
        const m8 = tr[8]!, m9 = tr[9]!, m10 = tr[10]!
        const m12 = tr[12]!, m13 = tr[13]!, m14 = tr[14]!
        for (let i = 0; i < vCount; i++) {
          const s3 = (vOff + i) * 3
          const d3 = i * 3
          const px = positions[s3]!
          const py = positions[s3 + 1]!
          const pz = positions[s3 + 2]!
          const dx = m0 * px + m4 * py + m8 * pz + m12 - cx
          const dy = m1 * px + m5 * py + m9 * pz + m13 - cy
          const dz = m2 * px + m6 * py + m10 * pz + m14 - cz
          bakeVertsScratch[d3] = halfSize + (dx * rx + dy * ry + dz * rz) * scaleX
          bakeVertsScratch[d3 + 1] = halfSize - (dx * ux + dy * uy + dz * uz) * scaleY
          bakeVertsScratch[d3 + 2] = dx * fx + dy * fy + dz * fz
        }
      } else {
        for (let i = 0; i < vCount; i++) {
          const s3 = (vOff + i) * 3
          const d3 = i * 3
          const dx = positions[s3]! - cx
          const dy = positions[s3 + 1]! - cy
          const dz = positions[s3 + 2]! - cz
          bakeVertsScratch[d3] = halfSize + (dx * rx + dy * ry + dz * rz) * scaleX
          bakeVertsScratch[d3 + 1] = halfSize - (dx * ux + dy * uy + dz * uz) * scaleY
          bakeVertsScratch[d3 + 2] = dx * fx + dy * fy + dz * fz
        }
      }

      const triEnd = group.triOffset + group.triCount
      for (let ti = group.triOffset; ti < triEnd; ti++) {
        const idxBase = ti * 3
        const l0 = indices[idxBase]! - vOff
        const l1 = indices[idxBase + 1]! - vOff
        const l2 = indices[idxBase + 2]! - vOff
        if (l0 < 0 || l0 >= vCount || l1 < 0 || l1 >= vCount || l2 < 0 || l2 >= vCount) continue
        const o0 = l0 * 3
        const o1 = l1 * 3
        const o2 = l2 * 3
        rasterShadowTri(
          depth,
          size,
          bakeVertsScratch[o0]!,
          bakeVertsScratch[o0 + 1]!,
          bakeVertsScratch[o0 + 2]!,
          bakeVertsScratch[o1]!,
          bakeVertsScratch[o1 + 1]!,
          bakeVertsScratch[o1 + 2]!,
          bakeVertsScratch[o2]!,
          bakeVertsScratch[o2 + 1]!,
          bakeVertsScratch[o2 + 2]!,
        )
      }
    }
  }

  return { ...projection, size, depth }
}

/** Sample 4-tap rotated-grid PCF visibility `[0..1]` at a world point with surface normal. */
export function sampleSunShadow(
  map: SunShadowMap,
  wx: number,
  wy: number,
  wz: number,
  nx: number,
  ny: number,
  nz: number,
): number {
  if (!map.valid) return 1
  const ndotl = nx * map.lx + ny * map.ly + nz * map.lz
  if (ndotl <= 0) return 1

  const bx = wx + nx * 0.055 + map.lx * 0.035
  const by = wy + ny * 0.055 + map.ly * 0.035
  const bz = wz + nz * 0.055 + map.lz * 0.035
  const dx = bx - map.cx
  const dy = by - map.cy
  const dz = bz - map.cz

  const size = map.size
  const tx = ((dx * map.rx + dy * map.ry + dz * map.rz) / (2 * map.halfX) + 0.5) * size
  const ty = (0.5 - (dx * map.ux + dy * map.uy + dz * map.uz) / (2 * map.halfY)) * size
  if (tx < 0 || tx >= size || ty < 0 || ty >= size) return 1

  const tz = -(dx * map.lx + dy * map.ly + dz * map.lz)
  let lit = 0
  for (let i = 0; i < 4; i++) {
    const tap = PCF_TAPS[i]!
    const ix = Math.floor(tx + tap[0])
    const iy = Math.floor(ty + tap[1])
    if (ix < 0 || ix >= size || iy < 0 || iy >= size) {
      lit++
    } else if (tz <= map.depth[iy * size + ix]! + 0.025) {
      lit++
    }
  }
  return lit * 0.25
}

function isFreestandingPropPart(part: AnatomyPartRecord): boolean {
  if (part.contact !== 'ground') return false
  const w = part.bounds[3] - part.bounds[0]
  const d = part.bounds[5] - part.bounds[2]
  if (!(w > 0 && d > 0)) return false
  if ((w < 0.08 && d > 0.45) || (d < 0.08 && w > 0.45)) return false

  const nameLower = part.name.toLowerCase()
  for (let i = 0; i < SKIP_TRIM_KEYWORDS.length; i++) {
    if (nameLower.includes(SKIP_TRIM_KEYWORDS[i]!)) return false
  }

  const key = `${nameLower} ${part.assembly.toLowerCase()}`
  for (let i = 0; i < PROP_KEYWORDS.length; i++) {
    if (key.includes(PROP_KEYWORDS[i]!)) return true
  }
  return false
}

function semanticKindOf(name: string): string {
  const lower = name.toLowerCase()
  if (lower.startsWith('chair-leg')) return 'chair-leg'
  if (lower.startsWith('bus-stop:pole-shoe')) return 'bus-stop-pole'
  if (lower.startsWith('bus-stop:shoe')) return 'bus-stop-bench'
  return lower.replace(/(?:-fl|-fr|-bot-\d+|-top-\d+|-\d+|:\w+-\d+)$/, '')
}

function isLegLikePart(part: AnatomyPartRecord): boolean {
  const lower = part.name.toLowerCase()
  for (let i = 0; i < LEG_KEYWORDS.length; i++) {
    if (lower.includes(LEG_KEYWORDS[i]!)) return true
  }
  const w = part.bounds[3] - part.bounds[0]
  const d = part.bounds[5] - part.bounds[2]
  return w < 0.28 && d < 0.28
}

function clusterByProximity(parts: readonly AnatomyPartRecord[], maxGap: number): AnatomyPartRecord[][] {
  const clusters: AnatomyPartRecord[][] = []
  const visited = new Uint8Array(parts.length)
  for (let i = 0; i < parts.length; i++) {
    if (visited[i]) continue
    visited[i] = 1
    const group: AnatomyPartRecord[] = [parts[i]!]
    for (let qi = 0; qi < group.length; qi++) {
      const a = group[qi]!.bounds
      for (let j = 0; j < parts.length; j++) {
        if (visited[j]) continue
        const b = parts[j]!.bounds
        const gx = Math.max(0, Math.max(a[0], b[0]) - Math.min(a[3], b[3]))
        const gz = Math.max(0, Math.max(a[2], b[2]) - Math.min(a[5], b[5]))
        if (Math.hypot(gx, gz) <= maxGap) {
          visited[j] = 1
          group.push(parts[j]!)
        }
      }
    }
    clusters.push(group)
  }
  return clusters
}

/** Extract soft elliptical ground contact shadow pools for freestanding furniture & street props. */
export function extractPropShadowPools(anatomy: AnatomyPack): PropShadowPool[] {
  const grouped = new Map<string, AnatomyPartRecord[]>()
  for (const part of anatomy.parts) {
    if (!isFreestandingPropPart(part)) continue
    const yBucket = Math.round(part.bounds[1] * 100)
    const kind = semanticKindOf(part.name)
    const key = `${part.assembly}::${part.pieceId ?? ''}::${yBucket}::${kind}`
    let list = grouped.get(key)
    if (!list) {
      list = []
      grouped.set(key, list)
    }
    list.push(part)
  }

  const pools: PropShadowPool[] = []
  for (const parts of grouped.values()) {
    const kind = semanticKindOf(parts[0]!.name)
    const subClusters = kind === 'chair-leg' ? clusterByProximity(parts, 0.65) : [parts]

    for (const cluster of subClusters) {
      let minX = Infinity
      let maxX = -Infinity
      let minZ = Infinity
      let maxZ = -Infinity
      let groundY = Infinity
      for (const p of cluster) {
        if (p.bounds[0] < minX) minX = p.bounds[0]
        if (p.bounds[3] > maxX) maxX = p.bounds[3]
        if (p.bounds[2] < minZ) minZ = p.bounds[2]
        if (p.bounds[5] > maxZ) maxZ = p.bounds[5]
        if (p.bounds[1] < groundY) groundY = p.bounds[1]
      }
      const w = maxX - minX
      const d = maxZ - minZ
      const first = cluster[0]!
      pools.push({
        cx: (minX + maxX) * 0.5,
        groundY,
        cz: (minZ + maxZ) * 0.5,
        rx: Math.max(0.22, w * 0.56),
        rz: Math.max(0.22, d * 0.56),
        darkness: 0.24,
        pieceId: first.pieceId,
        assembly: first.assembly,
      })

      if (cluster.length > 1) {
        for (const p of cluster) {
          if (!isLegLikePart(p)) continue
          const pw = p.bounds[3] - p.bounds[0]
          const pd = p.bounds[5] - p.bounds[2]
          if (pw >= 0.45 || pd >= 0.45) continue
          pools.push({
            cx: (p.bounds[0] + p.bounds[3]) * 0.5,
            groundY: p.bounds[1],
            cz: (p.bounds[2] + p.bounds[5]) * 0.5,
            rx: Math.max(0.08, pw * 0.85),
            rz: Math.max(0.08, pd * 0.85),
            darkness: 0.18,
            pieceId: p.pieceId,
            assembly: p.assembly,
          })
        }
      }
    }
  }
  return pools
}

/** Project prop contact shadows onto horizontal floor backdrop pixels (`owner === -1`, `wy ≈ groundY`). */
export function applyPropContactShadows(
  view: View3d,
  pools: readonly PropShadowPool[],
  frame: { data: Uint8ClampedArray; depth: Float32Array; owner: Int32Array },
): void {
  if (!pools.length) return
  const b = buildCameraBasis(view)
  const { w, h, ortho, f, eye, fx, fy, fz, rx, rz, ux, uy, uz } = b
  const size = w * h
  const { data, depth, owner } = frame
  if (data.length < size * 4 || depth.length < size || owner.length < size) return

  if (propShadowField.length < size) {
    propShadowField = new Float32Array(size)
  } else {
    propShadowField.fill(0, 0, size)
  }

  const ex = eye[0]!
  const ey = eye[1]!
  const ez = eye[2]!
  const hw = w * 0.5
  const hh = h * 0.5
  const invF = 1 / f

  let dirtyX0 = w
  let dirtyX1 = -1
  let dirtyY0 = h
  let dirtyY1 = -1

  const quadCam: [number, number, number][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]

  for (let pi = 0; pi < pools.length; pi++) {
    const pool = pools[pi]!
    const gy = pool.groundY
    const dy = gy - ey
    const x0w = pool.cx - pool.rx
    const x1w = pool.cx + pool.rx
    const z0w = pool.cz - pool.rz
    const z1w = pool.cz + pool.rz

    const corners: readonly (readonly [number, number])[] = [
      [x0w, z0w],
      [x1w, z0w],
      [x1w, z1w],
      [x0w, z1w],
    ]
    for (let k = 0; k < 4; k++) {
      const dx = corners[k]![0] - ex
      const dz = corners[k]![1] - ez
      quadCam[k]![0] = dx * rx + dz * rz
      quadCam[k]![1] = dx * ux + dy * uy + dz * uz
      quadCam[k]![2] = dx * fx + dy * fy + dz * fz
    }

    // Clip ground AABB against Z_NEAR so ellipses extending behind camera keep tight valid screen bounds.
    let sMinX = w
    let sMaxX = -1
    let sMinY = h
    let sMaxY = -1
    let clippedCount = 0
    for (let k = 0; k < 4; k++) {
      const a = quadCam[k]!
      const c = quadCam[(k + 1) & 3]!
      const aIn = a[2] >= Z_NEAR
      const cIn = c[2] >= Z_NEAR
      const pushVert = (cxv: number, cyv: number, czv: number): void => {
        const inv = ortho ? f : f / czv
        const sx = hw + inv * cxv
        const sy = hh - inv * cyv
        if (sx < sMinX) sMinX = sx
        if (sx > sMaxX) sMaxX = sx
        if (sy < sMinY) sMinY = sy
        if (sy > sMaxY) sMaxY = sy
        clippedCount++
      }
      if (aIn) pushVert(a[0], a[1], a[2])
      if (aIn !== cIn) {
        const t = (Z_NEAR - a[2]) / (c[2] - a[2])
        pushVert(a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t, Z_NEAR)
      }
    }
    if (clippedCount < 3) continue

    const minCol = Math.max(0, Math.floor(sMinX))
    const maxCol = Math.min(w - 1, Math.ceil(sMaxX))
    const minRow = Math.max(0, Math.floor(sMinY))
    const maxRow = Math.min(h - 1, Math.ceil(sMaxY))
    if (maxCol < minCol || maxRow < minRow) continue

    const invRx = 1 / pool.rx
    const invRz = 1 / pool.rz
    const darkness = pool.darkness

    for (let row = minRow; row <= maxRow; row++) {
      const ndcY = hh - (row + 0.5)
      const rowOff = row * w
      for (let col = minCol; col <= maxCol; col++) {
        const q = rowOff + col
        if (owner[q] !== -1) continue
        const z = depth[q]!
        if (!Number.isFinite(z) || z <= 0.03 || z > 90) continue

        const scale = ortho ? invF : z * invF
        const cy = ndcY * scale
        const wy = ey + cy * uy + z * fy
        if (Math.abs(wy - gy) > 0.07) continue

        const cx = (col + 0.5 - hw) * scale
        const wx = ex + cx * rx + cy * ux + z * fx
        const wz = ez + cx * rz + cy * uz + z * fz
        const dx = (wx - pool.cx) * invRx
        const dz = (wz - pool.cz) * invRz
        const d2 = dx * dx + dz * dz
        if (d2 >= 1) continue

        const falloff = 1 - d2
        propShadowField[q] = propShadowField[q]! + falloff * falloff * darkness
        if (col < dirtyX0) dirtyX0 = col
        if (col > dirtyX1) dirtyX1 = col
        if (row < dirtyY0) dirtyY0 = row
        if (row > dirtyY1) dirtyY1 = row
      }
    }
  }

  if (dirtyX1 < dirtyX0 || dirtyY1 < dirtyY0) return
  for (let row = dirtyY0; row <= dirtyY1; row++) {
    const rowOff = row * w
    for (let col = dirtyX0; col <= dirtyX1; col++) {
      const q = rowOff + col
      const att = propShadowField[q]!
      if (att <= 0.002) continue
      const factor = 1 - Math.min(0.42, att)
      const p = q * 4
      data[p] = clampByte(data[p]! * factor)
      data[p + 1] = clampByte(data[p + 1]! * factor)
      data[p + 2] = clampByte(data[p + 2]! * factor)
    }
  }
}

/**
 * Fast 8-tap rotated spiral depth-buffer SSAO over architectural pixels.
 * Preserves Cast actor pixels (`1000 <= owner < 2000`), open sky, and bright emissive bulbs.
 */
export function applyScreenSpaceAo(
  data: Uint8ClampedArray,
  depth: Float32Array,
  owner: Int32Array,
  width: number,
  height: number,
  fov = 0.85,
): void {
  const size = width * height
  if (width <= 0 || height <= 0 || data.length < size * 4 || depth.length < size || owner.length < size) {
    return
  }

  const fovClamped = Math.max(0.25, Math.min(2.2, fov))
  const fovGain = Math.max(0.85, Math.min(1.15, Math.tan(0.85 * 0.5) / Math.tan(fovClamped * 0.5)))
  const dzMin = 0.025
  const dzMax = 0.68

  for (let y = 0; y < height; y++) {
    const rowOff = y * width
    for (let x = 0; x < width; x++) {
      const i = rowOff + x
      const o = owner[i]!
      if (o >= 1000 && o < 2000) continue
      const z = depth[i]!
      if (!Number.isFinite(z) || z <= 0.03 || z > 90) continue

      const p = i * 4
      const r = data[p]!
      const g = data[p + 1]!
      const b = data[p + 2]!
      if (r + g + b > 710) continue

      const rot = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) & 7
      const offsets = SSAO_OFFSETS[rot]!

      let occSum = 0
      let pairCount = 0

      for (let k = 0; k < 4; k++) {
        const ox = offsets[k * 2]!
        const oy = offsets[k * 2 + 1]!
        const sx1 = x + ox
        const sy1 = y + oy
        const sx2 = x - ox
        const sy2 = y - oy
        if (sx1 < 0 || sx1 >= width || sy1 < 0 || sy1 >= height) continue
        if (sx2 < 0 || sx2 >= width || sy2 < 0 || sy2 >= height) continue

        const i1 = sy1 * width + sx1
        const i2 = sy2 * width + sx2
        const o1 = owner[i1]!
        const o2 = owner[i2]!
        if ((o1 >= 1000 && o1 < 2000) || (o2 >= 1000 && o2 < 2000)) continue

        const sz1 = depth[i1]!
        const sz2 = depth[i2]!
        if (!Number.isFinite(sz1) || sz1 > 90 || !Number.isFinite(sz2) || sz2 > 90) continue

        pairCount++
        const dz1 = z - sz1
        const dz2 = z - sz2
        const valid1 = dz1 > dzMin && dz1 < dzMax
        const valid2 = dz2 > dzMin && dz2 < dzMax
        if (!valid1 && !valid2) continue

        // Suppress distant foreground silhouettes (>= dzMax) so walls don't halo around foreground objects.
        const cdz1 = dz1 >= dzMax ? 0 : dz1
        const cdz2 = dz2 >= dzMax ? 0 : dz2
        const sumDz = cdz1 + cdz2
        const concave = smoothstep(0.02, 0.08, sumDz)
        if (concave <= 0) continue

        const w1 = valid1 ? smoothstep(0.025, 0.09, dz1) * (1 - smoothstep(0.28, 0.68, dz1)) : 0
        const w2 = valid2 ? smoothstep(0.025, 0.09, dz2) * (1 - smoothstep(0.28, 0.68, dz2)) : 0
        occSum += Math.min(1, w1 + w2) * concave
      }

      if (pairCount === 0 || occSum <= 0) continue
      const occAvg = Math.min(1, (occSum / pairCount) * fovGain)
      const ao = Math.max(0.68, 1 - occAvg * 0.32)
      if (ao < 0.998) {
        data[p] = clampByte(r * ao)
        data[p + 1] = clampByte(g * ao)
        data[p + 2] = clampByte(b * ao)
      }
    }
  }
}
