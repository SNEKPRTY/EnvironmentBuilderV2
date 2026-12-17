import type { CompiledSurfaces, Vec3 } from '../surfaces.ts'
import type { AnatomyMeshGroup, AnatomyPack } from './mesh-codec.ts'

const PLANE_TOL = 1e-3
const NORMAL_DOT_MIN = 0.99
const MIN_BEHIND_DIST = 2e-3
const RECESS_M = 0.004
const MIN_OVERLAP_AREA = 1e-5
const FULL_COVER_RATIO = 0.98

interface SurfTriEntry {
  n: Vec3
  p0: Vec3
  box: [number, number, number, number, number, number]
  verts: [Vec3, Vec3, Vec3]
}

interface Pt2 {
  x: number
  y: number
}

function buildBasis(n: Vec3): [Vec3, Vec3] {
  const up: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const ux = up[1] * n[2] - up[2] * n[1]
  const uy = up[2] * n[0] - up[0] * n[2]
  const uz = up[0] * n[1] - up[1] * n[0]
  const ul = Math.hypot(ux, uy, uz) || 1
  const u: Vec3 = [ux / ul, uy / ul, uz / ul]
  const v: Vec3 = [
    n[1] * u[2] - n[2] * u[1],
    n[2] * u[0] - n[0] * u[2],
    n[0] * u[1] - n[1] * u[0],
  ]
  return [u, v]
}

function projectPt(p: Vec3, u: Vec3, v: Vec3): Pt2 {
  return {
    x: p[0] * u[0] + p[1] * u[1] + p[2] * u[2],
    y: p[0] * v[0] + p[1] * v[1] + p[2] * v[2],
  }
}

function tri2DArea(pts: Pt2[]): number {
  let sum = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!
    const b = pts[(i + 1) % pts.length]!
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) * 0.5
}

function ensureCCW2D(tri: [Pt2, Pt2, Pt2]): [Pt2, Pt2, Pt2] {
  const [a, b, c] = tri
  const signed2 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  return signed2 < 0 ? [a, c, b] : [a, b, c]
}

function clipPolyHalfSpace(poly: Pt2[], a: Pt2, b: Pt2): Pt2[] {
  const out: Pt2[] = []
  const ex = b.x - a.x
  const ey = b.y - a.y
  const side = (p: Pt2) => ex * (p.y - a.y) - ey * (p.x - a.x)
  const intersect = (p: Pt2, q: Pt2): Pt2 => {
    const dp = side(p)
    const dq = side(q)
    const denom = dp - dq
    const t = Math.abs(denom) > 1e-12 ? dp / denom : 0
    return { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) }
  }
  for (let i = 0; i < poly.length; i++) {
    const c = poly[i]!
    const d = poly[(i + 1) % poly.length]!
    const cIn = side(c) >= -1e-6
    const dIn = side(d) >= -1e-6
    if (dIn) {
      if (!cIn) out.push(intersect(c, d))
      out.push(d)
    } else if (cIn) {
      out.push(intersect(c, d))
    }
  }
  return out
}

function overlapArea2D(aPts: [Pt2, Pt2, Pt2], bPts: [Pt2, Pt2, Pt2]): number {
  let poly: Pt2[] = aPts
  for (let i = 0; i < 3; i++) {
    poly = clipPolyHalfSpace(poly, bPts[i]!, bPts[(i + 1) % 3]!)
    if (poly.length < 3) return 0
  }
  return tri2DArea(poly)
}

function triBox(a: Vec3, b: Vec3, c: Vec3): [number, number, number, number, number, number] {
  return [
    Math.min(a[0], b[0], c[0]),
    Math.min(a[1], b[1], c[1]),
    Math.min(a[2], b[2], c[2]),
    Math.max(a[0], b[0], c[0]),
    Math.max(a[1], b[1], c[1]),
    Math.max(a[2], b[2], c[2]),
  ]
}

function buildSurfaceIndex(surfaces: CompiledSurfaces): SurfTriEntry[] {
  const list: SurfTriEntry[] = []
  const pushTri = (a: Vec3, b: Vec3, c: Vec3, n: Vec3) => {
    list.push({ n, p0: a, box: triBox(a, b, c), verts: [a, b, c] })
  }
  for (const q of surfaces.quads) {
    if (q.opacity < 0.999) continue
    const [v0, v1, v2, v3] = q.verts
    pushTri(v0, v1, v2, q.normal)
    pushTri(v0, v2, v3, q.normal)
    if (q.doubleSided) {
      const neg: Vec3 = [-q.normal[0], -q.normal[1], -q.normal[2]]
      pushTri(v0, v2, v1, neg)
      pushTri(v0, v3, v2, neg)
    }
  }
  for (const t of surfaces.tris) {
    if (t.opacity < 0.999) continue
    const [v0, v1, v2] = t.verts
    pushTri(v0, v1, v2, t.normal)
  }
  return list
}

