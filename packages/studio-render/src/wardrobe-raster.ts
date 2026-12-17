import type { Cloud } from '@portable-scene/player'
import type { LitView } from './lighting.ts'
import { buildCameraBasis, clipTriangleNear, Z_NEAR, type ClipVert } from './projection.ts'
import { shade, type Finish } from './textiles.ts'

export interface WardrobePatch {
  name: string
  finish: Finish
  uv: Float32Array
  indices: Uint32Array
  nu: number
  nv: number
  flip: boolean
  opacity: number
}

export interface RasterFrame {
  data: Uint8ClampedArray
  depth: Float32Array
  owner: Int32Array
}

/** Compute smooth finite-difference vertex normals across grid patches (matching assemble.ts normals()). */
export function computePatchNormals(
  patches: readonly WardrobePatch[],
  { positions: p, normals: n }: { positions: Float32Array; normals: Float32Array },
): Float32Array {
  n.fill(0)
  for (const { nu, nv, indices, flip } of patches) {
    const stride = nu + 1
    for (let y = 0; y <= nv; y++) {
      for (let x = 0; x <= nu; x++) {
        const k = y * stride + x
        const i = 3 * indices[k]!
        const a = 3 * indices[x ? k - 1 : k]!
        const b = 3 * indices[x < nu ? k + 1 : k]!
        const c = 3 * indices[y ? k - stride : k]!
        const d = 3 * indices[y < nv ? k + stride : k]!
        const u = p[b]! - p[a]!
        const v = p[b + 1]! - p[a + 1]!
        const w = p[b + 2]! - p[a + 2]!
        const s = p[d]! - p[c]!
        const t = p[d + 1]! - p[c + 1]!
        const r = p[d + 2]! - p[c + 2]!
        const X = v * r - w * t
        const Y = w * s - u * r
        const Z = u * t - v * s
        const factor = (flip ? -1 : 1) / (Math.sqrt(X * X + Y * Y + Z * Z) || 1)
        n[i] = n[i]! + X * factor
        n[i + 1] = n[i + 1]! + Y * factor
        n[i + 2] = n[i + 2]! + Z * factor
      }
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const factor = 1 / (Math.sqrt(n[i]! * n[i]! + n[i + 1]! * n[i + 1]! + n[i + 2]! * n[i + 2]!) || 1)
    n[i] = n[i]! * factor
    n[i + 1] = n[i + 1]! * factor
    n[i + 2] = n[i + 2]! * factor
  }
  return n
}

let camScratch = new Float32Array(0)

/**
 * Rasterize opaque (transparent = false) or translucent (transparent = true) wardrobe
 * patch triangles under either orthographic or perspective cameras with near-plane clipping
 * and perspective-correct attribute interpolation.
 */
export function renderWardrobeTriangles(
  view: LitView,
  patches: readonly WardrobePatch[],
  posed: Cloud,
  frame: RasterFrame,
  ownerId: number,
  transparent = false,
): void {
  const basis = buildCameraBasis(view)
  const { w, h, ortho, f, eye, fx, fy, fz, rx, rz, ux, uy, uz } = basis
  const ex = eye[0]!
  const ey = eye[1]!
  const ez = eye[2]!
  const hw = 0.5 * w
  const hh = 0.5 * h

  const lv = view.light ?? [-0.48, 0.68, 0.56]
  const lLen = Math.hypot(lv[0]!, lv[1]!, lv[2]!) || 1
  const lx = lv[0]! / lLen
  const ly = lv[1]! / lLen
  const lz = lv[2]! / lLen

  const haze = view.haze ?? 0
  const bg = view.background
  const bgR = (bg >> 16) & 255
  const bgG = (bg >> 8) & 255
  const bgB = bg & 255

  const { positions: pos, normals: nrm, colors } = posed
  if (camScratch.length < pos.length) {
    camScratch = new Float32Array(pos.length)
  }
  const cam = camScratch
  for (let j = 0; j < pos.length; j += 3) {
    const X = pos[j]! - ex
    const Y = pos[j + 1]! - ey
    const Z = pos[j + 2]! - ez
    cam[j] = X * rx + Z * rz
    cam[j + 1] = X * ux + Y * uy + Z * uz
    cam[j + 2] = X * fx + Y * fy + Z * fz
  }

  const { data, depth, owner } = frame
  const lamps = view.lamps

  function rasterSubTri(
    finish: Finish,
    opacity: number,
    axc: number, ayc: number, azc: number, awx: number, awy: number, awz: number, anx: number, any: number, anz: number, au: number, av: number,
    bxc: number, byc: number, bzc: number, bwx: number, bwy: number, bwz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
    cxc: number, cyc: number, czc: number, cwx: number, cwy: number, cwz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number,
  ): void {
    const invZa = ortho ? 1 : 1 / azc
    const invZb = ortho ? 1 : 1 / bzc
    const invZc = ortho ? 1 : 1 / czc
    const ax = hw + axc * f * invZa
    const ay = hh - ayc * f * invZa
    const bx = hw + bxc * f * invZb
    const by = hh - byc * f * invZb
    const cx = hw + cxc * f * invZc
    const cy = hh - cyc * f * invZc

    const dx1 = bx - ax
    const dy1 = by - ay
    const dx2 = cx - ax
    const dy2 = cy - ay
    const det = dx1 * dy2 - dy1 * dx2
    if (Math.abs(det) < 1e-9) return

    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5))
    const x1 = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx) - 0.5))
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5))
    const y1 = Math.min(h - 1, Math.floor(Math.max(ay, by, cy) - 0.5))
    if (x1 < x0 || y1 < y0) return

    const invDet = 1 / det
    const invOp = 1 - opacity

    for (let row = y0; row <= y1; row++) {
      const py = row + 0.5 - ay
      const rowOffset = row * w
      for (let col = x0; col <= x1; col++) {
        const px = col + 0.5 - ax
        const b1 = (px * dy2 - py * dx2) * invDet
        const b2 = (py * dx1 - px * dy1) * invDet
        const b0 = 1 - b1 - b2
        if (b1 < -1e-7 || b2 < -1e-7 || b0 < -1e-7) continue

        let z: number
        let t0: number
        let t1: number
        let t2: number
        if (ortho) {
          z = azc * b0 + bzc * b1 + czc * b2
          t0 = b0
          t1 = b1
          t2 = b2
        } else {
          const invZ = b0 * invZa + b1 * invZb + b2 * invZc
          if (invZ <= 0) continue
          z = 1 / invZ
          t0 = b0 * invZa * z
          t1 = b1 * invZb * z
          t2 = b2 * invZc * z
        }

        const q = rowOffset + col
        if (z <= 0.03 || z >= depth[q]!) continue

        const U = au * t0 + bu * t1 + cu * t2
        const V = av * t0 + bv * t1 + cv * t2
        let nx = anx * t0 + bnx * t1 + cnx * t2
        let ny = any * t0 + bny * t1 + cny * t2
        let nz = anz * t0 + bnz * t1 + cnz * t2
        const nLen = Math.hypot(nx, ny, nz) || 1
        nx /= nLen
        ny /= nLen
        nz /= nLen

        let cosine: number
        if (ortho) {
          cosine = Math.abs(nx * -fx + ny * -fy + nz * -fz)
        } else {
          const wx = awx * t0 + bwx * t1 + cwx * t2
          const wy = awy * t0 + bwy * t1 + cwy * t2
          const wz = awz * t0 + bwz * t1 + cwz * t2
          const vx = ex - wx
          const vy = ey - wy
          const vz = ez - wz
          const vLen = Math.hypot(vx, vy, vz) || 1
          cosine = Math.abs(nx * vx + ny * vy + nz * vz) / vLen
        }
        const pixelM = (ortho ? 1 / f : z / f) / Math.max(0.18, cosine)
        const dye = shade(finish, U, V, nx, ny, nz, pixelM)
        const key = nx * lx + ny * ly + nz * lz

        let r: number
        let g: number
        let b: number
        if (lamps) {
          const rgb = lamps.shade('cloth', (dye >> 16) & 255, (dye >> 8) & 255, dye & 255, nx, ny, nz, key)
          r = (rgb >> 16) & 255
          g = (rgb >> 8) & 255
          b = rgb & 255
        } else {
          const light = 0.82 + 0.35 * key + 0.12 * Math.max(0, key)
          const glint = Math.max(0, key - 0.68) * 36
          r = ((dye >> 16) & 255) * light + glint
          g = ((dye >> 8) & 255) * light + glint
          b = (dye & 255) * light + glint + Math.max(0, -key) * 6
        }

        if (haze > 0 && z > 3) {
          const fog = Math.min(0.9, haze * (z - 3))
          r = r * (1 - fog) + bgR * fog
          g = g * (1 - fog) + bgG * fog
          b = b * (1 - fog) + bgB * fog
        }

        const d = q * 4
        if (opacity === 1) {
          depth[q] = z
          owner[q] = ownerId
          data[d] = r
          data[d + 1] = g
          data[d + 2] = b
          data[d + 3] = 255
        } else {
          data[d] = invOp * data[d]! + opacity * r
          data[d + 1] = invOp * data[d + 1]! + opacity * g
          data[d + 2] = invOp * data[d + 2]! + opacity * b
        }
      }
    }
  }

  function makeClipVert(vid: number, patchVertIdx: number, uv: Float32Array): ClipVert {
    const j = vid * 3
    const k = patchVertIdx * 2
    return {
      cx: cam[j]!,
      cy: cam[j + 1]!,
      cz: cam[j + 2]!,
      wx: pos[j]!,
      wy: pos[j + 1]!,
      wz: pos[j + 2]!,
      nx: nrm[j]!,
      ny: nrm[j + 1]!,
      nz: nrm[j + 2]!,
      u: uv[k]!,
      v: uv[k + 1]!,
      idx: vid,
    }
  }

  for (let index = 0; index < patches.length; index++) {
    const patch = patches[index]!
    const { indices: id, uv, nu, nv, opacity, finish } = patch
    if ((opacity < 1) !== transparent || !opacity) continue

    function triangle(i: number, j: number, k: number): void {
      const vi = id[i]!
      const vj = id[j]!
      const vk = id[k]!
      if (!colors[4 * vi + 3] || !colors[4 * vj + 3] || !colors[4 * vk + 3]) return

      const a = vi * 3
      const b = vj * 3
      const c = vk * 3
      const aza = cam[a + 2]!
      const bzb = cam[b + 2]!
      const czc = cam[c + 2]!

      if (!ortho && (aza <= Z_NEAR || bzb <= Z_NEAR || czc <= Z_NEAR)) {
        if (aza < Z_NEAR && bzb < Z_NEAR && czc < Z_NEAR) return
        const poly = clipTriangleNear(
          [makeClipVert(vi, i, uv), makeClipVert(vj, j, uv), makeClipVert(vk, k, uv)],
          Z_NEAR,
        )
        for (let m = 1; m < poly.length - 1; m++) {
          const p0 = poly[0]!
          const p1 = poly[m]!
          const p2 = poly[m + 1]!
          rasterSubTri(
            finish,
            opacity,
            p0.cx, p0.cy, p0.cz, p0.wx, p0.wy, p0.wz, p0.nx, p0.ny, p0.nz, p0.u, p0.v,
            p1.cx, p1.cy, p1.cz, p1.wx, p1.wy, p1.wz, p1.nx, p1.ny, p1.nz, p1.u, p1.v,
            p2.cx, p2.cy, p2.cz, p2.wx, p2.wy, p2.wz, p2.nx, p2.ny, p2.nz, p2.u, p2.v,
          )
        }
        return
      }

      if (ortho && aza <= 0 && bzb <= 0 && czc <= 0) return

      rasterSubTri(
        finish,
        opacity,
        cam[a]!, cam[a + 1]!, aza, pos[a]!, pos[a + 1]!, pos[a + 2]!, nrm[a]!, nrm[a + 1]!, nrm[a + 2]!, uv[2 * i]!, uv[2 * i + 1]!,
        cam[b]!, cam[b + 1]!, bzb, pos[b]!, pos[b + 1]!, pos[b + 2]!, nrm[b]!, nrm[b + 1]!, nrm[b + 2]!, uv[2 * j]!, uv[2 * j + 1]!,
        cam[c]!, cam[c + 1]!, czc, pos[c]!, pos[c + 1]!, pos[c + 2]!, nrm[c]!, nrm[c + 1]!, nrm[c + 2]!, uv[2 * k]!, uv[2 * k + 1]!,
      )
    }

    for (let y = 0; y < nv; y++) {
      for (let x = 0; x < nu; x++) {
        const i = y * (nu + 1) + x
        const b = i + nu + 1
        triangle(i, i + 1, b)
        triangle(b, i + 1, b + 1)
      }
    }
  }
}
