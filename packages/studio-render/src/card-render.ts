import type { LitView } from './lighting.ts'
import { buildCameraBasis, clipTriangleNear, Z_NEAR, type ClipVert } from './projection.ts'

export interface HairCards {
  positions: Float32Array
  normals: Float32Array
  indices: Uint16Array
  uv: Float32Array
  texture: { width: number; height: number; data: Uint8Array }
}

export interface CardSurface {
  data: Uint8ClampedArray
  depth: Float32Array
  owner: Int32Array
}

/** Transform rest-pose HairCards positions and normals by the column-major 4x4 matrix at jointIdx * 16. */
export function transformCardMesh(
  rest: HairCards,
  palette: ArrayLike<number>,
  jointIdx: number,
  out?: HairCards,
): HairCards {
  const b = jointIdx * 16
  const m00 = palette[b]!
  const m10 = palette[b + 1]!
  const m20 = palette[b + 2]!
  const m01 = palette[b + 4]!
  const m11 = palette[b + 5]!
  const m21 = palette[b + 6]!
  const m02 = palette[b + 8]!
  const m12 = palette[b + 9]!
  const m22 = palette[b + 10]!
  const m03 = palette[b + 12]!
  const m13 = palette[b + 13]!
  const m23 = palette[b + 14]!

  const srcPos = rest.positions
  const srcNrm = rest.normals
  const dstPos = out && out.positions.length === srcPos.length ? out.positions : new Float32Array(srcPos.length)
  const dstNrm = out && out.normals.length === srcNrm.length ? out.normals : new Float32Array(srcNrm.length)

  for (let i = 0; i < srcPos.length; i += 3) {
    const x = srcPos[i]!
    const y = srcPos[i + 1]!
    const z = srcPos[i + 2]!
    dstPos[i] = m00 * x + m01 * y + m02 * z + m03
    dstPos[i + 1] = m10 * x + m11 * y + m12 * z + m13
    dstPos[i + 2] = m20 * x + m21 * y + m22 * z + m23

    const nx = srcNrm[i]!
    const ny = srcNrm[i + 1]!
    const nz = srcNrm[i + 2]!
    const ax = m00 * nx + m01 * ny + m02 * nz
    const ay = m10 * nx + m11 * ny + m12 * nz
    const az = m20 * nx + m21 * ny + m22 * nz
    const inv = 1 / (Math.hypot(ax, ay, az) || 1)
    dstNrm[i] = ax * inv
    dstNrm[i + 1] = ay * inv
    dstNrm[i + 2] = az * inv
  }

  if (out && out.positions === dstPos && out.normals === dstNrm) {
    out.indices = rest.indices
    out.uv = rest.uv
    out.texture = rest.texture
    return out
  }
  return {
    positions: dstPos,
    normals: dstNrm,
    indices: rest.indices,
    uv: rest.uv,
    texture: rest.texture,
  }
}

class Fragments {
  projected = new Float32Array(0)
  diffuse = new Float32Array(0)
  first = new Int32Array(0)
  covered = new Int32Array(0)
  pending = new Int32Array(0)
  next = new Int32Array(0)
  z = new Float32Array(0)
  rgba = new Uint32Array(0)
  count = 0
  pixels = 0

  prepare(n: number, k: number): void {
    if (this.first.length < n) {
      this.first = new Int32Array(n)
      this.covered = new Int32Array(n)
      this.pending = new Int32Array(n)
    }
    if (this.projected.length < k) {
      this.projected = new Float32Array(k)
      this.diffuse = new Float32Array(k / 3)
    }
    this.count = 0
    this.pixels = 0
  }

  // Reject tiny isolated wisps before writing depth. Retain fragments that
  // touch any figure pixel (matching ownerId), a contiguous lock, or viewport boundary.
  trim(owner: Int32Array, w: number, h: number, ownerId: number): void {
    if (this.pixels < 32) return
    const { first, pending, covered } = this
    for (let j = 0; j < this.pixels; j++) {
      const start = covered[j]!
      if (first[start]! <= 0 || owner[start] === ownerId) continue
      first[start] = -first[start]!
      pending[0] = start
      let count = 1
      let attached = false
      for (let a = 0; a < count; a++) {
        const i = pending[a]!
        if (i < w || i >= w * (h - 1) || i % w === 0 || i % w === w - 1) {
          attached = true
          continue
        }
        for (let q = i - w - 1; q <= i + w - 1; q += w) {
          for (let n = q; n <= q + 2; n++) {
            if (owner[n] === ownerId) {
              attached = true
              continue
            }
            if (first[n]! <= 0) continue
            pending[count++] = n
            first[n] = -first[n]!
          }
        }
      }
      if (!attached && count <= 12) {
        for (let a = 0; a < count; a++) first[pending[a]!] = 0
      }
    }
    let n = 0
    for (let j = 0; j < this.pixels; j++) {
      const i = covered[j]!
      if (!first[i]) continue
      first[i] = Math.abs(first[i]!)
      covered[n++] = i
    }
    this.pixels = n
  }

