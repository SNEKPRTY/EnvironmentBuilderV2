import type { AnatomyMeshGroup, AnatomyPack, AnatomyPartRecord, SignLabelSpec, SolidFinish } from './mesh-codec.ts'

export type Vec3 = [number, number, number]
type Vec3Like = readonly [number, number, number]
type Vec2Like = readonly [number, number]
type BoundsLike = readonly [number, number, number, number, number, number]

export interface StyleSpec {
  sector: string
  layer: number
  role?: 'outside' | 'inside'
  finish: SolidFinish
  tint: number
  opacity?: number
  emissive?: number
  pieceId?: string
  id?: string
  label?: SignLabelSpec
}

export interface PartMeta {
  name: string
  assembly: string
  sector?: string
  pieceId?: string
  contact?: AnatomyPartRecord['contact']
  expectedY?: number
  expectedZ?: number
}

interface GroupBucket {
  id: string
  sector: string
  layer: number
  role: 'outside' | 'inside'
  finish: SolidFinish
  tint: number
  opacity: number
  emissive: number
  pieceId?: string
  label?: SignLabelSpec
  positions: number[]
  normals: number[]
  uvs: number[]
  partIds: number[]
  indices: number[]
}

const EPS = 1e-8
const SHARP_COS = Math.cos((35 * Math.PI) / 180)

/** Adaptive circumferential segment count matching target block polygon budget (~30k-65k tris). */
export function segmentsFor(radius: number, maxSegs = 20): number {
  const r = Math.abs(radius)
  const cap = Math.max(3, Math.floor(maxSegs))
  const raw = r <= 0.04 ? 8 : r <= 0.15 ? 12 : r <= 0.35 ? 16 : 20
  return Math.min(cap, raw)
}

function add(a: Vec3Like, b: Vec3Like): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function sub(a: Vec3Like, b: Vec3Like): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scale(a: Vec3Like, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}

function dot(a: Vec3Like, b: Vec3Like): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a: Vec3Like, b: Vec3Like): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function len(a: Vec3Like): number {
  return Math.hypot(a[0], a[1], a[2])
}

function unit(a: Vec3Like): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2])
  if (l <= 1e-12) return [0, 1, 0]
  return [a[0] / l, a[1] / l, a[2] / l]
}

function triCross(a: Vec3Like, b: Vec3Like, c: Vec3Like): Vec3 {
  return cross(sub(b, a), sub(c, a))
}

function axisBasis(axis: 'x' | 'y' | 'z'): { u: Vec3; v: Vec3; w: Vec3 } {
  if (axis === 'x') return { u: [0, 1, 0], v: [0, 0, 1], w: [1, 0, 0] }
  if (axis === 'y') return { u: [0, 0, 1], v: [1, 0, 0], w: [0, 1, 0] }
  return { u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }
}

function worldUV(p: Vec3Like, n: Vec3Like): [number, number] {
  const ax = Math.abs(n[0])
  const ay = Math.abs(n[1])
  const az = Math.abs(n[2])
  if (ay >= ax && ay >= az) return [p[0], p[2]]
  if (az >= ax) return [p[0], p[1]]
  return [p[2], p[1]]
}

