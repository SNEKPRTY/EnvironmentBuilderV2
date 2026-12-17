import type { SceneBounds } from '../../scene.ts'
import type { View3d } from '@automataframework/splat/browser'
import type { AnatomyMeshGroup } from '../../anatomy/mesh-codec.ts'
import type { PieceOffsetValue, PieceOffsets, PieceTransformSpec } from '../anatomy-raster.ts'

export interface GlCameraData {
  w: number
  h: number
  ortho: boolean
  f: number
  eye: readonly [number, number, number]
  fx: number
  fy: number
  fz: number
  rx: number
  rz: number
  ux: number
  uy: number
  uz: number
  near: number
  far: number
  viewMat: Float32Array
  projMat: Float32Array
  viewProjMat: Float32Array
}

export interface GlSunShadowMatrix {
  valid: boolean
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
  lightViewProj: Float32Array
}

const SCENE_AABB_PAD = 0.5
const Z_NEAR = 0.12
const Z_FAR = 180.0
const DEFAULT_WASHER_PIVOT: readonly [number, number, number] = [5, 0.78, 10.4]
const ZERO_PIVOT: readonly [number, number, number] = [0, 0, 0]
const IDENTITY_MAT4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
])

function mulMat4(a: ArrayLike<number>, b: ArrayLike<number>): Float32Array {
  const out = new Float32Array(16)
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!
    const b1 = b[col * 4 + 1]!
    const b2 = b[col * 4 + 2]!
    const b3 = b[col * 4 + 3]!
    out[col * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3
    out[col * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3
    out[col * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3
    out[col * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3
  }
  return out
}

/**
 * Build WebGL2 column-major camera matrices matching `buildCameraBasis(view)` pixel-for-pixel.
 * Camera coordinates keep `cx = dot(p - eye, r)`, `cy = dot(p - eye, u)`, `cz = dot(p - eye, f)` with `+f` into the scene.
 */
export function buildGlCamera(view: View3d): GlCameraData {
  const w = view.width
  const h = view.height
  const eye = view.eye
  const target = view.target
  const ortho = view.orthographicHeight !== undefined
  const f = h / (view.orthographicHeight ?? 2 * Math.tan((view.fov ?? 0.7) / 2))
  const len = Math.hypot(target[0]! - eye[0]!, target[1]! - eye[1]!, target[2]! - eye[2]!)
  if (!Number.isFinite(len + f) || !len || !(w > 0 && h > 0 && f > 0)) {
    throw new Error('invalid camera')
  }

  const fx = (target[0]! - eye[0]!) / len
  const fy = (target[1]! - eye[1]!) / len
  const fz = (target[2]! - eye[2]!) / len
  const side = Math.hypot(fx, fz)
  const rx = side ? -fz / side : 1
  const rz = side ? fx / side : 0
  const ux = -rz * fy
  const uy = rz * fx - rx * fz
  const uz = rx * fy

  const ex = eye[0]!
  const ey = eye[1]!
  const ez = eye[2]!

  // Row 0 = r = [rx, 0, rz], Row 1 = u = [ux, uy, uz], Row 2 = f = [fx, fy, fz]
  const tx = -(rx * ex + rz * ez)
  const ty = -(ux * ex + uy * ey + uz * ez)
  const tz = -(fx * ex + fy * ey + fz * ez)

  const viewMat = new Float32Array([
    rx, ux, fx, 0,
    0, uy, fy, 0,
    rz, uz, fz, 0,
    tx, ty, tz, 1,
  ])

  const sx = (2 * f) / w
  const sy = (2 * f) / h
  const n = Z_NEAR
  const far = Z_FAR
  let projMat: Float32Array
  if (ortho) {
    const sz = 2 / (far - n)
    const pz = -(far + n) / (far - n)
    projMat = new Float32Array([
      sx, 0, 0, 0,
      0, sy, 0, 0,
      0, 0, sz, 0,
      0, 0, pz, 1,
    ])
  } else {
    const a = (far + n) / (far - n)
    const b = (-2 * far * n) / (far - n)
    projMat = new Float32Array([
      sx, 0, 0, 0,
      0, sy, 0, 0,
      0, 0, a, 1,
      0, 0, b, 0,
    ])
  }

  return {
    w,
    h,
    ortho,
    f,
    eye: [ex, ey, ez],
    fx,
    fy,
    fz,
    rx,
    rz,
    ux,
    uy,
    uz,
    near: n,
    far,
    viewMat,
    projMat,
    viewProjMat: mulMat4(projMat, viewMat),
  }
}

/**
 * Build orthographic directional sun shadow view-projection matrix matching `bakeSunShadowMap` bounds & axes.
 */
export function buildSunShadowMatrix(lightDir: readonly number[], bounds: SceneBounds): GlSunShadowMatrix {
  const rawX = lightDir[0] ?? 0
  const rawY = lightDir[1] ?? 0
  const rawZ = lightDir[2] ?? 0
  const len = Math.hypot(rawX, rawY, rawZ)
  if (!Number.isFinite(len) || len < 1e-6 || rawY / len <= 0.04) {
    return {
      valid: false,
      lx: 0, ly: 0, lz: 0,
      rx: 1, ry: 0, rz: 0,
      ux: 0, uy: 1, uz: 0,
      cx: 0, cy: 0, cz: 0,
      halfX: 1, halfY: 1,
      zMin: -1, zMax: 1,
      lightViewProj: new Float32Array(IDENTITY_MAT4),
    }
  }

  const lx = rawX / len
  const ly = rawY / len
  const lz = rawZ / len
  const fx = -lx
  const fy = -ly
  const fz = -lz
  const side = Math.hypot(fx, fz)
  const rx = side > 1e-6 ? -fz / side : 1
  const ry = 0
  const rz = side > 1e-6 ? fx / side : 0
  const ux = -rz * fy
  const uy = rz * fx - rx * fz
  const uz = rx * fy

  let minX = Infinity, maxX = -Infinity
  let minY = Infinity, maxY = -Infinity
  let minZ = Infinity, maxZ = -Infinity
  for (let ix = 0; ix < 2; ix++) {
    const px = ix === 0 ? bounds[0] : bounds[3]
    for (let iy = 0; iy < 2; iy++) {
      const py = iy === 0 ? bounds[1] : bounds[4]
      for (let iz = 0; iz < 2; iz++) {
        const pz = iz === 0 ? bounds[2] : bounds[5]
        const sx = px * rx + py * ry + pz * rz
        const sy = px * ux + py * uy + pz * uz
        const sz = px * fx + py * fy + pz * fz
        if (sx < minX) minX = sx
        if (sx > maxX) maxX = sx
        if (sy < minY) minY = sy
        if (sy > maxY) maxY = sy
        if (sz < minZ) minZ = sz
        if (sz > maxZ) maxZ = sz
      }
    }
  }

  minX -= SCENE_AABB_PAD; maxX += SCENE_AABB_PAD
  minY -= SCENE_AABB_PAD; maxY += SCENE_AABB_PAD
  minZ -= SCENE_AABB_PAD; maxZ += SCENE_AABB_PAD

  const midX = (minX + maxX) * 0.5
  const midY = (minY + maxY) * 0.5
  const midZ = (minZ + maxZ) * 0.5
  const cx = rx * midX + ux * midY + fx * midZ
  const cy = ry * midX + uy * midY + fy * midZ
  const cz = rz * midX + uz * midY + fz * midZ
  const halfX = (maxX - minX) * 0.5
  const halfY = (maxY - minY) * 0.5
  const zMin = minZ - midZ
  const zMax = maxZ - midZ

  const viewMat = new Float32Array([
    rx, ux, fx, 0,
    ry, uy, fy, 0,
    rz, uz, fz, 0,
    -(rx * cx + ry * cy + rz * cz),
    -(ux * cx + uy * cy + uz * cz),
    -(fx * cx + fy * cy + fz * cz),
    1,
  ])

  const sx = 1 / halfX
  const sy = 1 / halfY
  const sz = 2 / (zMax - zMin)
  const tz = -(zMax + zMin) / (zMax - zMin)
  const projMat = new Float32Array([
    sx, 0, 0, 0,
    0, sy, 0, 0,
    0, 0, sz, 0,
    0, 0, tz, 1,
  ])

  return {
    valid: true,
    lx, ly, lz,
    rx, ry, rz,
    ux, uy, uz,
    cx, cy, cz,
    halfX, halfY,
    zMin, zMax,
    lightViewProj: mulMat4(projMat, viewMat),
  }
}

function readPieceEntry(
  pieceId: string,
  pieceOffsets?: PieceOffsets,
  world?: { transform(id: string): ArrayLike<number> | null },
): PieceOffsetValue | undefined {
  if (pieceOffsets !== undefined) {
    if (typeof pieceOffsets === 'function') {
      const v = pieceOffsets(pieceId)
      if (v !== undefined) return v
    } else if (pieceOffsets instanceof Map) {
      if (pieceOffsets.has(pieceId)) return pieceOffsets.get(pieceId)
    } else if (Object.hasOwn(pieceOffsets, pieceId)) {
      return (pieceOffsets as Readonly<Record<string, PieceOffsetValue>>)[pieceId]
    }
  }
  return world?.transform(pieceId)
}

function matrixFromOffsetValue(pieceId: string, val: PieceOffsetValue, time: number): Float32Array | null {
  if (val === null) return null
  if ('length' in val && typeof val.length === 'number') {
    if (val.length >= 16) {
      const m = new Float32Array(16)
      for (let i = 0; i < 16; i++) m[i] = val[i]!
      return m
    }
    const dx = val[0] ?? 0
    const dy = val[1] ?? 0
    const dz = val[2] ?? 0
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, dy, dz, 1])
  }

  const spec = val as PieceTransformSpec
  if (spec.removed) return null
  if (spec.matrix && spec.matrix.length >= 16) {
    const m = new Float32Array(16)
    for (let i = 0; i < 16; i++) m[i] = spec.matrix[i]!
    return m
  }

  const axis = spec.axis ?? 'z'
  const angle = spec.angle ?? spec.spin ?? (spec.spinRate !== undefined ? spec.spinRate * time : 0)
  const rx = spec.rotX ?? (axis === 'x' ? angle : 0)
  const ry = spec.rotY ?? (axis === 'y' ? angle : 0)
  const rz = spec.rotZ ?? (axis === 'z' ? angle : 0)

  const cx = Math.cos(rx), sx = Math.sin(rx)
  const cy = Math.cos(ry), sy = Math.sin(ry)
  const cz = Math.cos(rz), sz = Math.sin(rz)

  const m00 = cy * cz
  const m10 = cy * sz
  const m20 = -sy
  const m01 = cz * sx * sy - cx * sz
  const m11 = cx * cz + sx * sy * sz
  const m21 = cy * sx
  const m02 = cx * cz * sy + sx * sz
  const m12 = -cz * sx + cx * sy * sz
  const m22 = cx * cy

  const piv = spec.pivot ?? (pieceId === 'washer' ? DEFAULT_WASHER_PIVOT : ZERO_PIVOT)
  const px = piv[0], py = piv[1], pz = piv[2]
  const tx = (spec.dx ?? 0) + px - (m00 * px + m01 * py + m02 * pz)
  const ty = (spec.dy ?? 0) + py - (m10 * px + m11 * py + m12 * pz)
  const tz = (spec.dz ?? 0) + pz - (m20 * px + m21 * py + m22 * pz)

  return new Float32Array([
    m00, m10, m20, 0,
    m01, m11, m21, 0,
    m02, m12, m22, 0,
    tx, ty, tz, 1,
  ])
}

/**
 * Resolve column-major 4x4 model matrix for an AnatomyMeshGroup (`null` if removed).
 */
export function resolveGroupModelMatrix(
  group: Pick<AnatomyMeshGroup, 'pieceId'>,
  world?: { transform(id: string): ArrayLike<number> | null },
  pieceOffsets?: PieceOffsets,
  time = 0,
): Float32Array | null {
  if (!group.pieceId) return IDENTITY_MAT4
  const entry = readPieceEntry(group.pieceId, pieceOffsets, world)
  if (entry === undefined) return IDENTITY_MAT4
  return matrixFromOffsetValue(group.pieceId, entry, time)
}

export { IDENTITY_MAT4 }