  grow(): void {
    const n = Math.max(4096, this.next.length * 2)
    const next = new Int32Array(n)
    const z = new Float32Array(n)
    const rgba = new Uint32Array(n)
    next.set(this.next)
    z.set(this.z)
    rgba.set(this.rgba)
    this.next = next
    this.z = z
    this.rgba = rgba
  }

  // Keep fragments in front-to-back order at each sample.
  put(pixel: number, z: number, color: number): void {
    let current = this.first[pixel]!
    let prev = 0
    while (current) {
      const gap = z - this.z[current]!
      if (Math.abs(gap) < 1e-6) return
      if (gap < 0) break
      if ((this.rgba[current]! >>> 24) === 255) return
      prev = current
      current = this.next[current]!
    }
    const j = ++this.count
    if (j >= this.next.length) this.grow()
    if (!this.first[pixel]) this.covered[this.pixels++] = pixel
    if (prev) this.next[prev] = j
    else this.first[pixel] = j
    this.z[j] = z
    this.rgba[j] = color
    this.next[j] = (color >>> 24) === 255 ? 0 : current
  }
}

const scratch = new WeakMap<HairCards, Fragments>()
const byte = (x: number) => Math.max(0, Math.min(255, Math.round(x)))

/**
 * Render double-sided curved alpha-cutout hair or lash cards with front-to-back
 * per-pixel fragment sorting in either orthographic or perspective cameras.
 */