function collectPartBoxes(pack: AnatomyPack): Map<number, [number, number, number, number, number, number]> {
  const boxes = new Map<number, [number, number, number, number, number, number]>()
  const vertCount = pack.partIds.length
  for (let i = 0; i < vertCount; i++) {
    const pid = pack.partIds[i]!
    const x = pack.positions[i * 3]!
    const y = pack.positions[i * 3 + 1]!
    const z = pack.positions[i * 3 + 2]!
    let box = boxes.get(pid)
    if (!box) {
      box = [x, y, z, x, y, z]
      boxes.set(pid, box)
    } else {
      if (x < box[0]) box[0] = x
      if (y < box[1]) box[1] = y
      if (z < box[2]) box[2] = z
      if (x > box[3]) box[3] = x
      if (y > box[4]) box[4] = y
      if (z > box[5]) box[5] = z
    }
  }
  return boxes
}

/**
 * Eliminate z-fighting between compiled anatomy solids and opaque architectural sector surfaces.
 *
 * Buried coplanar back/mounting faces (whose solid part centroid sits strictly behind an opaque
 * same-normal architectural surface) are culled on static groups when fully covered, or recessed
 * 4 mm inward along `-N_S` on partially covered or movable `pieceId` groups.
 */
export function cullCoplanarBuriedFaces(pack: AnatomyPack, surfaces: CompiledSurfaces): AnatomyPack {
  const surfTris = buildSurfaceIndex(surfaces)
  if (!surfTris.length || !pack.groups.length) return pack

  const partBoxes = collectPartBoxes(pack)
  const outPositions: number[] = []
  const outNormals: number[] = []
  const outUvs: number[] = []
  const outPartIds: number[] = []
  const outIndices: number[] = []
  const outGroups: AnatomyMeshGroup[] = []

  const vertAt = (idx: number): Vec3 => [
    pack.positions[idx * 3]!,
    pack.positions[idx * 3 + 1]!,
    pack.positions[idx * 3 + 2]!,
  ]

  for (const g of pack.groups) {
    const vertOffset = outPositions.length / 3
    const triOffset = outIndices.length / 3
    const vertCache = new Map<string, number>()

    const emitVertex = (oldIdx: number, sx: number, sy: number, sz: number): number => {
      const kx = Math.round(sx * 1e5)
      const ky = Math.round(sy * 1e5)
      const kz = Math.round(sz * 1e5)
      const key = kx === 0 && ky === 0 && kz === 0 ? `${oldIdx}` : `${oldIdx}:${kx},${ky},${kz}`
      const hit = vertCache.get(key)
      if (hit !== undefined) return hit
      const newIdx = outPositions.length / 3
      vertCache.set(key, newIdx)
      outPositions.push(
        pack.positions[oldIdx * 3]! + sx,
        pack.positions[oldIdx * 3 + 1]! + sy,
        pack.positions[oldIdx * 3 + 2]! + sz,
      )
      outNormals.push(
        pack.normals[oldIdx * 3]!,
        pack.normals[oldIdx * 3 + 1]!,
        pack.normals[oldIdx * 3 + 2]!,
      )
      outUvs.push(pack.uvs[oldIdx * 2]!, pack.uvs[oldIdx * 2 + 1]!)
      outPartIds.push(pack.partIds[oldIdx]!)
      return newIdx
    }

    for (let t = 0; t < g.triCount; t++) {
      const o = (g.triOffset + t) * 3
      const i0 = pack.indices[o]!
      const i1 = pack.indices[o + 1]!
      const i2 = pack.indices[o + 2]!

      let shift: Vec3 | null = null
      let culled = false

      if (g.opacity >= 0.999) {
        const p0 = vertAt(i0)
        const p1 = vertAt(i1)
        const p2 = vertAt(i2)
        const nxRaw = pack.normals[i0 * 3]! + pack.normals[i1 * 3]! + pack.normals[i2 * 3]!
        const nyRaw = pack.normals[i0 * 3 + 1]! + pack.normals[i1 * 3 + 1]! + pack.normals[i2 * 3 + 1]!
        const nzRaw = pack.normals[i0 * 3 + 2]! + pack.normals[i1 * 3 + 2]! + pack.normals[i2 * 3 + 2]!
        const nl = Math.hypot(nxRaw, nyRaw, nzRaw)
        if (nl > 1e-6) {
          const nx = nxRaw / nl
          const ny = nyRaw / nl
          const nz = nzRaw / nl
          const tb = triBox(p0, p1, p2)

          let covArea = 0
          let triArea = -1
          let bestSurf: SurfTriEntry | null = null
          let bestArea = 0
          let u: Vec3 = [1, 0, 0]
          let v: Vec3 = [0, 0, 1]
          let tri2D: [Pt2, Pt2, Pt2] | null = null

          for (const st of surfTris) {
            if (nx * st.n[0] + ny * st.n[1] + nz * st.n[2] < NORMAL_DOT_MIN) continue
            if (
              tb[0] > st.box[3] + PLANE_TOL ||
              tb[3] < st.box[0] - PLANE_TOL ||
              tb[1] > st.box[4] + PLANE_TOL ||
              tb[4] < st.box[1] - PLANE_TOL ||
              tb[2] > st.box[5] + PLANE_TOL ||
              tb[5] < st.box[2] - PLANE_TOL
            ) {
              continue
            }
            const d0 = (p0[0] - st.p0[0]) * st.n[0] + (p0[1] - st.p0[1]) * st.n[1] + (p0[2] - st.p0[2]) * st.n[2]
            if (Math.abs(d0) > PLANE_TOL) continue
            const d1 = (p1[0] - st.p0[0]) * st.n[0] + (p1[1] - st.p0[1]) * st.n[1] + (p1[2] - st.p0[2]) * st.n[2]
            if (Math.abs(d1) > PLANE_TOL) continue
            const d2 = (p2[0] - st.p0[0]) * st.n[0] + (p2[1] - st.p0[1]) * st.n[1] + (p2[2] - st.p0[2]) * st.n[2]
            if (Math.abs(d2) > PLANE_TOL) continue

            if (!tri2D) {
              ;[u, v] = buildBasis(st.n)
              tri2D = ensureCCW2D([projectPt(p0, u, v), projectPt(p1, u, v), projectPt(p2, u, v)])
              triArea = tri2DArea(tri2D)
            }
            if (triArea <= 1e-10) break
            const st2D = ensureCCW2D([
              projectPt(st.verts[0], u, v),
              projectPt(st.verts[1], u, v),
              projectPt(st.verts[2], u, v),
            ])
            const area = overlapArea2D(tri2D, st2D)
            if (area > 0) {
              covArea += area
              if (area > bestArea) {
                bestArea = area
                bestSurf = st
              }
            }
          }

          if (bestSurf && triArea > 1e-10 && covArea > MIN_OVERLAP_AREA) {
            const pBox = partBoxes.get(pack.partIds[i0]!)
            if (pBox) {
              const cx = (pBox[0] + pBox[3]) * 0.5
              const cy = (pBox[1] + pBox[4]) * 0.5
              const cz = (pBox[2] + pBox[5]) * 0.5
              const dc =
                (cx - bestSurf.p0[0]) * bestSurf.n[0] +
                (cy - bestSurf.p0[1]) * bestSurf.n[1] +
                (cz - bestSurf.p0[2]) * bestSurf.n[2]
              if (dc < -MIN_BEHIND_DIST) {
                if (!g.pieceId && covArea >= triArea * FULL_COVER_RATIO) {
                  culled = true
                } else {
                  shift = [
                    -bestSurf.n[0] * RECESS_M,
                    -bestSurf.n[1] * RECESS_M,
                    -bestSurf.n[2] * RECESS_M,
                  ]
                }
              }
            }
          }
        }
      }

      if (culled) continue
      const sx = shift ? shift[0] : 0
      const sy = shift ? shift[1] : 0
      const sz = shift ? shift[2] : 0
      outIndices.push(
        emitVertex(i0, sx, sy, sz),
        emitVertex(i1, sx, sy, sz),
        emitVertex(i2, sx, sy, sz),
      )
    }

    const vertCount = outPositions.length / 3 - vertOffset
    const triCount = outIndices.length / 3 - triOffset
    if (vertCount > 0 && triCount > 0) {
      outGroups.push({
        ...g,
        vertOffset,
        vertCount,
        triOffset,
        triCount,
      })
    }
  }

  return {
    version: pack.version,
    positions: new Float32Array(outPositions),
    normals: new Float32Array(outNormals),
    uvs: new Float32Array(outUvs),
    partIds: new Uint16Array(outPartIds),
    indices: new Uint32Array(outIndices),
    groups: outGroups,
    replacedAssemblyIds: [...pack.replacedAssemblyIds],
    parts: pack.parts.map(p => ({ ...p, bounds: [...p.bounds] })),
  }
}
