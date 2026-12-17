import type { View3d } from '@automataframework/splat/browser'
import type { Pose } from '@portable-scene/player'
import { buildCameraBasis, projectPoint } from './projection.ts'

export interface ShadowSurface {
  data: Uint8ClampedArray
  depth: Float32Array
  owner: Int32Array
}

let field = new Float32Array(0)

/**
 * Draw a soft multi-pool contact shadow on the horizontal ground plane y = groundY
 * by multiplying background/environment pixels (owner === -1) near the actor depth.
 */
export function drawActorShadow(
  view: View3d,
  pose: Pose,
  groundY: number,
  height: number,
  frame: ShadowSurface,
  options?: { darkness?: number },
): void {
  const pelvis = pose.joints.pelvis
  if (!pelvis || !(height > 0)) return

  const { width, height: hPx, eye, target } = view
  const eyeDist = Math.hypot(eye[0]! - target[0]!, eye[1]! - target[1]!, eye[2]! - target[2]!) || 1
  const slope = (eye[1]! - target[1]!) / eyeDist
  if (slope <= -0.18) return
  const exposure = Math.min(1, 1 + slope / 0.18)

  const basis = buildCameraBasis(view)
  const [px, pyWorld, pz] = pelvis
  const shadowCenterZ = projectPoint(basis, px, groundY, pz).cz
  if (shadowCenterZ < -1.1) return

  const size = width * hPx
  if (field.length < size) field = new Float32Array(size)
  else field.fill(0, 0, size)

  let left = width
  let right = 0
  let top = hPx
  let bottom = 0

  function pool(sx: number, sz: number, radius: number, softness: number, strength: number): void {
    if (strength < 0.001) return
    const pt = projectPoint(basis, sx, groundY, sz)
    if (pt.cz < 0.05) return
    const scale = basis.ortho ? basis.f : basis.f / Math.max(0.5, pt.cz)
    const rx = radius * scale
    const ry = Math.hypot(slope * rx, softness * scale)
    if (!(rx > 0 && ry > 0)) return
    const x0 = Math.max(0, Math.floor(pt.sx - rx))
    const x1 = Math.min(width, Math.ceil(pt.sx + rx))
    const y0 = Math.max(0, Math.floor(pt.sy - ry))
    const y1 = Math.min(hPx, Math.ceil(pt.sy + ry))
    if (x0 >= x1 || y0 >= y1) return
    left = Math.min(left, x0)
    right = Math.max(right, x1)
    top = Math.min(top, y0)
    bottom = Math.max(bottom, y1)
    for (let y = y0; y < y1; y++) {
      const row = 1 - ((y + 0.5 - pt.sy) / ry) ** 2
      if (row <= 0) continue
      const rowOff = y * width
      for (let x = x0; x < x1; x++) {
        const w = row - ((x + 0.5 - pt.sx) / rx) ** 2
        if (w > 0) field[rowOff + x] = field[rowOff + x]! + strength * w * w
      }
    }
  }

  const py = Math.max(0, pyWorld - groundY)
  pool(px + 0.13 * py, pz - 0.15 * py, height * 0.27, height * 0.028, 0.09)

  if (py < height * 0.25) {
    const neck = pose.joints.neck_01
    if (neck) {
      const ny = Math.max(0, neck[1] - groundY)
      for (let i = 0; i <= 6; i++) {
        const t = i / 6
        const s = 1 - t
        const lift = Math.max(0, (py * s + ny * t) / height - 0.08)
        pool(
          px * s + neck[0] * t,
          pz * s + neck[2] * t,
          height * 0.147,
          height * 0.019,
          0.21 / (1 + (lift / 0.052) ** 2),
        )
      }
    }
  }

  for (const side of ['l', 'r'] as const) {
    const elbow = pose.joints['elbow_' + side]
    const wrist = pose.joints['wrist_' + side]
    if (elbow && wrist) {
      const ey = Math.max(0, elbow[1] - groundY)
      const wy = Math.max(0, wrist[1] - groundY)
      for (let i = 0; i <= 4; i++) {
        const t = i / 4
        const s = 1 - t
        const lift = (s * ey + t * wy) / height
        pool(
          s * elbow[0] + t * wrist[0],
          s * elbow[2] + t * wrist[2],
          height * 0.061,
          height * 0.012,
          0.095 / (1 + (lift / 0.055) ** 2),
        )
      }
    }
    if (pose.joints['burst_' + side]) continue
    const foot = pose.joints['foot_' + side]
    const calf = pose.joints['calf_' + side]
    if (foot && calf) {
      const fy = Math.max(0, foot[1] - groundY)
      const ky = Math.max(0, calf[1] - groundY)
      const a = (foot[0] + calf[0]) * 0.5
      const b = (fy + ky) * 0.5
      const c = (foot[2] + calf[2]) * 0.5
      pool(
        a + 0.13 * b,
        c - 0.15 * b,
        height * 0.17,
        height * 0.021,
        0.087 / (1 + (b / height / 0.31) ** 2),
      )
      pool((a + px) * 0.5 + 0.1 * py, (c + pz) * 0.5 - 0.12 * py, height * 0.21, height * 0.025, 0.058)
    }

    const contact = pose.feet?.[side]
    if (contact) {
      const [fx, fyWorld, fz] = contact.point
      const sy = Math.max(0, fyWorld - groundY)
      const lift = Math.max(0, sy / height - 0.004)
      const near = 1 / (1 + (lift / 0.024) ** 2)
      const dirX = Math.sin(contact.yaw)
      const dirZ = Math.cos(contact.yaw)
      for (const offset of [-0.03, 0.015, 0.055]) {
        const sx = fx + dirX * offset * height
        const sz = fz + dirZ * offset * height
        pool(
          sx + 0.13 * sy,
          sz - 0.15 * sy,
          height * (0.082 + lift * 0.25),
          height * 0.018,
          0.042 / (1 + (lift / 0.075) ** 2),
        )
        pool(sx, sz, height * 0.062, height * 0.011, 0.145 * near)
      }
    } else if (foot) {
      const sy = Math.max(0, foot[1] - groundY - height * 0.045)
      const lift = Math.max(0, sy / height - 0.004)
      const near = 1 / (1 + (lift / 0.024) ** 2)
      pool(
        foot[0] + 0.13 * sy,
        foot[2] - 0.15 * sy,
        height * (0.103 + lift * 0.32),
        height * 0.021,
        0.06 / (1 + (lift / 0.075) ** 2),
      )
      pool(foot[0], foot[2], height * 0.072, height * 0.013, 0.22 * near)
    }
  }

  if (left >= right || top >= bottom) return

  const darkness = options?.darkness ?? 0.34
  const { data, depth, owner } = frame
  for (let y = top; y < bottom; y++) {
    const rowOff = y * width
    for (let x = left; x < right; x++) {
      const k = rowOff + x
      const weight = field[k]! * exposure
      if (weight < 0.022 || owner[k] !== -1) continue
      if (Math.abs(depth[k]! - shadowCenterZ) >= 1.1) continue
      const factor = 1 - Math.max(0, Math.min(1, weight)) * darkness
      const p = k * 4
      data[p] = Math.round(data[p]! * factor)
      data[p + 1] = Math.round(data[p + 1]! * factor)
      data[p + 2] = Math.round(data[p + 2]! * factor)
    }
  }
}
