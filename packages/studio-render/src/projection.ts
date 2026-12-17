import type { View3d } from '@automataframework/splat/browser'

export const Z_NEAR = 0.05

export interface CameraBasis {
  w: number
  h: number
  ortho: boolean
  f: number
  eye: readonly number[]
  fx: number
  fy: number
  fz: number
  rx: number
  rz: number
  ux: number
  uy: number
  uz: number
}

export interface ClipVert {
  cx: number
  cy: number
  cz: number
  wx: number
  wy: number
  wz: number
  nx: number
  ny: number
  nz: number
  u: number
  v: number
  idx: number
}

/** Build the camera basis matching @automataframework/splat/browser project3d for both ortho and perspective lenses. */
export function buildCameraBasis(view: View3d): CameraBasis {
  const { width: w, height: h, eye, target } = view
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
  return { w, h, ortho, f, eye, fx, fy, fz, rx, rz, ux, uy, uz }
}

/** Project a single world-space point into screen space using an existing CameraBasis. */
export function projectPoint(
  basis: CameraBasis,
  x: number,
  y: number,
  z: number,
): { sx: number; sy: number; cx: number; cy: number; cz: number; scale: number } {
  const X = x - basis.eye[0]!
  const Y = y - basis.eye[1]!
  const Z = z - basis.eye[2]!
  const cz = X * basis.fx + Y * basis.fy + Z * basis.fz
  const cx = X * basis.rx + Z * basis.rz
  const cy = X * basis.ux + Y * basis.uy + Z * basis.uz
  const scale = basis.ortho ? basis.f : basis.f / Math.max(0.03, cz)
  return {
    sx: basis.w * 0.5 + scale * cx,
    sy: basis.h * 0.5 - scale * cy,
    cx,
    cy,
    cz,
    scale,
  }
}

/** Project packed XYZ vertex positions into screen (x, y, cz) using either orthographicHeight or perspective fov. */
export function projectPoints(view: View3d, positions: Float32Array, out: Float32Array): Float32Array {
  const b = buildCameraBasis(view)
  const ex = b.eye[0]!
  const ey = b.eye[1]!
  const ez = b.eye[2]!
  const hw = 0.5 * b.w
  const hh = 0.5 * b.h
  const { ortho, f, fx, fy, fz, rx, rz, ux, uy, uz } = b
  for (let j = 0; j < positions.length; j += 3) {
    const x = positions[j]! - ex
    const y = positions[j + 1]! - ey
    const z = positions[j + 2]! - ez
    const cz = x * fx + y * fy + z * fz
    const inv = ortho ? f : f / Math.max(0.03, cz)
    out[j] = hw + (x * rx + z * rz) * inv
    out[j + 1] = hh - (x * ux + y * uy + z * uz) * inv
    out[j + 2] = cz
  }
  return out
}

function lerpClipVert(a: ClipVert, b: ClipVert, t: number, zNear: number): ClipVert {
  return {
    cx: a.cx + (b.cx - a.cx) * t,
    cy: a.cy + (b.cy - a.cy) * t,
    cz: zNear,
    wx: a.wx + (b.wx - a.wx) * t,
    wy: a.wy + (b.wy - a.wy) * t,
    wz: a.wz + (b.wz - a.wz) * t,
    nx: a.nx + (b.nx - a.nx) * t,
    ny: a.ny + (b.ny - a.ny) * t,
    nz: a.nz + (b.nz - a.nz) * t,
    u: a.u + (b.u - a.u) * t,
    v: a.v + (b.v - a.v) * t,
    idx: -1,
  }
}

/** Clip a camera-space triangle against the near plane cz >= zNear (default Z_NEAR = 0.05). */
export function clipTriangleNear(tri: readonly [ClipVert, ClipVert, ClipVert], zNear = Z_NEAR): ClipVert[] {
  const out: ClipVert[] = []
  for (let i = 0; i < 3; i++) {
    const a = tri[i]!
    const b = tri[(i + 1) % 3]!
    const aIn = a.cz >= zNear
    const bIn = b.cz >= zNear
    if (aIn) out.push(a)
    if (aIn !== bIn) {
      const denom = b.cz - a.cz
      const t = denom === 0 ? 0 : (zNear - a.cz) / denom
      out.push(lerpClipVert(a, b, t, zNear))
    }
  }
  return out
}
