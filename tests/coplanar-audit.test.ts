import assert from 'node:assert/strict'
import test from 'node:test'
import { compileAnatomy } from '../src/anatomy/build-block.ts'
import { queens } from '../src/block.ts'
import { compileBlock } from '../src/sectors.ts'
import { compileSurfaces, type Vec3 } from '../src/surfaces.ts'

interface Pt2 {
  x: number
  y: number
}

interface IndexedTri {
  id: string
  n: Vec3
  p0: Vec3
  box: [number, number, number, number, number, number]
  verts: [Vec3, Vec3, Vec3]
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

function polyArea(pts: Pt2[]): number {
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
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0 ? [a, c, b] : [a, b, c]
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

function coplanarOverlapArea(a: IndexedTri, b: IndexedTri): number {
  if (a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2] < 0.99) return 0
  if (
    a.box[0] > b.box[3] + 1e-3 ||
    a.box[3] < b.box[0] - 1e-3 ||
    a.box[1] > b.box[4] + 1e-3 ||
    a.box[4] < b.box[1] - 1e-3 ||
    a.box[2] > b.box[5] + 1e-3 ||
    a.box[5] < b.box[2] - 1e-3
  ) {
    return 0
  }
  for (const v of b.verts) {
    const dist = (v[0] - a.p0[0]) * a.n[0] + (v[1] - a.p0[1]) * a.n[1] + (v[2] - a.p0[2]) * a.n[2]
    if (Math.abs(dist) > 1e-3) return 0
  }
  const [u, v] = buildBasis(a.n)
  const pa = ensureCCW2D([projectPt(a.verts[0], u, v), projectPt(a.verts[1], u, v), projectPt(a.verts[2], u, v)])
  const pb = ensureCCW2D([projectPt(b.verts[0], u, v), projectPt(b.verts[1], u, v), projectPt(b.verts[2], u, v)])
  let poly: Pt2[] = pa
  for (let i = 0; i < 3; i++) {
    poly = clipPolyHalfSpace(poly, pb[i]!, pb[(i + 1) % 3]!)
    if (poly.length < 3) return 0
  }
  return polyArea(poly)
}

function makeTriEntry(id: string, v0: Vec3, v1: Vec3, v2: Vec3, n: Vec3): IndexedTri {
  return {
    id,
    n,
    p0: v0,
    box: [
      Math.min(v0[0], v1[0], v2[0]),
      Math.min(v0[1], v1[1], v2[1]),
      Math.min(v0[2], v1[2], v2[2]),
      Math.max(v0[0], v1[0], v2[0]),
      Math.max(v0[1], v1[1], v2[1]),
      Math.max(v0[2], v1[2], v2[2]),
    ],
    verts: [v0, v1, v2],
  }
}

function collectOpaqueSurfaceTris(surfaces: ReturnType<typeof compileSurfaces>): IndexedTri[] {
  const out: IndexedTri[] = []
  for (const q of surfaces.quads) {
    if (q.opacity < 0.999) continue
    const [v0, v1, v2, v3] = q.verts
    out.push(makeTriEntry(q.id, v0, v1, v2, q.normal))
    out.push(makeTriEntry(q.id, v0, v2, v3, q.normal))
  }
  for (const t of surfaces.tris) {
    if (t.opacity < 0.999) continue
    const [v0, v1, v2] = t.verts
    out.push(makeTriEntry(t.id, v0, v1, v2, t.normal))
  }
  return out
}

test('compiled block has zero coplanar same-normal overlaps and preserves exterior facades', () => {
  const block = compileBlock(queens())
  const surfaces = compileSurfaces(block)
  const anatomy = compileAnatomy(block)
  const surfTris = collectOpaqueSurfaceTris(surfaces)

  // 1. Exterior facades remain intact
  assert.ok(surfaces.quads.length > 300, `expected > 300 surface quads, got ${surfaces.quads.length}`)
  const quadIds = new Set(surfaces.quads.map(q => q.id))
  for (const requiredId of [
    'laundry-w0-0-ext',
    'laundry-w1-0-ext',
    'laundry-w2-0-ext',
    'grocery-w0-0-ext',
    'grocery-w2-0-ext',
    'grocery-w3-0-ext',
    'apartment-w0-0-ext',
    'apartment-w2-0-ext',
    'apartment-w3-0-ext',
    'vestibule-w0-0-ext-hi',
    'landing-w2-0-ext',
  ]) {
    assert.ok(quadIds.has(requiredId), `expected exterior facade quad ${requiredId} to be emitted`)
  }

  // 2. Zero coplanar same-normal opaque surface-vs-surface overlaps
  const surfOverlaps: string[] = []
  for (let i = 0; i < surfTris.length; i++) {
    const a = surfTris[i]!
    for (let j = i + 1; j < surfTris.length; j++) {
      const b = surfTris[j]!
      if (a.id === b.id) continue
      const area = coplanarOverlapArea(a, b)
      if (area > 1e-4) surfOverlaps.push(`${a.id} vs ${b.id} (${area.toFixed(4)}m^2)`)
    }
  }
  assert.deepEqual(surfOverlaps, [], `unexpected surface-vs-surface coplanar overlaps: ${surfOverlaps.join(', ')}`)

  // 3. Zero coplanar same-normal opaque anatomy-vs-surface overlaps
  const anatOverlaps: string[] = []
  for (const g of anatomy.groups) {
    if (g.opacity < 0.999) continue
    for (let t = 0; t < g.triCount; t++) {
      const o = (g.triOffset + t) * 3
      const i0 = anatomy.indices[o]!
      const i1 = anatomy.indices[o + 1]!
      const i2 = anatomy.indices[o + 2]!
      const p0: Vec3 = [anatomy.positions[i0 * 3]!, anatomy.positions[i0 * 3 + 1]!, anatomy.positions[i0 * 3 + 2]!]
      const p1: Vec3 = [anatomy.positions[i1 * 3]!, anatomy.positions[i1 * 3 + 1]!, anatomy.positions[i1 * 3 + 2]!]
      const p2: Vec3 = [anatomy.positions[i2 * 3]!, anatomy.positions[i2 * 3 + 1]!, anatomy.positions[i2 * 3 + 2]!]
      const nx = anatomy.normals[i0 * 3]! + anatomy.normals[i1 * 3]! + anatomy.normals[i2 * 3]!
      const ny = anatomy.normals[i0 * 3 + 1]! + anatomy.normals[i1 * 3 + 1]! + anatomy.normals[i2 * 3 + 1]!
      const nz = anatomy.normals[i0 * 3 + 2]! + anatomy.normals[i1 * 3 + 2]! + anatomy.normals[i2 * 3 + 2]!
      const nl = Math.hypot(nx, ny, nz) || 1
      const anatTri = makeTriEntry(g.id, p0, p1, p2, [nx / nl, ny / nl, nz / nl])
      for (const st of surfTris) {
        const area = coplanarOverlapArea(anatTri, st)
        if (area > 1e-4) {
          anatOverlaps.push(`${g.id} vs ${st.id} (${area.toFixed(4)}m^2)`)
          break
        }
      }
    }
  }
  assert.deepEqual(anatOverlaps, [], `unexpected anatomy-vs-surface coplanar overlaps: ${anatOverlaps.slice(0, 10).join(', ')}`)
})