export function drawHairCards(
  cards: HairCards,
  view: LitView & { rim?: number },
  surface: CardSurface,
  ownerId: number,
  palette: ((rgb: number) => number) | undefined = view.hairInk,
  material: 'hair' | 'eye' = 'hair',
): void {
  const basis = buildCameraBasis(view)
  const { w, h, ortho, f, eye, fx, fy, fz, rx, rz, ux, uy, uz } = basis
  const ex = eye[0]!
  const ey = eye[1]!
  const ez = eye[2]!
  const hw = 0.5 * w
  const hh = 0.5 * h

  const { depth, owner, data } = surface
  const { positions, normals, indices, uv, texture } = cards
  const { width: tw, height: th, data: tex } = texture

  let q = scratch.get(cards)
  if (!q) {
    q = new Fragments()
    scratch.set(cards, q)
  }
  q.prepare(w * h, positions.length)
  if (!indices.length) return

  const cam = q.projected
  const dotArr = q.diffuse
  const lv = view.light ?? [-0.48, 0.68, 0.56]
  const lLen = Math.hypot(lv[0]!, lv[1]!, lv[2]!) || 1
  const lx = lv[0]! / lLen
  const ly = lv[1]! / lLen
  const lz = lv[2]! / lLen

  for (let j = 0; j < positions.length; j += 3) {
    const X = positions[j]! - ex
    const Y = positions[j + 1]! - ey
    const Z = positions[j + 2]! - ez
    cam[j] = X * rx + Z * rz
    cam[j + 1] = X * ux + Y * uy + Z * uz
    cam[j + 2] = X * fx + Y * fy + Z * fz
    dotArr[j / 3] = lx * normals[j]! + ly * normals[j + 1]! + lz * normals[j + 2]!
  }

  const lamps = view.lamps

  function rasterSubTri(
    axc: number, ayc: number, azc: number, anx: number, any: number, anz: number, au: number, av: number, adot: number,
    bxc: number, byc: number, bzc: number, bnx: number, bny: number, bnz: number, bu: number, bv: number, bdot: number,
    cxc: number, cyc: number, czc: number, cnx: number, cny: number, cnz: number, cu: number, cv: number, cdot: number,
  ): void {
    const invZa = ortho ? 1 : 1 / azc
    const invZb = ortho ? 1 : 1 / bzc
    const invZc = ortho ? 1 : 1 / czc
    const x = hw + axc * f * invZa
    const y = hh - ayc * f * invZa
    const bx = hw + bxc * f * invZb
    const by = hh - byc * f * invZb
    const cx = hw + cxc * f * invZc
    const cy = hh - cyc * f * invZc

    const x0 = Math.max(0, Math.ceil(Math.min(x, bx, cx) - 0.5))
    const x1 = Math.min(w - 1, Math.floor(Math.max(x, bx, cx) - 0.5))
    const y0 = Math.max(0, Math.ceil(Math.min(y, by, cy) - 0.5))
    const y1 = Math.min(h - 1, Math.floor(Math.max(y, by, cy) - 0.5))
    if (x0 > x1 || y0 > y1) return

    const ex1 = bx - x
    const ey1 = by - y
    const fx1 = cx - x
    const fy1 = cy - y
    const det = ex1 * fy1 - ey1 * fx1
    if (Math.abs(det) < 1e-8) return
    const inv = 1 / det

    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - y
      const rowOffset = py * w
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - x
        const t = (dx * fy1 - dy * fx1) * inv
        const u = (dy * ex1 - dx * ey1) * inv
        const s = 1 - t - u
        if (t < -1e-6 || u < -1e-6 || s < -1e-6) continue

        let d: number
        let w0: number
        let w1: number
        let w2: number
        if (ortho) {
          d = s * azc + t * bzc + u * czc
          w0 = s
          w1 = t
          w2 = u
        } else {
          const invZ = s * invZa + t * invZb + u * invZc
          if (invZ <= 0) continue
          d = 1 / invZ
          w0 = s * invZa * d
          w1 = t * invZb * d
          w2 = u * invZc * d
        }

        const i = rowOffset + px
        if (d < 0.03 || d >= depth[i]!) continue

        const tx = Math.max(0, Math.min(tw - 1, Math.floor(tw * (w0 * au + w1 * bu + w2 * cu))))
        const ty = Math.max(0, Math.min(th - 1, Math.floor(th * (w0 * av + w1 * bv + w2 * cv))))
        const k = (ty * tw + tx) * 4
        const alpha = tex[k + 3]!
        if (alpha < 44) continue

        const n = w0 * adot + w1 * bdot + w2 * cdot
        if (lamps) {
          let nx = w0 * anx + w1 * bnx + w2 * cnx
          let ny = w0 * any + w1 * bny + w2 * cny
          let nz = w0 * anz + w1 * bnz + w2 * cnz
          const nLen = Math.hypot(nx, ny, nz) || 1
          nx /= nLen
          ny /= nLen
          nz /= nLen
          const rgb = lamps.shade(material, tex[k]!, tex[k + 1]!, tex[k + 2]!, nx, ny, nz, n)
          q!.put(i, d, ((alpha << 24) | rgb) >>> 0)
          continue
        }
        const light = n < -0.16 ? 0.6 : n < 0.18 ? 0.79 : n < 0.52 ? 1 : n < 0.78 ? 1.16 : 1.28
        const hi = n > 0.78 ? 10 : n > 0.52 ? 4 : 0
        const r = byte(tex[k]! * light + hi * 1.22)
        const g = byte(tex[k + 1]! * light + hi)
        const blue = byte(tex[k + 2]! * light + hi + (n < 0.18 ? 6 : 0))
        q!.put(i, d, ((alpha << 24) | (r << 16) | (g << 8) | blue) >>> 0)
      }
    }
  }

  function makeClipVert(vIdx: number): ClipVert {
    const j = vIdx * 3
    const k = vIdx * 2
    return {
      cx: cam[j]!,
      cy: cam[j + 1]!,
      cz: cam[j + 2]!,
      wx: positions[j]!,
      wy: positions[j + 1]!,
      wz: positions[j + 2]!,
      nx: normals[j]!,
      ny: normals[j + 1]!,
      nz: normals[j + 2]!,
      u: uv[k]!,
      v: uv[k + 1]!,
      idx: vIdx,
    }
  }

  for (let j = 0; j < indices.length; j += 3) {
    const a = indices[j]!
    const b = indices[j + 1]!
    const c = indices[j + 2]!
    const a3 = 3 * a
    const b3 = 3 * b
    const c3 = 3 * c
    const aza = cam[a3 + 2]!
    const bzb = cam[b3 + 2]!
    const czc = cam[c3 + 2]!

    if (!ortho && (aza <= Z_NEAR || bzb <= Z_NEAR || czc <= Z_NEAR)) {
      if (aza < Z_NEAR && bzb < Z_NEAR && czc < Z_NEAR) continue
      const poly = clipTriangleNear([makeClipVert(a), makeClipVert(b), makeClipVert(c)], Z_NEAR)
      for (let m = 1; m < poly.length - 1; m++) {
        const p0 = poly[0]!
        const p1 = poly[m]!
        const p2 = poly[m + 1]!
        const d0 = lx * p0.nx + ly * p0.ny + lz * p0.nz
        const d1 = lx * p1.nx + ly * p1.ny + lz * p1.nz
        const d2 = lx * p2.nx + ly * p2.ny + lz * p2.nz
        rasterSubTri(
          p0.cx, p0.cy, p0.cz, p0.nx, p0.ny, p0.nz, p0.u, p0.v, d0,
          p1.cx, p1.cy, p1.cz, p1.nx, p1.ny, p1.nz, p1.u, p1.v, d1,
          p2.cx, p2.cy, p2.cz, p2.nx, p2.ny, p2.nz, p2.u, p2.v, d2,
        )
      }
      continue
    }

    if (ortho && aza <= 0 && bzb <= 0 && czc <= 0) continue

    const a2 = 2 * a
    const b2 = 2 * b
    const c2 = 2 * c
    rasterSubTri(
      cam[a3]!, cam[a3 + 1]!, aza, normals[a3]!, normals[a3 + 1]!, normals[a3 + 2]!, uv[a2]!, uv[a2 + 1]!, dotArr[a]!,
      cam[b3]!, cam[b3 + 1]!, bzb, normals[b3]!, normals[b3 + 1]!, normals[b3 + 2]!, uv[b2]!, uv[b2 + 1]!, dotArr[b]!,
      cam[c3]!, cam[c3 + 1]!, czc, normals[c3]!, normals[c3 + 1]!, normals[c3 + 2]!, uv[c2]!, uv[c2 + 1]!, dotArr[c]!,
    )
  }

  q.trim(owner, w, h, ownerId)

  for (let j = 0; j < q.pixels; j++) {
    const i = q.covered[j]!
    const k = q.first[i]!
    depth[i] = q.z[k]!
    owner[i] = ownerId
  }

  const haze = view.haze ?? 0
  const bg = view.background
  const bgR = (bg >> 16) & 255
  const bgG = (bg >> 8) & 255
  const bgB = bg & 255

  for (let j = 0; j < q.pixels; j++) {
    const i = q.covered[j]!
    const p = 4 * i
    let r = 0
    let g = 0
    let b = 0
    let weight = 1
    for (let k = q.first[i]!; k && weight > 0.002; k = q.next[k]!) {
      const rgb = q.rgba[k]!
      const opacity = (rgb >>> 24) / 255
      const gain = weight * opacity
      r += gain * ((rgb >> 16) & 255)
      g += gain * ((rgb >> 8) & 255)
      b += gain * (rgb & 255)
      weight *= 1 - opacity
    }
    q.first[i] = 0

    const zVal = depth[i]!
    if (haze > 0 && zVal > 3) {
      const fog = Math.min(0.9, haze * (zVal - 3))
      const coverage = 1 - weight
      r = r * (1 - fog) + coverage * bgR * fog
      g = g * (1 - fog) + coverage * bgG * fog
      b = b * (1 - fog) + coverage * bgB * fog
    }

    const row = Math.floor(i / w)
    const col = i - row * w
    const far = zVal + Math.max(0.08, 0.08 * zVal)
    const border =
      view.outline !== undefined &&
      weight < 0.42 &&
      ((row > 0 && depth[i - w]! > far) ||
        (row < h - 1 && depth[i + w]! > far) ||
        (col > 0 && depth[i - 1]! > far) ||
        (col < w - 1 && depth[i + 1]! > far))

    let color = (byte(r + weight * data[p]!) << 16) | (byte(g + weight * data[p + 1]!) << 8) | byte(b + weight * data[p + 2]!)
    if (palette) {
      const ink = palette(color)
      color = lamps ? lamps.mixInk(color, ink) : ink
    }
    if (border && weight < 0.14) {
      const solid =
        (col === 0 || owner[i - 1] === ownerId) &&
        (row === h - 1 || owner[i + w] === ownerId) &&
        (row === 0 || owner[i - w] === ownerId)
      const openRight =
        col < w - 1 && (ownerId >= 1000 ? owner[i + 1]! < 1000 : owner[i + 1] === -1)
      if (solid && openRight) {
        color = view.rim ?? 0x4880b3
      } else if (
        ((col > 0 && owner[i - 1] === ownerId) || (col < w - 1 && owner[i + 1] === ownerId)) &&
        ((row > 0 && owner[i - w] === ownerId) || (row < h - 1 && owner[i + w] === ownerId))
      ) {
        color = view.outline!
      }
    }
    data[p] = (color >> 16) & 255
    data[p + 1] = (color >> 8) & 255
    data[p + 2] = color & 255
  }
}