function parallelTransport(uPrev: Vec3Like, tPrev: Vec3Like, tNext: Vec3Like): Vec3 {
  const b = cross(tPrev, tNext)
  const sinA = len(b)
  const cosA = Math.max(-1, Math.min(1, dot(tPrev, tNext)))
  let uNext: Vec3
  if (sinA > 1e-6) {
    const ax = scale(b, 1 / sinA)
    const d = dot(ax, uPrev)
    const c = cross(ax, uPrev)
    uNext = [
      uPrev[0] * cosA + c[0] * sinA + ax[0] * d * (1 - cosA),
      uPrev[1] * cosA + c[1] * sinA + ax[1] * d * (1 - cosA),
      uPrev[2] * cosA + c[2] * sinA + ax[2] * d * (1 - cosA),
    ]
  } else {
    uNext = [uPrev[0], uPrev[1], uPrev[2]]
  }
  const proj = dot(uNext, tNext)
  const ortho = sub(uNext, scale(tNext, proj))
  if (len(ortho) <= 1e-6) {
    const ref: Vec3 = Math.abs(tNext[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
    return unit(cross(tNext, ref))
  }
  return unit(ortho)
}

function cross2d(a: Vec2Like, b: Vec2Like, c: Vec2Like): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function pointInTri2d(p: Vec2Like, a: Vec2Like, b: Vec2Like, c: Vec2Like): boolean {
  return (
    cross2d(a, b, p) >= -1e-10 &&
    cross2d(b, c, p) >= -1e-10 &&
    cross2d(c, a, p) >= -1e-10
  )
}

function earClip2d(pts: Vec2Like[]): [number, number, number][] {
  const n = pts.length
  if (n < 3) return []
  const active: number[] = []
  for (let i = 0; i < n; i++) active.push(i)
  const tris: [number, number, number][] = []
  let guard = n * n * 2

  while (active.length > 3 && guard-- > 0) {
    let clipped = false
    for (let pass = 0; pass < 2 && !clipped; pass++) {
      const tol = pass === 0 ? 1e-10 : -1e-10
      for (let i = 0; i < active.length; i++) {
        const prev = active[(i + active.length - 1) % active.length]!
        const curr = active[i]!
        const next = active[(i + 1) % active.length]!
        const a = pts[prev]!
        const b = pts[curr]!
        const c = pts[next]!
        const area2 = cross2d(a, b, c)
        if (area2 <= tol) continue
        let contains = false
        if (area2 > 1e-10) {
          for (let j = 0; j < active.length; j++) {
            const idx = active[j]!
            if (idx === prev || idx === curr || idx === next) continue
            if (pointInTri2d(pts[idx]!, a, b, c)) {
              contains = true
              break
            }
          }
        }
        if (contains) continue
        if (area2 > 1e-10) tris.push([prev, curr, next])
        active.splice(i, 1)
        clipped = true
        break
      }
    }
    if (!clipped) break
  }

  if (active.length === 3) {
    const [a, b, c] = active as [number, number, number]
    if (cross2d(pts[a]!, pts[b]!, pts[c]!) > 1e-10) {
      tris.push([a, b, c])
    }
  }
  return tris
}

/**
 * Stateful triangle-mesh builder for crafted architectural and mechanical solids.
 * Guarantees outward CCW winding matching unit normals and tight grouped buffers.
 */
export class AnatomyBuilder {
  private readonly groups = new Map<string, GroupBucket>()
  private readonly parts: AnatomyPartRecord[] = []
  private readonly boundsStack: [number, number, number, number, number, number][] = []
  private partIdSeq = 0
  private signGroupSeq = 0

  /** Allocate the next `partId` safely wrapped within `[1..65534]` for `Uint16Array`. */
  nextPartId(): number {
    this.partIdSeq = (this.partIdSeq % 65534) + 1
    return this.partIdSeq
  }

  private getBucket(style: StyleSpec): GroupBucket {
    const role = style.role ?? 'outside'
    const opacity = style.opacity ?? 1
    const emissive = style.emissive ?? 0
    const pieceId = style.pieceId
    const label = style.label

    let id = style.id
    if (id === undefined) {
      const tintHex = (style.tint >>> 0).toString(16).padStart(6, '0')
      const tokens = [style.sector, String(style.layer), role, style.finish, tintHex]
      if (opacity !== 1) tokens.push(`o${opacity.toFixed(3)}`)
      if (emissive !== 0) tokens.push(`e${emissive.toFixed(3)}`)
      if (pieceId !== undefined) tokens.push(`p:${pieceId}`)
      if (label !== undefined) {
        tokens.push(`sign-${++this.signGroupSeq}`)
      }
      id = tokens.join(':')
    }

    const key = JSON.stringify([
      id,
      style.sector,
      style.layer,
      role,
      style.finish,
      style.tint,
      opacity,
      emissive,
      pieceId ?? null,
      label ? [label.text, label.fg] : null,
    ])

    let bucket = this.groups.get(key)
    if (!bucket) {
      bucket = {
        id,
        sector: style.sector,
        layer: style.layer,
        role,
        finish: style.finish,
        tint: style.tint,
        opacity,
        emissive,
        ...(pieceId !== undefined ? { pieceId } : {}),
        ...(label !== undefined ? { label: { text: label.text, fg: label.fg } } : {}),
        positions: [],
        normals: [],
        uvs: [],
        partIds: [],
        indices: [],
      }
      this.groups.set(key, bucket)
    }
    return bucket
  }

  private pushVertex(
    bucket: GroupBucket,
    p: Vec3Like,
    n: Vec3Like,
    uv: Vec2Like,
    partId: number,
  ): number {
    const idx = bucket.positions.length / 3
    bucket.positions.push(p[0], p[1], p[2])
    bucket.normals.push(n[0], n[1], n[2])
    bucket.uvs.push(uv[0], uv[1])
    bucket.partIds.push(partId)

    for (const b of this.boundsStack) {
      if (p[0] < b[0]) b[0] = p[0]
      if (p[1] < b[1]) b[1] = p[1]
      if (p[2] < b[2]) b[2] = p[2]
      if (p[0] > b[3]) b[3] = p[0]
      if (p[1] > b[4]) b[4] = p[1]
      if (p[2] > b[5]) b[5] = p[2]
    }
    return idx
  }

  private emitTriVertices(
    bucket: GroupBucket,
    a: Vec3Like,
    b: Vec3Like,
    c: Vec3Like,
    na: Vec3Like,
    nb: Vec3Like,
    nc: Vec3Like,
    uva: Vec2Like,
    uvb: Vec2Like,
    uvc: Vec2Like,
    partId: number,
  ): void {
    const cr = triCross(a, b, c)
    if (len(cr) <= 1e-12) return
    const nAvg = add(add(na, nb), nc)
    if (dot(cr, nAvg) < 0) {
      const ia = this.pushVertex(bucket, a, na, uva, partId)
      const ic = this.pushVertex(bucket, c, nc, uvc, partId)
      const ib = this.pushVertex(bucket, b, nb, uvb, partId)
      bucket.indices.push(ia, ic, ib)
    } else {
      const ia = this.pushVertex(bucket, a, na, uva, partId)
      const ib = this.pushVertex(bucket, b, nb, uvb, partId)
      const ic = this.pushVertex(bucket, c, nc, uvc, partId)
      bucket.indices.push(ia, ib, ic)
    }
  }

  private emitFlatTri(
    bucket: GroupBucket,
    a: Vec3Like,
    b: Vec3Like,
    c: Vec3Like,
    normal: Vec3Like,
    partId: number,
    uvs?: [Vec2Like, Vec2Like, Vec2Like],
  ): void {
    const n = unit(normal)
    const cr = triCross(a, b, c)
    if (len(cr) <= 1e-12) return
    const ua = uvs ? uvs[0] : worldUV(a, n)
    const ub = uvs ? uvs[1] : worldUV(b, n)
    const uc = uvs ? uvs[2] : worldUV(c, n)
    if (dot(cr, n) < 0) {
      const ia = this.pushVertex(bucket, a, n, ua, partId)
      const ic = this.pushVertex(bucket, c, n, uc, partId)
      const ib = this.pushVertex(bucket, b, n, ub, partId)
      bucket.indices.push(ia, ic, ib)
    } else {
      const ia = this.pushVertex(bucket, a, n, ua, partId)
      const ib = this.pushVertex(bucket, b, n, ub, partId)
      const ic = this.pushVertex(bucket, c, n, uc, partId)
      bucket.indices.push(ia, ib, ic)
    }
  }

  private emitFlatQuad(
    bucket: GroupBucket,
    a: Vec3Like,
    b: Vec3Like,
    c: Vec3Like,
    d: Vec3Like,
    normal: Vec3Like,
    partId: number,
    uvs?: [Vec2Like, Vec2Like, Vec2Like, Vec2Like],
  ): void {
    const n = unit(normal)
    const ua = uvs ? uvs[0] : worldUV(a, n)
    const ub = uvs ? uvs[1] : worldUV(b, n)
    const uc = uvs ? uvs[2] : worldUV(c, n)
    const ud = uvs ? uvs[3] : worldUV(d, n)

    let flip = false
    const c1 = triCross(a, b, c)
    const c2 = triCross(a, c, d)
    if (len(c1) > 1e-12) {
      flip = dot(c1, n) < 0
    } else if (len(c2) > 1e-12) {
      flip = dot(c2, n) < 0
    }

    const i0 = this.pushVertex(bucket, a, n, ua, partId)
    const i1 = this.pushVertex(bucket, b, n, ub, partId)
    const i2 = this.pushVertex(bucket, c, n, uc, partId)
    const i3 = this.pushVertex(bucket, d, n, ud, partId)

    const valid1 = len(c1) > 1e-12
    const valid2 = len(c2) > 1e-12
    if (flip) {
      if (valid1) bucket.indices.push(i0, i2, i1)
      if (valid2) bucket.indices.push(i0, i3, i2)
    } else {
      if (valid1) bucket.indices.push(i0, i1, i2)
      if (valid2) bucket.indices.push(i0, i2, i3)
    }
  }

  private emitIndexedTri(
    bucket: GroupBucket,
    i0: number,
    i1: number,
    i2: number,
  ): void {
    const p = bucket.positions
    const n = bucket.normals
    const a: Vec3 = [p[i0 * 3]!, p[i0 * 3 + 1]!, p[i0 * 3 + 2]!]
    const b: Vec3 = [p[i1 * 3]!, p[i1 * 3 + 1]!, p[i1 * 3 + 2]!]
    const c: Vec3 = [p[i2 * 3]!, p[i2 * 3 + 1]!, p[i2 * 3 + 2]!]
    const cr = triCross(a, b, c)
    if (len(cr) <= 1e-12) return
    const nAvg: Vec3 = [
      n[i0 * 3]! + n[i1 * 3]! + n[i2 * 3]!,
      n[i0 * 3 + 1]! + n[i1 * 3 + 1]! + n[i2 * 3 + 1]!,
      n[i0 * 3 + 2]! + n[i1 * 3 + 2]! + n[i2 * 3 + 2]!,
    ]
    if (dot(cr, nAvg) < 0) {
      bucket.indices.push(i0, i2, i1)
    } else {
      bucket.indices.push(i0, i1, i2)
    }
  }

  private withRecord(record: PartMeta | undefined, style: StyleSpec, build: () => void): this {
    if (!record) {
      build()
      return this
    }
    const bounds: [number, number, number, number, number, number] = [
      Infinity,
      Infinity,
      Infinity,
      -Infinity,
      -Infinity,
      -Infinity,
    ]
    this.boundsStack.push(bounds)
    try {
      build()
    } finally {
      this.boundsStack.pop()
    }
    if (bounds.every(Number.isFinite)) {
      const pieceId = record.pieceId ?? style.pieceId
      this.recordPart({
        name: record.name,
        assembly: record.assembly,
        sector: record.sector ?? style.sector,
        ...(pieceId !== undefined ? { pieceId } : {}),
        bounds,
        ...(record.contact !== undefined ? { contact: record.contact } : {}),
        ...(record.expectedY !== undefined ? { expectedY: record.expectedY } : {}),
        ...(record.expectedZ !== undefined ? { expectedZ: record.expectedZ } : {}),
      })
    }
    return this
  }

  /** Axis-aligned solid box `[x0, y0, z0, x1, y1, z1]` with outward sharp normals and world-metre UVs. */
  box(bounds: BoundsLike, style: StyleSpec, record?: PartMeta): this {
    return this.withRecord(record, style, () => {
      const x0 = Math.min(bounds[0], bounds[3])
      const x1 = Math.max(bounds[0], bounds[3])
      const y0 = Math.min(bounds[1], bounds[4])
      const y1 = Math.max(bounds[1], bounds[4])
      const z0 = Math.min(bounds[2], bounds[5])
      const z1 = Math.max(bounds[2], bounds[5])
      if (x1 - x0 <= EPS || y1 - y0 <= EPS || z1 - z0 <= EPS) return

      const bucket = this.getBucket(style)
      const partId = this.nextPartId()

      // +X / -X
      this.emitFlatQuad(bucket, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], partId)
      this.emitFlatQuad(bucket, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], partId)
      // +Y / -Y
      this.emitFlatQuad(bucket, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], partId)
      this.emitFlatQuad(bucket, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], partId)
      // +Z / -Z
      this.emitFlatQuad(bucket, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], partId)
      this.emitFlatQuad(bucket, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], partId)
    })
  }

  /** Full 26-face chamfered box: 6 flat recessed core faces + 12 edge chamfers + 8 corner bevel tris. */
  beveledBox(bounds: BoundsLike, bevel: number, style: StyleSpec, record?: PartMeta): this {
    return this.withRecord(record, style, () => {
      const x0 = Math.min(bounds[0], bounds[3])
      const x1 = Math.max(bounds[0], bounds[3])
      const y0 = Math.min(bounds[1], bounds[4])
      const y1 = Math.max(bounds[1], bounds[4])
      const z0 = Math.min(bounds[2], bounds[5])
      const z1 = Math.max(bounds[2], bounds[5])
      const dx = x1 - x0
      const dy = y1 - y0
      const dz = z1 - z0
      if (dx <= EPS || dy <= EPS || dz <= EPS) return

      const b = Math.min(Math.max(0, bevel), dx * 0.45, dy * 0.45, dz * 0.45)
      if (b <= 1e-5) {
        this.box([x0, y0, z0, x1, y1, z1], style)
        return
      }

      const ix0 = x0 + b
      const ix1 = x1 - b
      const iy0 = y0 + b
      const iy1 = y1 - b
      const iz0 = z0 + b
      const iz1 = z1 - b

      const bucket = this.getBucket(style)
      const partId = this.nextPartId()

      // 6 recessed core faces
      this.emitFlatQuad(bucket, [x1, iy0, iz1], [x1, iy0, iz0], [x1, iy1, iz0], [x1, iy1, iz1], [1, 0, 0], partId)
      this.emitFlatQuad(bucket, [x0, iy0, iz0], [x0, iy0, iz1], [x0, iy1, iz1], [x0, iy1, iz0], [-1, 0, 0], partId)
      this.emitFlatQuad(bucket, [ix0, y1, iz1], [ix1, y1, iz1], [ix1, y1, iz0], [ix0, y1, iz0], [0, 1, 0], partId)
      this.emitFlatQuad(bucket, [ix0, y0, iz0], [ix1, y0, iz0], [ix1, y0, iz1], [ix0, y0, iz1], [0, -1, 0], partId)
      this.emitFlatQuad(bucket, [ix0, iy0, z1], [ix1, iy0, z1], [ix1, iy1, z1], [ix0, iy1, z1], [0, 0, 1], partId)
      this.emitFlatQuad(bucket, [ix1, iy0, z0], [ix0, iy0, z0], [ix0, iy1, z0], [ix1, iy1, z0], [0, 0, -1], partId)

      const xFace = (sx: -1 | 1) => (sx > 0 ? x1 : x0)
      const yFace = (sy: -1 | 1) => (sy > 0 ? y1 : y0)
      const zFace = (sz: -1 | 1) => (sz > 0 ? z1 : z0)
      const xIn = (sx: -1 | 1) => (sx > 0 ? ix1 : ix0)
      const yIn = (sy: -1 | 1) => (sy > 0 ? iy1 : iy0)
      const zIn = (sz: -1 | 1) => (sz > 0 ? iz1 : iz0)

      // 12 edge chamfer quads (4 along X, 4 along Y, 4 along Z)
      for (const sy of [-1, 1] as const) {
        for (const sz of [-1, 1] as const) {
          this.emitFlatQuad(
            bucket,
            [ix0, yIn(sy), zFace(sz)],
            [ix1, yIn(sy), zFace(sz)],
            [ix1, yFace(sy), zIn(sz)],
            [ix0, yFace(sy), zIn(sz)],
            [0, sy, sz],
            partId,
          )
        }
      }
      for (const sx of [-1, 1] as const) {
        for (const sz of [-1, 1] as const) {
          this.emitFlatQuad(
            bucket,
            [xFace(sx), iy0, zIn(sz)],
            [xIn(sx), iy0, zFace(sz)],
            [xIn(sx), iy1, zFace(sz)],
            [xFace(sx), iy1, zIn(sz)],
            [sx, 0, sz],
            partId,
          )
        }
      }
      for (const sx of [-1, 1] as const) {
        for (const sy of [-1, 1] as const) {
          this.emitFlatQuad(
            bucket,
            [xFace(sx), yIn(sy), iz0],
            [xFace(sx), yIn(sy), iz1],
            [xIn(sx), yFace(sy), iz1],
            [xIn(sx), yFace(sy), iz0],
            [sx, sy, 0],
            partId,
          )
        }
      }

      // 8 corner bevel triangles
      for (const sx of [-1, 1] as const) {
        for (const sy of [-1, 1] as const) {
          for (const sz of [-1, 1] as const) {
            this.emitFlatTri(
              bucket,
              [xFace(sx), yIn(sy), zIn(sz)],
              [xIn(sx), yFace(sy), zIn(sz)],
              [xIn(sx), yIn(sy), zFace(sz)],
              [sx, sy, sz],
              partId,
            )
          }
        }
      }
    })
  }

  /** Four distinct structural frame bars (bottom rail, top rail, left stile, right stile). */
  frame(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    z0: number,
    z1: number,
    thickness: number,
    style: StyleSpec,
    record?: PartMeta,
  ): this {
    return this.withRecord(record, style, () => {
      const lx0 = Math.min(x0, x1)
      const lx1 = Math.max(x0, x1)
      const ly0 = Math.min(y0, y1)
      const ly1 = Math.max(y0, y1)
      const lz0 = Math.min(z0, z1)
      const lz1 = Math.max(z0, z1)
      const t = Math.min(Math.max(0, thickness), (lx1 - lx0) * 0.49, (ly1 - ly0) * 0.49)
      if (t <= EPS || lz1 - lz0 <= EPS) return

      // Bottom rail, top rail, left stile, right stile (each gets a distinct partId in box())
      this.box([lx0, ly0, lz0, lx1, ly0 + t, lz1], style)
      this.box([lx0, ly1 - t, lz0, lx1, ly1, lz1], style)
      if (ly1 - t > ly0 + t + EPS) {
        this.box([lx0, ly0 + t, lz0, lx0 + t, ly1 - t, lz1], style)
        this.box([lx1 - t, ly0 + t, lz0, lx1, ly1 - t, lz1], style)
      }
    })
  }

  /** Wall panel with rectangular opening and crisp inward return sill/head/jamb faces. */
  panelWithHole(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    zFront: number,
    zBack: number,
    hole: readonly [number, number, number, number],
    style: StyleSpec,
    record?: PartMeta,
  ): this {
    return this.withRecord(record, style, () => {
      const lx0 = Math.min(x0, x1)
      const lx1 = Math.max(x0, x1)
      const ly0 = Math.min(y0, y1)
      const ly1 = Math.max(y0, y1)
      const z0 = Math.min(zFront, zBack)
      const z1 = Math.max(zFront, zBack)
      if (lx1 - lx0 <= EPS || ly1 - ly0 <= EPS) return

      const hx0 = Math.max(lx0, Math.min(hole[0], hole[2]))
      const hx1 = Math.min(lx1, Math.max(hole[0], hole[2]))
      const hy0 = Math.max(ly0, Math.min(hole[1], hole[3]))
      const hy1 = Math.min(ly1, Math.max(hole[1], hole[3]))
      if (hx1 - hx0 <= EPS || hy1 - hy0 <= EPS) {
        this.box([lx0, ly0, z0, lx1, ly1, z1], style)
        return
      }

      const bucket = this.getBucket(style)
      const partId = this.nextPartId()
      const emitFacePair = (ax: number, ay: number, bx: number, by: number) => {
        if (bx - ax <= EPS || by - ay <= EPS) return
        // Front (+Z) and back (-Z)
        this.emitFlatQuad(bucket, [ax, ay, z1], [bx, ay, z1], [bx, by, z1], [ax, by, z1], [0, 0, 1], partId)
        if (z1 - z0 > EPS) {
          this.emitFlatQuad(bucket, [bx, ay, z0], [ax, ay, z0], [ax, by, z0], [bx, by, z0], [0, 0, -1], partId)
        }
      }

      // 4 surrounding wall slabs (non-overlapping in XY)
      emitFacePair(lx0, ly0, lx1, hy0) // bottom
      emitFacePair(lx0, hy1, lx1, ly1) // top
      emitFacePair(lx0, hy0, hx0, hy1) // left
      emitFacePair(hx1, hy0, lx1, hy1) // right

      if (z1 - z0 <= EPS) return

      // Outer perimeter faces (trimmed cleanly if hole reaches panel boundary)
      if (hx0 > lx0 + EPS) {
        this.emitFlatQuad(bucket, [lx0, ly0, z0], [lx0, ly0, z1], [lx0, ly1, z1], [lx0, ly1, z0], [-1, 0, 0], partId)
      } else {
        this.emitFlatQuad(bucket, [lx0, ly0, z0], [lx0, ly0, z1], [lx0, hy0, z1], [lx0, hy0, z0], [-1, 0, 0], partId)
        this.emitFlatQuad(bucket, [lx0, hy1, z0], [lx0, hy1, z1], [lx0, ly1, z1], [lx0, ly1, z0], [-1, 0, 0], partId)
      }
      if (hx1 < lx1 - EPS) {
        this.emitFlatQuad(bucket, [lx1, ly0, z1], [lx1, ly0, z0], [lx1, ly1, z0], [lx1, ly1, z1], [1, 0, 0], partId)
      } else {
        this.emitFlatQuad(bucket, [lx1, ly0, z1], [lx1, ly0, z0], [lx1, hy0, z0], [lx1, hy0, z1], [1, 0, 0], partId)
        this.emitFlatQuad(bucket, [lx1, hy1, z1], [lx1, hy1, z0], [lx1, ly1, z0], [lx1, ly1, z1], [1, 0, 0], partId)
      }
      if (hy0 > ly0 + EPS) {
        this.emitFlatQuad(bucket, [lx0, ly0, z0], [lx1, ly0, z0], [lx1, ly0, z1], [lx0, ly0, z1], [0, -1, 0], partId)
      } else {
        this.emitFlatQuad(bucket, [lx0, ly0, z0], [hx0, ly0, z0], [hx0, ly0, z1], [lx0, ly0, z1], [0, -1, 0], partId)
        this.emitFlatQuad(bucket, [hx1, ly0, z0], [lx1, ly0, z0], [lx1, ly0, z1], [hx1, ly0, z1], [0, -1, 0], partId)
      }
      if (hy1 < ly1 - EPS) {
        this.emitFlatQuad(bucket, [lx0, ly1, z1], [lx1, ly1, z1], [lx1, ly1, z0], [lx0, ly1, z0], [0, 1, 0], partId)
      } else {
        this.emitFlatQuad(bucket, [lx0, ly1, z1], [hx0, ly1, z1], [hx0, ly1, z0], [lx0, ly1, z0], [0, 1, 0], partId)
        this.emitFlatQuad(bucket, [hx1, ly1, z1], [lx1, ly1, z1], [lx1, ly1, z0], [hx1, ly1, z0], [0, 1, 0], partId)
      }

      // 4 inward return faces around the hole: sill (+Y), head (-Y), left jamb (+X), right jamb (-X)
      if (hy0 > ly0 + EPS) {
        this.emitFlatQuad(bucket, [hx0, hy0, z1], [hx1, hy0, z1], [hx1, hy0, z0], [hx0, hy0, z0], [0, 1, 0], partId)
      }
      if (hy1 < ly1 - EPS) {
        this.emitFlatQuad(bucket, [hx0, hy1, z0], [hx1, hy1, z0], [hx1, hy1, z1], [hx0, hy1, z1], [0, -1, 0], partId)
      }
      if (hx0 > lx0 + EPS) {
        this.emitFlatQuad(bucket, [hx0, hy0, z1], [hx0, hy0, z0], [hx0, hy1, z0], [hx0, hy1, z1], [1, 0, 0], partId)
      }
      if (hx1 < lx1 - EPS) {
        this.emitFlatQuad(bucket, [hx1, hy0, z0], [hx1, hy0, z1], [hx1, hy1, z1], [hx1, hy1, z0], [-1, 0, 0], partId)
      }
    })
  }

  /**
   * Turned surface of revolution along `axis` (`profile` entries are `[axialOffset, radius]`).
   * Automatically splits ring normals at sharp radius steps (>= 35 deg) while smoothing curves.
   */
  lathe(
    origin: Vec3Like,
    axis: 'x' | 'y' | 'z',
    profile: readonly Vec2Like[],
    segments: number,
    style: StyleSpec,
    options?: { capStart?: boolean; capEnd?: boolean; smooth?: boolean; record?: PartMeta },
  ): this {
    return this.withRecord(options?.record, style, () => {
      if (profile.length < 2) return
      const segCount = Math.max(3, Math.round(segments))
      const smooth = options?.smooth !== false
      const { u: uAx, v: vAx, w: wAx } = axisBasis(axis)

      let pts = profile.map(([t, r]): [number, number] => [t, Math.max(0, r)])
      const isClosedLoop = Math.hypot(pts[0]![0] - pts[pts.length - 1]![0], pts[0]![1] - pts[pts.length - 1]![1]) <= 1e-6
      let capStart = options?.capStart ?? !isClosedLoop
      let capEnd = options?.capEnd ?? !isClosedLoop

      if (isClosedLoop) {
        let area2 = 0
        for (let i = 0; i < pts.length - 1; i++) {
          area2 += pts[i]![0] * pts[i + 1]![1] - pts[i + 1]![0] * pts[i]![1]
        }
        // In (t, r) coordinates, CW (area2 < 0) moves +t along the outer radius -> nr = +1 (outward)
        if (area2 > 0) pts = [...pts].reverse()
      } else {
        const monotonicDesc = pts.every((p, i) => i === 0 || p[0] <= pts[i - 1]![0] + 1e-9)
        if (monotonicDesc && pts[pts.length - 1]![0] < pts[0]![0] - 1e-9) {
          pts = [...pts].reverse()
          const tmp = capStart
          capStart = capEnd
          capEnd = tmp
        }
      }

      interface LatheSeg {
        t0: number
        r0: number
        t1: number
        r1: number
        nw: number
        nr: number
        len: number
        hardBreakBefore: boolean
      }
      const segs: LatheSeg[] = []
      let hardBreak = false
      for (let i = 0; i < pts.length - 1; i++) {
        const [t0, r0] = pts[i]!
        const [t1, r1] = pts[i + 1]!
        const dt = t1 - t0
        const dr = r1 - r0
        const segLen = Math.hypot(dt, dr)
        if (segLen <= 1e-7) {
          hardBreak = true
          continue
        }
        if (r0 <= 1e-7 && r1 <= 1e-7) {
          hardBreak = true
          continue
        }
        segs.push({
          t0,
          r0,
          t1,
          r1,
          nw: -dr / segLen,
          nr: dt / segLen,
          len: segLen,
          hardBreakBefore: hardBreak,
        })
        hardBreak = false
      }
      if (segs.length === 0) return

      const bucket = this.getBucket(style)
      const partId = this.nextPartId()

      const cosT = new Float64Array(segCount + 1)
      const sinT = new Float64Array(segCount + 1)
      for (let j = 0; j <= segCount; j++) {
        const theta = j === segCount ? 0 : (j / segCount) * Math.PI * 2
        cosT[j] = Math.cos(theta)
        sinT[j] = Math.sin(theta)
      }

      const posAt = (t: number, r: number, j: number): Vec3 => {
        const c = cosT[j]!
        const s = sinT[j]!
        return [
          origin[0] + wAx[0] * t + (uAx[0] * c + vAx[0] * s) * r,
          origin[1] + wAx[1] * t + (uAx[1] * c + vAx[1] * s) * r,
          origin[2] + wAx[2] * t + (uAx[2] * c + vAx[2] * s) * r,
        ]
      }

      const normAt = (nw: number, nr: number, j: number): Vec3 => {
        const c = cosT[j]!
        const s = sinT[j]!
        return unit([
          wAx[0] * nw + (uAx[0] * c + vAx[0] * s) * nr,
          wAx[1] * nw + (uAx[1] * c + vAx[1] * s) * nr,
          wAx[2] * nw + (uAx[2] * c + vAx[2] * s) * nr,
        ])
      }

      const emitRing = (t: number, r: number, nw: number, nr: number, sArc: number): number[] => {
        const ringIds: number[] = []
        const circum = 2 * Math.PI * r
        for (let j = 0; j <= segCount; j++) {
          const u = (j / segCount) * circum
          ringIds.push(this.pushVertex(bucket, posAt(t, r, j), normAt(nw, nr, j), [u, sArc], partId))
        }
        return ringIds
      }

      let sArc = 0
      let prevEndRing: number[] | null = null

      for (let k = 0; k < segs.length; k++) {
        const seg = segs[k]!
        const nextSeg = k + 1 < segs.length ? segs[k + 1]! : null
        const prevSeg = k > 0 ? segs[k - 1]! : null

        let startNw = seg.nw
        let startNr = seg.nr
        const smoothFromPrev =
          smooth &&
          prevSeg !== null &&
          !seg.hardBreakBefore &&
          seg.r0 > 1e-6 &&
          prevSeg.nw * seg.nw + prevSeg.nr * seg.nr >= SHARP_COS

        if (smoothFromPrev && prevSeg) {
          const l = Math.hypot(prevSeg.nw + seg.nw, prevSeg.nr + seg.nr) || 1
          startNw = (prevSeg.nw + seg.nw) / l
          startNr = (prevSeg.nr + seg.nr) / l
        }

        let endNw = seg.nw
        let endNr = seg.nr
        const smoothToNext =
          smooth &&
          nextSeg !== null &&
          !nextSeg.hardBreakBefore &&
          seg.r1 > 1e-6 &&
          seg.nw * nextSeg.nw + seg.nr * nextSeg.nr >= SHARP_COS

        if (smoothToNext && nextSeg) {
          const l = Math.hypot(seg.nw + nextSeg.nw, seg.nr + nextSeg.nr) || 1
          endNw = (seg.nw + nextSeg.nw) / l
          endNr = (seg.nr + nextSeg.nr) / l
        }

        const rStartIds =
          smoothFromPrev && prevEndRing ? prevEndRing : emitRing(seg.t0, seg.r0, startNw, startNr, sArc)
        sArc += seg.len
        const rEndIds = emitRing(seg.t1, seg.r1, endNw, endNr, sArc)

        if (seg.r0 <= 1e-6) {
          for (let j = 0; j < segCount; j++) {
            this.emitIndexedTri(bucket, rStartIds[j]!, rEndIds[j + 1]!, rEndIds[j]!)
          }
        } else if (seg.r1 <= 1e-6) {
          for (let j = 0; j < segCount; j++) {
            this.emitIndexedTri(bucket, rStartIds[j]!, rStartIds[j + 1]!, rEndIds[j]!)
          }
        } else {
          for (let j = 0; j < segCount; j++) {
            const a = rStartIds[j]!
            const b = rStartIds[j + 1]!
            const c = rEndIds[j + 1]!
            const d = rEndIds[j]!
            this.emitIndexedTri(bucket, a, b, c)
            this.emitIndexedTri(bucket, a, c, d)
          }
        }

        prevEndRing = smoothToNext ? rEndIds : null
      }

      const first = segs[0]!
      if (capStart && first.r0 > 1e-6) {
        const capN: Vec3 = [-wAx[0], -wAx[1], -wAx[2]]
        const center = posAt(first.t0, 0, 0)
        for (let j = 0; j < segCount; j++) {
          this.emitFlatTri(bucket, center, posAt(first.t0, first.r0, j + 1), posAt(first.t0, first.r0, j), capN, partId)
        }
      }

      const last = segs[segs.length - 1]!
      if (capEnd && last.r1 > 1e-6) {
        const capN: Vec3 = [wAx[0], wAx[1], wAx[2]]
        const center = posAt(last.t1, 0, 0)
        for (let j = 0; j < segCount; j++) {
          this.emitFlatTri(bucket, center, posAt(last.t1, last.r1, j), posAt(last.t1, last.r1, j + 1), capN, partId)
        }
      }
    })
  }

  /** Hollow cylinder / gasket / bezel centered around `origin` along `axis` (`-depth/2 .. +depth/2`). */
  ring(
    origin: Vec3Like,
    axis: 'x' | 'y' | 'z',
    rInner: number,
    rOuter: number,
    depth: number,
    segments: number,
    style: StyleSpec,
    record?: PartMeta,
  ): this {
    return this.withRecord(record, style, () => {
      const r1 = Math.max(0, rOuter)
      const r0 = Math.max(0, Math.min(rInner, r1))
      if (depth <= EPS || r1 <= EPS) return

      if (r0 <= 1e-6) {
        this.lathe(
          origin,
          axis,
          [
            [-depth * 0.5, r1],
            [depth * 0.5, r1],
          ],
          segments,
          style,
          { capStart: true, capEnd: true, smooth: false },
        )
        return
      }
      if (r1 - r0 <= EPS) return

      const half = depth * 0.5
      const segCount = Math.max(3, Math.round(segments))
      const { u: uAx, v: vAx, w: wAx } = axisBasis(axis)
      const bucket = this.getBucket(style)
      const partId = this.nextPartId()

      const cosT = new Float64Array(segCount + 1)
      const sinT = new Float64Array(segCount + 1)
      for (let j = 0; j <= segCount; j++) {
        const theta = j === segCount ? 0 : (j / segCount) * Math.PI * 2
        cosT[j] = Math.cos(theta)
        sinT[j] = Math.sin(theta)
      }

      const radial = (j: number): Vec3 => {
        const c = cosT[j]!
        const s = sinT[j]!
        return [uAx[0] * c + vAx[0] * s, uAx[1] * c + vAx[1] * s, uAx[2] * c + vAx[2] * s]
      }
      const posAt = (t: number, r: number, er: Vec3): Vec3 => [
        origin[0] + wAx[0] * t + er[0] * r,
        origin[1] + wAx[1] * t + er[1] * r,
        origin[2] + wAx[2] * t + er[2] * r,
      ]

      const outerS: number[] = []
      const outerE: number[] = []
      const innerS: number[] = []
      const innerE: number[] = []
      for (let j = 0; j <= segCount; j++) {
        const er = radial(j)
        const nOut = unit(er)
        const nIn: Vec3 = [-nOut[0], -nOut[1], -nOut[2]]
        const uOut = (j / segCount) * 2 * Math.PI * r1
        const uIn = (j / segCount) * 2 * Math.PI * r0
        outerS.push(this.pushVertex(bucket, posAt(-half, r1, er), nOut, [uOut, 0], partId))
        outerE.push(this.pushVertex(bucket, posAt(half, r1, er), nOut, [uOut, depth], partId))
        innerS.push(this.pushVertex(bucket, posAt(-half, r0, er), nIn, [uIn, 0], partId))
        innerE.push(this.pushVertex(bucket, posAt(half, r0, er), nIn, [uIn, depth], partId))
      }

      const nStart: Vec3 = [-wAx[0], -wAx[1], -wAx[2]]
      const nEnd: Vec3 = [wAx[0], wAx[1], wAx[2]]

      for (let j = 0; j < segCount; j++) {
        // Outer wall
        this.emitIndexedTri(bucket, outerS[j]!, outerS[j + 1]!, outerE[j + 1]!)
        this.emitIndexedTri(bucket, outerS[j]!, outerE[j + 1]!, outerE[j]!)
        // Inner bore
        this.emitIndexedTri(bucket, innerE[j]!, innerE[j + 1]!, innerS[j + 1]!)
        this.emitIndexedTri(bucket, innerE[j]!, innerS[j + 1]!, innerS[j]!)

        const er0 = radial(j)
        const er1 = radial(j + 1)
        // End annular cap (+w)
        this.emitFlatQuad(
          bucket,
          posAt(half, r0, er0),
          posAt(half, r1, er0),
          posAt(half, r1, er1),
          posAt(half, r0, er1),
          nEnd,
          partId,
        )
        // Start annular cap (-w)
        this.emitFlatQuad(
          bucket,
          posAt(-half, r1, er0),
          posAt(-half, r0, er0),
          posAt(-half, r0, er1),
          posAt(-half, r1, er1),
          nStart,
          partId,
        )
      }
    })
  }

  /** Smooth Bishop-frame swept tube with mitered elbow bends and optional end caps. */
  tube(
    points: readonly Vec3Like[],
    radius: number,
    segments: number,
    style: StyleSpec,
    options?: { capStart?: boolean; capEnd?: boolean; record?: PartMeta },
  ): this {
    return this.withRecord(options?.record, style, () => {
      if (radius <= EPS || points.length < 2) return
      const pts: Vec3[] = []
      for (const p of points) {
        if (pts.length === 0 || len(sub(p, pts[pts.length - 1]!)) > 1e-6) {
          pts.push([p[0], p[1], p[2]])
        }
      }
      if (pts.length < 2) return

      const segCount = Math.max(3, Math.round(segments))
      const nSegs = pts.length - 1
      const tSeg: Vec3[] = []
      const segLens: number[] = []
      for (let i = 0; i < nSegs; i++) {
        const d = sub(pts[i + 1]!, pts[i]!)
        segLens.push(len(d))
        tSeg.push(unit(d))
      }

      const uSeg: Vec3[] = []
      const ref0: Vec3 = Math.abs(tSeg[0]![1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
      uSeg.push(unit(cross(tSeg[0]!, ref0)))
      for (let i = 1; i < nSegs; i++) {
        uSeg.push(parallelTransport(uSeg[i - 1]!, tSeg[i - 1]!, tSeg[i]!))
      }

      const bucket = this.getBucket(style)
      const partId = this.nextPartId()

      const cosT = new Float64Array(segCount + 1)
      const sinT = new Float64Array(segCount + 1)
      for (let j = 0; j <= segCount; j++) {
        const theta = j === segCount ? 0 : (j / segCount) * Math.PI * 2
        cosT[j] = Math.cos(theta)
        sinT[j] = Math.sin(theta)
      }

      const ringIndices: number[][] = []
      const ringPositions: Vec3[][] = []
      let arcLen = 0
      const circum = 2 * Math.PI * radius

      for (let i = 0; i < pts.length; i++) {
        if (i > 0) arcLen += segLens[i - 1]!
        let miterN: Vec3
        let uRing: Vec3
        let eM: Vec3 | null = null
        let invCos = 1

        if (i === 0) {
          miterN = tSeg[0]!
          uRing = uSeg[0]!
        } else if (i === pts.length - 1) {
          miterN = tSeg[nSegs - 1]!
          uRing = uSeg[nSegs - 1]!
        } else {
          const sum = add(tSeg[i - 1]!, tSeg[i]!)
          if (len(sum) < 1e-4) {
            miterN = tSeg[i - 1]!
            uRing = uSeg[i - 1]!
          } else {
            miterN = unit(sum)
            uRing = parallelTransport(uSeg[i - 1]!, tSeg[i - 1]!, miterN)
            const cosHalf = Math.max(0.35, dot(tSeg[i - 1]!, miterN))
            const eRaw = sub(tSeg[i]!, tSeg[i - 1]!)
            if (len(eRaw) > 1e-6 && cosHalf < 0.9999) {
              eM = unit(eRaw)
              invCos = 1 / cosHalf
            }
          }
        }

        const vRing = unit(cross(miterN, uRing))
        const ringIds: number[] = []
        const ringPos: Vec3[] = []

        for (let j = 0; j <= segCount; j++) {
          const c = cosT[j]!
          const s = sinT[j]!
          const rDir = unit([
            uRing[0] * c + vRing[0] * s,
            uRing[1] * c + vRing[1] * s,
            uRing[2] * c + vRing[2] * s,
          ])
          let offset = scale(rDir, radius)
          if (eM) {
            const proj = dot(rDir, eM)
            offset = scale(add(rDir, scale(eM, proj * (invCos - 1))), radius)
          }
          const pos = add(pts[i]!, offset)
          const u = (j / segCount) * circum
          ringIds.push(this.pushVertex(bucket, pos, rDir, [u, arcLen], partId))
          ringPos.push(pos)
        }
        ringIndices.push(ringIds)
        ringPositions.push(ringPos)
      }

      for (let i = 0; i < nSegs; i++) {
        const r0 = ringIndices[i]!
        const r1 = ringIndices[i + 1]!
        for (let j = 0; j < segCount; j++) {
          this.emitIndexedTri(bucket, r0[j]!, r0[j + 1]!, r1[j + 1]!)
          this.emitIndexedTri(bucket, r0[j]!, r1[j + 1]!, r1[j]!)
        }
      }

      if (options?.capStart !== false) {
        const capN: Vec3 = [-tSeg[0]![0], -tSeg[0]![1], -tSeg[0]![2]]
        const cPos = pts[0]!
        const rPos = ringPositions[0]!
        for (let j = 0; j < segCount; j++) {
          this.emitFlatTri(bucket, cPos, rPos[j + 1]!, rPos[j]!, capN, partId)
        }
      }

      if (options?.capEnd !== false) {
        const capN = tSeg[nSegs - 1]!
        const cPos = pts[pts.length - 1]!
        const rPos = ringPositions[pts.length - 1]!
        for (let j = 0; j < segCount; j++) {
          this.emitFlatTri(bucket, cPos, rPos[j]!, rPos[j + 1]!, capN, partId)
        }
      }
    })
  }

  /** Bolted annular pipe flange centered at `origin` along `axis`. */
  flange(
    origin: Vec3Like,
    axis: 'x' | 'y' | 'z',
    rInner: number,
    rOuter: number,
    thickness: number,
    bolts: number,
    boltRadius: number,
    style: StyleSpec,
    boltStyle?: StyleSpec,
    record?: PartMeta,
  ): this {
    return this.withRecord(record, style, () => {
      this.ring(origin, axis, rInner, rOuter, thickness, segmentsFor(rOuter), style)
      if (bolts > 0 && boltRadius > EPS) {
        const boltCircleRadius = (rInner + rOuter) * 0.5
        const headProtrude = Math.max(boltRadius * 0.85, thickness * 0.3)
        this.boltCircle(
          origin,
          axis,
          boltCircleRadius,
          bolts,
          boltRadius,
          thickness + 2 * headProtrude,
          boltStyle ?? style,
        )
      }
    })
  }

  /** Evenly spaced hexagonal fasteners arranged around a circle perpendicular to `axis`. */
  boltCircle(
    origin: Vec3Like,
    axis: 'x' | 'y' | 'z',
    radius: number,
    count: number,
    boltRadius: number,
    boltHeight: number,
    style: StyleSpec,
  ): this {
    const n = Math.max(0, Math.round(count))
    if (n === 0 || radius <= EPS) return this
    const { u, v } = axisBasis(axis)
    const pts: Vec3[] = []
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2
      const ca = Math.cos(a) * radius
      const sa = Math.sin(a) * radius
      pts.push([origin[0] + u[0] * ca + v[0] * sa, origin[1] + u[1] * ca + v[1] * sa, origin[2] + u[2] * ca + v[2] * sa])
    }
    return this.fasteners(pts, axis, boltRadius, boltHeight, style)
  }

  /** Hexagonal bolt heads / rivets centered at each point along `axis`. */
  fasteners(
    points: readonly Vec3Like[],
    axis: 'x' | 'y' | 'z',
    radius: number,
    height: number,
    style: StyleSpec,
  ): this {
    if (radius <= EPS || height <= EPS || points.length === 0) return this
    const { u: uAx, v: vAx, w: wAx } = axisBasis(axis)
    const bucket = this.getBucket(style)
    const half = height * 0.5
    const sides = 6

    const cosT = new Float64Array(sides + 1)
    const sinT = new Float64Array(sides + 1)
    for (let j = 0; j <= sides; j++) {
      const a = j === sides ? 0 : (j / sides) * Math.PI * 2
      cosT[j] = Math.cos(a)
      sinT[j] = Math.sin(a)
    }

    for (const pt of points) {
      const partId = this.nextPartId()
      const nStart: Vec3 = [-wAx[0], -wAx[1], -wAx[2]]
      const nEnd: Vec3 = [wAx[0], wAx[1], wAx[2]]
      const cStart: Vec3 = [pt[0] - wAx[0] * half, pt[1] - wAx[1] * half, pt[2] - wAx[2] * half]
      const cEnd: Vec3 = [pt[0] + wAx[0] * half, pt[1] + wAx[1] * half, pt[2] + wAx[2] * half]

      const ringS: Vec3[] = []
      const ringE: Vec3[] = []
      for (let j = 0; j <= sides; j++) {
        const rx = (uAx[0] * cosT[j]! + vAx[0] * sinT[j]!) * radius
        const ry = (uAx[1] * cosT[j]! + vAx[1] * sinT[j]!) * radius
        const rz = (uAx[2] * cosT[j]! + vAx[2] * sinT[j]!) * radius
        ringS.push([cStart[0] + rx, cStart[1] + ry, cStart[2] + rz])
        ringE.push([cEnd[0] + rx, cEnd[1] + ry, cEnd[2] + rz])
      }

      for (let j = 0; j < sides; j++) {
        const aMid = ((j + 0.5) / sides) * Math.PI * 2
        const sideN = unit([
          uAx[0] * Math.cos(aMid) + vAx[0] * Math.sin(aMid),
          uAx[1] * Math.cos(aMid) + vAx[1] * Math.sin(aMid),
          uAx[2] * Math.cos(aMid) + vAx[2] * Math.sin(aMid),
        ])
        this.emitFlatQuad(bucket, ringS[j]!, ringS[j + 1]!, ringE[j + 1]!, ringE[j]!, sideN, partId)
        this.emitFlatTri(bucket, cEnd, ringE[j]!, ringE[j + 1]!, nEnd, partId)
        this.emitFlatTri(bucket, cStart, ringS[j + 1]!, ringS[j]!, nStart, partId)
      }
    }
    return this
  }

  /** Architectural louver vent assembly with outer casing frame and tilted slats inside `bounds`. */
  louverBank(bounds: BoundsLike, slatCount: number, faceAxis: 'x' | 'z', style: StyleSpec): this {
    const x0 = Math.min(bounds[0], bounds[3])
    const x1 = Math.max(bounds[0], bounds[3])
    const y0 = Math.min(bounds[1], bounds[4])
    const y1 = Math.max(bounds[1], bounds[4])
    const z0 = Math.min(bounds[2], bounds[5])
    const z1 = Math.max(bounds[2], bounds[5])
    const count = Math.max(1, Math.round(slatCount))
    if (x1 - x0 <= EPS || y1 - y0 <= EPS || z1 - z0 <= EPS) return this

    const bucket = this.getBucket(style)

    if (faceAxis === 'z') {
      const ft = Math.min(0.025, (x1 - x0) * 0.12, (y1 - y0) * 0.12)
      this.frame(x0, y0, x1, y1, z0, z1, ft, style)
      const ix0 = x0 + ft
      const ix1 = x1 - ft
      const iy0 = y0 + ft
      const iy1 = y1 - ft
      if (ix1 - ix0 <= EPS || iy1 - iy0 <= EPS) return this

      const stepY = (iy1 - iy0) / count
      const slatH = Math.min(0.012, stepY * 0.25)
      const slatDrop = Math.min(stepY * 0.42, (z1 - z0) * 0.55)
      const sz0 = z0 + Math.min(0.004, (z1 - z0) * 0.1)
      const sz1 = z1 - Math.min(0.004, (z1 - z0) * 0.1)

      for (let k = 0; k < count; k++) {
        const cy = iy0 + (k + 0.5) * stepY
        const yFront = cy - slatDrop * 0.5
        const yBack = cy + slatDrop * 0.5
        const partId = this.nextPartId()
        const topN = unit([0, sz1 - sz0, yFront - yBack])
        const botN: Vec3 = [-topN[0], -topN[1], -topN[2]]

        const fB0: Vec3 = [ix0, yFront - slatH * 0.5, sz0]
        const fB1: Vec3 = [ix1, yFront - slatH * 0.5, sz0]
        const fT1: Vec3 = [ix1, yFront + slatH * 0.5, sz0]
        const fT0: Vec3 = [ix0, yFront + slatH * 0.5, sz0]
        const bB0: Vec3 = [ix0, yBack - slatH * 0.5, sz1]
        const bB1: Vec3 = [ix1, yBack - slatH * 0.5, sz1]
        const bT1: Vec3 = [ix1, yBack + slatH * 0.5, sz1]
        const bT0: Vec3 = [ix0, yBack + slatH * 0.5, sz1]

        this.emitFlatQuad(bucket, fT0, fT1, bT1, bT0, topN, partId)
        this.emitFlatQuad(bucket, bB0, bB1, fB1, fB0, botN, partId)
        this.emitFlatQuad(bucket, fB1, fB0, fT0, fT1, [0, 0, -1], partId)
        this.emitFlatQuad(bucket, bB0, bB1, bT1, bT0, [0, 0, 1], partId)
        this.emitFlatQuad(bucket, fB0, bB0, bT0, fT0, [-1, 0, 0], partId)
        this.emitFlatQuad(bucket, bB1, fB1, fT1, bT1, [1, 0, 0], partId)
      }
      return this
    }

    // faceAxis === 'x'
    const ft = Math.min(0.025, (z1 - z0) * 0.12, (y1 - y0) * 0.12)
    this.box([x0, y0, z0, x1, y0 + ft, z1], style)
    this.box([x0, y1 - ft, z0, x1, y1, z1], style)
    if (y1 - ft > y0 + ft + EPS) {
      this.box([x0, y0 + ft, z0, x1, y1 - ft, z0 + ft], style)
      this.box([x0, y0 + ft, z1 - ft, x1, y1 - ft, z1], style)
    }

    const iz0 = z0 + ft
    const iz1 = z1 - ft
    const iy0 = y0 + ft
    const iy1 = y1 - ft
    if (iz1 - iz0 <= EPS || iy1 - iy0 <= EPS) return this

    const stepY = (iy1 - iy0) / count
    const slatH = Math.min(0.012, stepY * 0.25)
    const slatDrop = Math.min(stepY * 0.42, (x1 - x0) * 0.55)
    const sx0 = x0 + Math.min(0.004, (x1 - x0) * 0.1)
    const sx1 = x1 - Math.min(0.004, (x1 - x0) * 0.1)

    for (let k = 0; k < count; k++) {
      const cy = iy0 + (k + 0.5) * stepY
      const yMinX = cy - slatDrop * 0.5
      const yMaxX = cy + slatDrop * 0.5
      const partId = this.nextPartId()
      const topN = unit([yMinX - yMaxX, sx1 - sx0, 0])
      const botN: Vec3 = [-topN[0], -topN[1], -topN[2]]

      const lB0: Vec3 = [sx0, yMinX - slatH * 0.5, iz0]
      const lB1: Vec3 = [sx0, yMinX - slatH * 0.5, iz1]
      const lT1: Vec3 = [sx0, yMinX + slatH * 0.5, iz1]
      const lT0: Vec3 = [sx0, yMinX + slatH * 0.5, iz0]
      const rB0: Vec3 = [sx1, yMaxX - slatH * 0.5, iz0]
      const rB1: Vec3 = [sx1, yMaxX - slatH * 0.5, iz1]
      const rT1: Vec3 = [sx1, yMaxX + slatH * 0.5, iz1]
      const rT0: Vec3 = [sx1, yMaxX + slatH * 0.5, iz0]

      this.emitFlatQuad(bucket, lT1, rT1, rT0, lT0, topN, partId)
      this.emitFlatQuad(bucket, rB0, rB1, lB1, lB0, botN, partId)
      this.emitFlatQuad(bucket, lB0, lB1, lT1, lT0, [-1, 0, 0], partId)
      this.emitFlatQuad(bucket, rB1, rB0, rT0, rT1, [1, 0, 0], partId)
      this.emitFlatQuad(bucket, lB0, rB0, rT0, lT0, [0, 0, -1], partId)
      this.emitFlatQuad(bucket, rB1, lB1, lT1, rT1, [0, 0, 1], partId)
    }
    return this
  }

  /** Extrude a 2D `[x, z]` polygon vertically from `y0` to `y1` with ear-clipped top/bottom caps. */
  prism(loop2d: readonly Vec2Like[], y0: number, y1: number, style: StyleSpec, record?: PartMeta): this {
    return this.withRecord(record, style, () => {
      const yLo = Math.min(y0, y1)
      const yHi = Math.max(y0, y1)
      if (yHi - yLo <= EPS || loop2d.length < 3) return

      const dedup: [number, number][] = []
      for (const p of loop2d) {
        if (dedup.length === 0 || Math.hypot(p[0] - dedup[dedup.length - 1]![0], p[1] - dedup[dedup.length - 1]![1]) > 1e-7) {
          dedup.push([p[0], p[1]])
        }
      }
      if (
        dedup.length > 1 &&
        Math.hypot(dedup[0]![0] - dedup[dedup.length - 1]![0], dedup[0]![1] - dedup[dedup.length - 1]![1]) <= 1e-7
      ) {
        dedup.pop()
      }
      if (dedup.length < 3) return

      let signedArea2 = 0
      for (let i = 0; i < dedup.length; i++) {
        const a = dedup[i]!
        const b = dedup[(i + 1) % dedup.length]!
        signedArea2 += a[0] * b[1] - b[0] * a[1]
      }
      if (Math.abs(signedArea2) <= 1e-10) return
      const pts = signedArea2 < 0 ? [...dedup].reverse() : dedup

      const tris = earClip2d(pts)
      const bucket = this.getBucket(style)
      const partId = this.nextPartId()

      // Bottom (-Y) and top (+Y) caps
      for (const [ia, ib, ic] of tris) {
        const a = pts[ia]!
        const b = pts[ib]!
        const c = pts[ic]!
        this.emitFlatTri(bucket, [a[0], yLo, a[1]], [b[0], yLo, b[1]], [c[0], yLo, c[1]], [0, -1, 0], partId)
        this.emitFlatTri(bucket, [a[0], yHi, a[1]], [c[0], yHi, c[1]], [b[0], yHi, b[1]], [0, 1, 0], partId)
      }

      // Vertical side quads (for positive XZ area, outward normal of edge a->b is (+dz, 0, -dx))
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]!
        const b = pts[(i + 1) % pts.length]!
        const dx = b[0] - a[0]
        const dz = b[1] - a[1]
        if (Math.hypot(dx, dz) <= 1e-7) continue
        const n = unit([dz, 0, -dx])
        this.emitFlatQuad(
          bucket,
          [b[0], yLo, b[1]],
          [a[0], yLo, a[1]],
          [a[0], yHi, a[1]],
          [b[0], yHi, b[1]],
          n,
          partId,
        )
      }
    })
  }

  /**
   * Trapezoidal/sloped prism with flat bottom at `y0` and top edge sloping along `slopeAxis`.
   * `slopeTop` specifies `[topYAtMin, topYAtMax]` in world Y (or `[0..1]` fractions of `[y0..y1]`
   * if a value lies in `[0..1]` outside `[y0, y1]`).
   */
  wedge(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    slopeAxis: 'z' | 'x',
    slopeTop: readonly [number, number],
    style: StyleSpec,
    record?: PartMeta,
  ): this {
    return this.withRecord(record, style, () => {
      const lx0 = Math.min(x0, x1)
      const lx1 = Math.max(x0, x1)
      const ly0 = Math.min(y0, y1)
      const ly1 = Math.max(y0, y1)
      const lz0 = Math.min(z0, z1)
      const lz1 = Math.max(z0, z1)
      if (lx1 - lx0 <= EPS || lz1 - lz0 <= EPS) return

      const resolveTop = (val: number): number => {
        if (
          ly1 > ly0 + EPS &&
          val >= -1e-6 &&
          val <= 1 + 1e-6 &&
          (val < ly0 - 1e-6 || val > ly1 + 1e-6)
        ) {
          return ly0 + (ly1 - ly0) * val
        }
        return Math.max(ly0, val)
      }

      const top0 = resolveTop(slopeTop[0])
      const top1 = resolveTop(slopeTop[1])
      if (top0 - ly0 <= EPS && top1 - ly0 <= EPS) return

      const bucket = this.getBucket(style)
      const partId = this.nextPartId()

      const b00: Vec3 = [lx0, ly0, lz0]
      const b10: Vec3 = [lx1, ly0, lz0]
      const b11: Vec3 = [lx1, ly0, lz1]
      const b01: Vec3 = [lx0, ly0, lz1]
      this.emitFlatQuad(bucket, b00, b10, b11, b01, [0, -1, 0], partId)

      if (slopeAxis === 'z') {
        const t00: Vec3 = [lx0, top0, lz0]
        const t10: Vec3 = [lx1, top0, lz0]
        const t11: Vec3 = [lx1, top1, lz1]
        const t01: Vec3 = [lx0, top1, lz1]
        const topN = unit([0, lz1 - lz0, top0 - top1])

        this.emitFlatQuad(bucket, t01, t11, t10, t00, topN, partId)
        if (top0 - ly0 > EPS) {
          this.emitFlatQuad(bucket, b10, b00, t00, t10, [0, 0, -1], partId)
        }
        if (top1 - ly0 > EPS) {
          this.emitFlatQuad(bucket, b01, b11, t11, t01, [0, 0, 1], partId)
        }
        this.emitFlatQuad(bucket, b00, b01, t01, t00, [-1, 0, 0], partId)
        this.emitFlatQuad(bucket, b11, b10, t10, t11, [1, 0, 0], partId)
      } else {
        const t00: Vec3 = [lx0, top0, lz0]
        const t01: Vec3 = [lx0, top0, lz1]
        const t11: Vec3 = [lx1, top1, lz1]
        const t10: Vec3 = [lx1, top1, lz0]
        const topN = unit([top0 - top1, lx1 - lx0, 0])

        this.emitFlatQuad(bucket, t01, t11, t10, t00, topN, partId)
        if (top0 - ly0 > EPS) {
          this.emitFlatQuad(bucket, b00, b01, t01, t00, [-1, 0, 0], partId)
        }
        if (top1 - ly0 > EPS) {
          this.emitFlatQuad(bucket, b11, b10, t10, t11, [1, 0, 0], partId)
        }
        this.emitFlatQuad(bucket, b10, b00, t00, t10, [0, 0, -1], partId)
        this.emitFlatQuad(bucket, b01, b11, t11, t01, [0, 0, 1], partId)
      }
    })
  }

  /**
   * Thin solid plaque with exact `[0..1]` UV mapping on its front labeled face (`uVec x vVec` outward).
   * Backing sides/back sit behind `center` (`-n * thickness`) in an unlabeled group so `[0..1]` UVs stay clean.
   */
  signPlaque(
    center: Vec3Like,
    uVec: Vec3Like,
    vVec: Vec3Like,
    width: number,
    height: number,
    style: StyleSpec & { label: SignLabelSpec },
    record?: PartMeta,
  ): this {
    return this.withRecord(record, style, () => {
      if (width <= EPS || height <= EPS) return
      const u = unit(uVec)
      const vOrtho = sub(vVec, scale(u, dot(vVec, u)))
      if (len(vOrtho) <= 1e-6) return
      const v = unit(vOrtho)
      const n = unit(cross(u, v))

      const hw = width * 0.5
      const hh = height * 0.5
      const thickness = Math.min(0.014, width * 0.05, height * 0.08)

      const f00 = sub(sub(center, scale(u, hw)), scale(v, hh))
      const f10 = sub(add(center, scale(u, hw)), scale(v, hh))
      const f11 = add(add(center, scale(u, hw)), scale(v, hh))
      const f01 = add(sub(center, scale(u, hw)), scale(v, hh))

      const faceBucket = this.getBucket(style)
      const facePartId = this.nextPartId()
      this.emitFlatQuad(
        faceBucket,
        f00,
        f10,
        f11,
        f01,
        n,
        facePartId,
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ],
      )

      if (thickness > EPS) {
        const backStyle: StyleSpec = {
          sector: style.sector,
          layer: style.layer,
          finish: style.finish,
          tint: style.tint,
          ...(style.role !== undefined ? { role: style.role } : {}),
          ...(style.opacity !== undefined ? { opacity: style.opacity } : {}),
          ...(style.emissive !== undefined ? { emissive: style.emissive } : {}),
          ...(style.pieceId !== undefined ? { pieceId: style.pieceId } : {}),
          ...(style.id !== undefined ? { id: `${style.id}:back` } : {}),
        }
        const backBucket = this.getBucket(backStyle)
        const backPartId = this.nextPartId()
        const backOff = scale(n, -thickness)
        const b00 = add(f00, backOff)
        const b10 = add(f10, backOff)
        const b11 = add(f11, backOff)
        const b01 = add(f01, backOff)
        const negN: Vec3 = [-n[0], -n[1], -n[2]]

        this.emitFlatQuad(backBucket, b10, b00, b01, b11, negN, backPartId)
        this.emitFlatQuad(backBucket, b00, b10, f10, f00, [-v[0], -v[1], -v[2]], backPartId)
        this.emitFlatQuad(backBucket, f01, f11, b11, b01, v, backPartId)
        this.emitFlatQuad(backBucket, b01, b00, f00, f01, [-u[0], -u[1], -u[2]], backPartId)
        this.emitFlatQuad(backBucket, f11, f10, b10, b11, u, backPartId)
      }
    })
  }

  /** Record a physical part placement entry for downstream structural auditing. */
  recordPart(part: AnatomyPartRecord): this {
    this.parts.push({
      name: part.name,
      assembly: part.assembly,
      sector: part.sector,
      ...(part.pieceId !== undefined ? { pieceId: part.pieceId } : {}),
      bounds: [
        part.bounds[0],
        part.bounds[1],
        part.bounds[2],
        part.bounds[3],
        part.bounds[4],
        part.bounds[5],
      ],
      ...(part.contact !== undefined ? { contact: part.contact } : {}),
      ...(part.expectedY !== undefined ? { expectedY: part.expectedY } : {}),
      ...(part.expectedZ !== undefined ? { expectedZ: part.expectedZ } : {}),
    })
    return this
  }

  /** Flatten all non-empty geometry groups into tight typed arrays and validate normals/finiteness. */
  finish(replacedAssemblyIds: readonly string[]): AnatomyPack {
    const nonEmpty: GroupBucket[] = []
    let totalVerts = 0
    let totalIndices = 0

    for (const bucket of this.groups.values()) {
      const vc = bucket.positions.length / 3
      const ic = bucket.indices.length
      if (vc === 0 || ic === 0) continue
      nonEmpty.push(bucket)
      totalVerts += vc
      totalIndices += ic
    }

    const positions = new Float32Array(totalVerts * 3)
    const normals = new Float32Array(totalVerts * 3)
    const uvs = new Float32Array(totalVerts * 2)
    const partIds = new Uint16Array(totalVerts)
    const indices = new Uint32Array(totalIndices)
    const outGroups: AnatomyMeshGroup[] = []

    let vertOffset = 0
    let triOffset = 0

    for (const bucket of nonEmpty) {
      const vertCount = bucket.positions.length / 3
      const triCount = bucket.indices.length / 3

      for (let i = 0; i < vertCount; i++) {
        const s3 = i * 3
        const d3 = (vertOffset + i) * 3
        const px = bucket.positions[s3]!
        const py = bucket.positions[s3 + 1]!
        const pz = bucket.positions[s3 + 2]!
        if (!Number.isFinite(px + py + pz)) {
          throw new Error(`Non-finite position in anatomy group ${bucket.id} at vertex ${i}`)
        }
        positions[d3] = px
        positions[d3 + 1] = py
        positions[d3 + 2] = pz

        const nx = bucket.normals[s3]!
        const ny = bucket.normals[s3 + 1]!
        const nz = bucket.normals[s3 + 2]!
        const nLen = Math.hypot(nx, ny, nz)
        if (!Number.isFinite(nLen) || nLen <= 1e-6 || Math.abs(nLen - 1) > 0.015) {
          throw new Error(`Non-unit normal (${nLen}) in anatomy group ${bucket.id} at vertex ${i}`)
        }
        normals[d3] = nx / nLen
        normals[d3 + 1] = ny / nLen
        normals[d3 + 2] = nz / nLen

        const s2 = i * 2
        const d2 = (vertOffset + i) * 2
        const u = bucket.uvs[s2]!
        const v = bucket.uvs[s2 + 1]!
        if (!Number.isFinite(u + v)) {
          throw new Error(`Non-finite UV in anatomy group ${bucket.id} at vertex ${i}`)
        }
        uvs[d2] = u
        uvs[d2 + 1] = v

        partIds[vertOffset + i] = bucket.partIds[i]!
      }

      const idxOffset = triOffset * 3
      for (let i = 0; i < bucket.indices.length; i++) {
        const localIdx = bucket.indices[i]!
        if (localIdx < 0 || localIdx >= vertCount) {
          throw new Error(`Out-of-range local index ${localIdx} in group ${bucket.id}`)
        }
        indices[idxOffset + i] = vertOffset + localIdx
      }

      outGroups.push({
        id: bucket.id,
        sector: bucket.sector,
        layer: bucket.layer,
        role: bucket.role,
        finish: bucket.finish,
        tint: bucket.tint,
        opacity: bucket.opacity,
        emissive: bucket.emissive,
        ...(bucket.pieceId !== undefined ? { pieceId: bucket.pieceId } : {}),
        ...(bucket.label !== undefined ? { label: { text: bucket.label.text, fg: bucket.label.fg } } : {}),
        vertOffset,
        vertCount,
        triOffset,
        triCount,
      })

      vertOffset += vertCount
      triOffset += triCount
    }

    return {
      version: 1,
      positions,
      normals,
      uvs,
      partIds,
      indices,
      groups: outGroups,
      replacedAssemblyIds: [...replacedAssemblyIds],
      parts: this.parts.map(p => ({ ...p, bounds: [...p.bounds] })),
    }
  }
}
