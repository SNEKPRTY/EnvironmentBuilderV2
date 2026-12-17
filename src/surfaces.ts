import { usesOrchard, isRoom, pointInSector, sectorLayer } from './scene.ts'
import { createHash } from 'node:crypto'
import type { Block, Bounds, Point, Portal, Sector, SurfaceStyle } from './sectors.ts'
import { defaultMaterialTints } from './automata/materials.ts'

export type Vec3 = [number, number, number]
export const DEFAULT_SURFACE_SCALE = 0.5

export interface SurfaceQuad {
  id: string
  sector: string
  region: string
  layer: number
  exposure?: 'inside' | 'outside' | 'track'
  role: 'floor' | 'ceiling' | 'wall' | 'wall-lower' | 'wall-upper' | 'wall-mid' | 'sign' | 'canopy'
  pieceId?: string
  verts: [Vec3, Vec3, Vec3, Vec3]
  normal: Vec3
  uv: [[number, number], [number, number], [number, number], [number, number]]
  material: string
  tint: number
  scale: number
  condition: 'pristine' | 'weathered' | 'worn'
  atlas: 'residual' | 'rgb'
  signKey?: string
  opacity: number
  emissive: number
  doubleSided?: boolean
}

export interface SurfaceTri {
  id: string
  sector: string
  region: string
  layer: number
  exposure?: 'inside' | 'outside' | 'track'
  role: 'floor' | 'ceiling'
  pieceId?: string
  verts: [Vec3, Vec3, Vec3]
  normal: Vec3
  uv: [[number, number], [number, number], [number, number]]
  material: string
  tint: number
  scale: number
  condition: 'pristine' | 'weathered' | 'worn'
  atlas: 'residual' | 'rgb'
  opacity: number
  emissive: number
}

export interface CompiledSurfaces {
  version: '1.0'
  revision: string
  quads: SurfaceQuad[]
  tris: SurfaceTri[]
  fallbackAssemblyIds: string[]
  sectorAssemblies?: string[]
}

const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}

function floorAt(s: Sector, [x, z]: Point): number {
  return s.floor + (s.slope ? s.slope[0] * (x - s.loop[0]![0]) + s.slope[1] * (z - s.loop[0]![1]) : 0)
}

function ceilingAt(s: Sector, [x, z]: Point): number {
  return s.ceiling + (s.ceilingSlope ? s.ceilingSlope[0] * (x - s.loop[0]![0]) + s.ceilingSlope[1] * (z - s.loop[0]![1]) : 0)
}

const HARMONIZED_V1_TINTS: Record<number, number> = {
  0x58535d: 0x464a54,
  0xa6b0b3: 0xb0aba0,
  0xa3abb0: 0xb0aba0,
  0x959ea2: 0xa49f95,
  0x8e9599: 0xa49f95,
  0x8c9298: 0xa09b91,
  0xb6c4bf: 0xb8b2a6,
  0xc2cbc8: 0xc2bcb0,
  0xba7045: 0x86603c,
  0xa86742: 0x7e5a38,
  0x8c563a: 0x725034,
  0xdfd0bc: 0xdcd0be,
  0xe2d4c2: 0xdcd0be,
  0xd9ceb8: 0xdcd0be,
  0xd8ccb8: 0xd6cab8,
  0xd8cab8: 0xd6cab8,
  0xd2c8bc: 0xd4c8b8,
  0xd8cec2: 0xdcd0be,
  0xcfdce0: 0xd0d4d2,
  0xfdcbb0: 0xdcd0be,
  0x9e4539: 0x9c4d3f,
  0x9a483a: 0x9c4d3f,
  0x8c4c45: 0x8d4c40,
  0x78484f: 0x78504a,
  0x9c5b43: 0xa8694a,
  0x60545f: 0x6e6764,
  0x5c535e: 0x6e6764,
  0x7f708a: 0x7d838a,
  0xb6cfd1: 0xc2d2d4,
  0xbcced4: 0xc2d2d4,
  0x363a42: 0x454b54,
  0x2d323a: 0x343a42,
  0xea4f36: 0xc84a38,
  0xf9c22b: 0xe8b532,
}

function harmonizeTint(material: string, rawTint: number): number {
  if (rawTint === 0xcd683d) return material === 'brick' ? 0xa8694a : 0x88623e
  if (rawTint === 0x966c6c) return material === 'brick' ? 0x8a5b54 : 0x8c684a
  if (rawTint === 0x694f62) return material === 'brick' ? 0x78504a : 0x725034
  if (rawTint === 0x9babb2) return material === 'stucco' ? 0x8c9ca6 : 0xb0aba0
  if (rawTint === 0xc7dcd0) return material === 'asphalt' ? 0xd9d7cf : 0xcad0ce
  return HARMONIZED_V1_TINTS[rawTint] ?? rawTint
}

function surfaceStyle(orchard: boolean, style: SurfaceStyle | undefined, fallbackMaterial: string, tintOverride?: number) {
  const material = style?.material ?? fallbackMaterial
  const rawTint = style?.tint ?? tintOverride ?? defaultMaterialTints[material] ?? 0xb0aba0
  return {
    material,
    tint: orchard ? harmonizeTint(material, rawTint) : rawTint,
    scale: style?.scale ?? DEFAULT_SURFACE_SCALE,
    panU: style?.panU ?? 0,
    panV: style?.panV ?? 0,
    peg: style?.peg ?? 'bottom',
    condition: style?.condition ?? 'weathered',
    atlas: style?.atlas ?? 'residual',
    signKey: style?.signKey,
    opacity: style?.opacity ?? 1,
    emissive: style?.emissive ?? 0,
  }
}

function cross2(a: Point, b: Point, c: Point) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function samePt(a: Point, b: Point) {
  return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9
}

function pointInTri(p: Point, a: Point, b: Point, c: Point) {
  if (samePt(p, a) || samePt(p, b) || samePt(p, c)) return false
  const c1 = cross2(a, b, p)
  const c2 = cross2(b, c, p)
  const c3 = cross2(c, a, p)
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9
}

// Merge polygon holes into the outer loop using visible bridge diagonals, then ear-clip.
function triangulatePolygon(outer: Point[], holes: Point[][] = []): [Point, Point, Point][] {
  let ring: Point[] = outer.map(p => [p[0], p[1]])
  const sortedHoles = [...holes].sort((a, b) => Math.max(...b.map(p => p[0])) - Math.max(...a.map(p => p[0])))
  for (const hole of sortedHoles) {
    let hi = 0
    for (let i = 1; i < hole.length; i++) if (hole[i]![0] > hole[hi]![0]) hi = i
    const hx = hole[hi]![0]
    const hy = hole[hi]![1]
    let bestIdx = 0
    let bestDist = Infinity
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!
      const d = Math.hypot(a[0] - hx, a[1] - hy)
      if (a[0] >= hx - 1e-7 && d < bestDist) {
        bestDist = d
        bestIdx = i
      } else if (bestDist === Infinity && Math.abs(b[1] - a[1]) > 1e-7) {
        const d2 = Math.hypot(a[0] - hx, a[1] - hy)
        if (d2 < bestDist) { bestDist = d2; bestIdx = i }
      }
    }
    const orderedHole: Point[] = []
    for (let k = 0; k < hole.length; k++) orderedHole.push(hole[(hi + k) % hole.length]!)
    ring = [
      ...ring.slice(0, bestIdx + 1),
      ...orderedHole,
      orderedHole[0]!,
      ring[bestIdx]!,
      ...ring.slice(bestIdx + 1),
    ]
  }
  const tris: [Point, Point, Point][] = []
  const idx = ring.map((_, i) => i)
  let guard = 0
  while (idx.length > 3 && guard++ < ring.length * ring.length) {
    let clipped = false
    for (let k = 0; k < idx.length; k++) {
      const ia = idx[(k + idx.length - 1) % idx.length]!
      const ib = idx[k]!
      const ic = idx[(k + 1) % idx.length]!
      const a = ring[ia]!, b = ring[ib]!, c = ring[ic]!
      if (cross2(a, b, c) <= 1e-9) continue
      let blocked = false
      for (let m = 0; m < idx.length; m++) {
        const im = idx[m]!
        if (im === ia || im === ib || im === ic) continue
        if (pointInTri(ring[im]!, a, b, c)) { blocked = true; break }
      }
      if (blocked) continue
      tris.push([a, b, c])
      idx.splice(k, 1)
      clipped = true
      break
    }
    if (!clipped) break
  }
  if (idx.length === 3) tris.push([ring[idx[0]!]!, ring[idx[1]!]!, ring[idx[2]!]!])
  return tris
}

function extentsOf(s: Sector): [number, number, number, number] {
  const xs = s.loop.map(p => p[0])
  const zs = s.loop.map(p => p[1])
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)]
}

function exposedWallIntervals(
  s: Sector,
  mx: number,
  mz: number,
  outward: Vec3,
  y0: number,
  y1: number,
  sectors: Sector[],
  sectorTops: Map<string, number>,
  orchard: boolean,
): [number, number][] {
  if (y1 - y0 <= 0.02) return []
  const px = mx + outward[0] * 0.05
  const pz = mz + outward[2] * 0.05
  const blocked: [number, number][] = []
  for (const other of sectors) {
    if (other.id === s.id || other.kind === 'outside' || other.kind === 'rail') continue
    if (!pointInSector(other, px, pz)) continue
    const lo = !orchard ? floorAt(other, [px, pz]) : other.kind === 'step' || (other.kind === 'interior' && other.floor < 3) ? 0 : other.floor
    const hi = orchard ? sectorTops.get(other.id) ?? other.ceiling : ceilingAt(other, [px, pz])
    if (hi > lo) blocked.push([lo, hi])
  }
  if (!blocked.length) return [[y0, y1]]
  blocked.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const [lo, hi] of blocked) {
    const prev = merged[merged.length - 1]
    // Merge overlapping stories and <= 0.3m inter-story floor/ceiling slabs
    if (prev && lo <= prev[1] + 0.3) prev[1] = Math.max(prev[1], hi)
    else merged.push([lo, hi])
  }
  let spans: [number, number][] = [[y0, y1]]
  for (const [b0, b1] of merged) {
    const next: [number, number][] = []
    for (const [a, b] of spans) {
      if (b1 <= a + 0.02 || b0 >= b - 0.02) {
        next.push([a, b])
      } else {
        if (b0 > a + 0.02) next.push([a, b0])
        if (b1 < b - 0.02) next.push([b1, b])
      }
    }
    spans = next
    if (!spans.length) break
  }
  return spans.filter(([a, b]) => b - a > 0.02)
}

// Keep IDs stable when unrelated sectors are added. The transport limits
// names to 64 characters, and a piece may already own the readable name.
export function sectorAssemblyIds(block: Block): string[] {
  const used = new Set(block.pieces.map(p => p.id))
  return block.sectors.map(s => {
    let id = 'sector-' + s.id
    for (let i = 0; id.length > 64 || used.has(id); i++) {
      id = 'sector-' + createHash('sha256').update(s.id + '/' + i).digest('hex').slice(0, 32)
    }
    used.add(id)
    return id
  })
}

export function compileSurfaces(block: Block): CompiledSurfaces {
  const orchard = usesOrchard(block)
  const styleOf = surfaceStyle.bind(null, orchard)
  const quads: SurfaceQuad[] = []
  const tris: SurfaceTri[] = []
  const fallbackAssemblyIds = new Set<string>()
  const byId = new Map(block.sectors.map(s => [s.id, s]))

  function pushQuad(q: SurfaceQuad) {
    quads.push(q)
  }

  function wallQuad(
    id: string,
    sector: string,
    region: string,
    layer: number,
    role: SurfaceQuad['role'],
    a: Point,
    b: Point,
    y0: number,
    y1: number,
    normal: Vec3,
    st: ReturnType<typeof styleOf>,
    uOrigin = 0,
    yRef = 0,
    pieceId?: string,
    doubleSided = false,
  ) {
    if (y1 - y0 <= 1e-5) return
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len <= 1e-5) return
    const v0 = st.peg === 'top' ? y0 - y1 + st.panV : y0 - yRef + st.panV
    const v1 = st.peg === 'top' ? st.panV : y1 - yRef + st.panV
    const u0 = uOrigin + st.panU
    const u1 = uOrigin + len + st.panU
    pushQuad({
      id,
      sector,
      region,
      layer,
      role,
      ...(pieceId ? { pieceId } : {}),
      verts: [
        [a[0], y0, a[1]],
        [b[0], y0, b[1]],
        [b[0], y1, b[1]],
        [a[0], y1, a[1]],
      ],
      normal,
      uv: [[u0, v0], [u1, v0], [u1, v1], [u0, v1]],
      material: st.material,
      tint: st.tint,
      scale: st.scale,
      condition: st.condition,
      atlas: st.atlas,
      ...(st.signKey ? { signKey: st.signKey } : {}),
      opacity: st.opacity,
      emissive: st.emissive,
      ...(doubleSided ? { doubleSided: true } : {}),
    })
  }

  // 1. Walkable floors, ceilings, stair risers, road markings & elevated rail deck
  for (const s of block.sectors) {
    const layer = sectorLayer(s, orchard)
    if (s.walkable) {
      if (orchard) fallbackAssemblyIds.add('floor-' + s.id)
      const st = styleOf(s.floorSurface, s.material, orchard && s.id === 'sidewalk' ? 0xb0aba0 : undefined)
      const [dx, dz] = s.slope ?? [0, 0]
      const normal = unit([-dx, 1, -dz])
      const triangles = triangulatePolygon(s.loop, s.holes)
      triangles.forEach(([p0, p1, p2], ti) => {
        const y0 = floorAt(s, p0), y1 = floorAt(s, p1), y2 = floorAt(s, p2)
        tris.push({
          id: `floor-${s.id}-t${ti}`,
          sector: s.id,
          region: s.region,
          layer,
          role: 'floor',
          verts: [
            [p0[0], y0, p0[1]],
            [p1[0], y1, p1[1]],
            [p2[0], y2, p2[1]],
          ],
          normal,
          uv: [
            [p0[0] + st.panU, p0[1] + st.panV],
            [p1[0] + st.panU, p1[1] + st.panV],
            [p2[0] + st.panU, p2[1] + st.panV],
          ],
          material: st.material,
          tint: st.tint,
          scale: st.scale,
          condition: st.condition,
          atlas: st.atlas,
          opacity: st.opacity,
          emissive: st.emissive,
        })
      })
      if (orchard && s.kind === 'step') {
        const [x, z, X] = extentsOf(s)
        const rise = styleOf(s.wallSurface, 'wood', 0x7d5837)
        wallQuad(`riser-${s.id}`, s.id, s.region, layer, 'wall-lower', [x, z], [X, z], Math.max(0, s.floor - 0.2), s.floor, [0, 0, -1], rise, x, s.floor - 0.2)
      }
    }

    if (isRoom(s.kind) || (orchard && s.id === 'vestibule')) {
      const ceilStyle = styleOf(s.ceilingSurface, 'plaster', 0xdcd0be)
      const [cdx, cdz] = s.ceilingSlope ?? [0, 0]
      const normal = unit([cdx, -1, cdz])
      const triangles = triangulatePolygon(s.loop, s.holes)
      triangles.forEach(([p0, p1, p2], ti) => {
        tris.push({
          id: `ceil-${s.id}-t${ti}`,
          sector: s.id,
          region: s.region,
          layer,
          role: 'ceiling',
          verts: [
            [p0[0], ceilingAt(s, p0), p0[1]],
            [p2[0], ceilingAt(s, p2), p2[1]],
            [p1[0], ceilingAt(s, p1), p1[1]],
          ],
          normal,
          uv: [
            [p0[0] + ceilStyle.panU, p0[1] + ceilStyle.panV],
            [p2[0] + ceilStyle.panU, p2[1] + ceilStyle.panV],
            [p1[0] + ceilStyle.panU, p1[1] + ceilStyle.panV],
          ],
          material: ceilStyle.material,
          tint: ceilStyle.tint,
          scale: ceilStyle.scale,
          condition: ceilStyle.condition,
          atlas: ceilStyle.atlas,
          opacity: ceilStyle.opacity,
          emissive: ceilStyle.emissive,
        })
      })
    }

    if (orchard && s.id === 'sidewalk') {
      const [x, z, X] = extentsOf(s)
      const curbStyle = styleOf(undefined, 'concrete', 0xb8b2a6)
      wallQuad('sidewalk-curb', s.id, s.region, 0, 'wall-lower', [x, z], [X, z], 0, s.floor + 0.015, [0, 0, -1], curbStyle, x, 0)
      // Subtle top curb cap strip
      pushQuad({
        id: 'sidewalk-curb-cap',
        sector: s.id,
        region: s.region,
        layer: 0,
        role: 'floor',
        verts: [[x, s.floor + 0.015, z], [X, s.floor + 0.015, z], [X, s.floor + 0.015, z + 0.22], [x, s.floor + 0.015, z + 0.22]],
        normal: [0, 1, 0],
        uv: [[x, z], [X, z], [X, z + 0.22], [x, z + 0.22]],
        material: 'concrete',
        tint: 0xc2bcb0,
        scale: DEFAULT_SURFACE_SCALE,
        condition: 'weathered',
        atlas: 'residual',
        opacity: 1,
        emissive: 0,
      })
    }

    if (orchard && s.id === 'street') {
      const [x, z, X] = extentsOf(s)
      const laneZ = z + 3.5
      for (let u = x + 0.8; u < X - 2; u += 3.6) {
        pushQuad({
          id: `street-dash-${Math.round((u - x) * 10)}`,
          sector: s.id,
          region: s.region,
          layer: 0,
          role: 'floor',
          verts: [[u, 0.008, laneZ - 0.07], [u + 1.85, 0.008, laneZ - 0.07], [u + 1.85, 0.008, laneZ + 0.07], [u, 0.008, laneZ + 0.07]],
          normal: [0, 1, 0],
          uv: [[u, 0], [u + 1.85, 0], [u + 1.85, 0.14], [u, 0.14]],
          material: 'asphalt',
          tint: 0xe8b532,
          scale: DEFAULT_SURFACE_SCALE,
          condition: 'worn',
          atlas: 'residual',
          opacity: 1,
          emissive: 0,
        })
      }
      for (const curb of [x + 0.5, X - 5]) {
        for (let i = 0; i < 6; i++) {
          const cz = z + 0.75 + i
          pushQuad({
            id: `crosswalk-${Math.round(curb)}-${i}`,
            sector: s.id,
            region: s.region,
            layer: 0,
            role: 'floor',
            verts: [[curb, 0.008, cz], [curb + 4.2, 0.008, cz], [curb + 4.2, 0.008, cz + 0.42], [curb, 0.008, cz + 0.42]],
            normal: [0, 1, 0],
            uv: [[curb, cz], [curb + 4.2, cz], [curb + 4.2, cz + 0.42], [curb, cz + 0.42]],
            material: 'asphalt',
            tint: 0xd9d7cf,
            scale: DEFAULT_SURFACE_SCALE,
            condition: 'worn',
            atlas: 'residual',
            opacity: 1,
            emissive: 0,
          })
        }
      }
    }

    if (s.kind === 'rail') {
      const [x, z, X, Z] = extentsOf(s)
      const deckStyle = styleOf(s.floorSurface, 'steel', 0x454b54)
      pushQuad({
        id: 'rail-deck-top',
        sector: s.id,
        region: s.region,
        layer: 2,
        role: 'floor',
        verts: [[x, s.floor, z], [X, s.floor, z], [X, s.floor, Z], [x, s.floor, Z]],
        normal: [0, 1, 0],
        uv: [[x, z], [X, z], [X, Z], [x, Z]],
        material: deckStyle.material,
        tint: deckStyle.tint,
        scale: deckStyle.scale,
        condition: deckStyle.condition,
        atlas: 'residual',
        opacity: 1,
        emissive: 0,
      })
      pushQuad({
        id: 'rail-deck-underside',
        sector: s.id,
        region: s.region,
        layer: 2,
        role: 'ceiling',
        verts: [[x, s.floor - 0.65, z], [x, s.floor - 0.65, Z], [X, s.floor - 0.65, Z], [X, s.floor - 0.65, z]],
        normal: [0, -1, 0],
        uv: [[x, z], [x, Z], [X, Z], [X, z]],
        material: 'steel',
        tint: 0x343a42,
        scale: DEFAULT_SURFACE_SCALE,
        condition: 'weathered',
        atlas: 'residual',
        opacity: 1,
        emissive: 0,
      })
      wallQuad('rail-girder-north', s.id, s.region, 2, 'wall', [x, z], [X, z], s.floor - 0.65, s.floor + 0.12, [0, 0, -1], deckStyle, x, s.floor - 0.65)
      wallQuad('rail-girder-south', s.id, s.region, 2, 'wall', [X, Z], [x, Z], s.floor - 0.65, s.floor + 0.12, [0, 0, 1], deckStyle, x, s.floor - 0.65)
    }
  }

  // 2. Architectural walls & portal splits from block.walls
  const portalsById = new Map<string, Portal>(block.portals.map(p => [p.id, p]))
  const emittedPortals = new Set<string>()
  const vestibuleSector = byId.get('vestibule')
  const sectorTops = new Map<string, number>()
  for (const sec of block.sectors) {
    let top = sec.ceiling
    if (!orchard) { sectorTops.set(sec.id, top); continue }
    if (sec.id === 'laundry') top = Math.max(top, 9.6)
    else if (sec.id === 'apartment') top = Math.max(top, sec.ceiling + 3)
    else if ((sec.id === 'vestibule' || sec.id === 'landing' || sec.kind === 'step') && vestibuleSector) {
      top = Math.max(top, vestibuleSector.ceiling + 3)
    } else if (sec.kind === 'facade') {
      top = Math.max(top, 9.27)
    }
    sectorTops.set(sec.id, top)
  }

  for (const w of block.walls) {
    const s = byId.get(w.sector)
    if (!s || s.kind === 'outside' || s.kind === 'rail') continue
    const layer = sectorLayer(s, orchard)
    const dx = w.b[0] - w.a[0]
    const dz = w.b[1] - w.a[1]
    const inward = unit([-dz, 0, dx])
    const outward: Vec3 = [-inward[0], 0, -inward[2]]
    const uBase = Math.abs(dx) >= Math.abs(dz) ? Math.min(w.a[0], w.b[0]) : Math.min(w.a[1], w.b[1])
    const yFloor = Math.min(floorAt(s, w.a), floorAt(s, w.b))
    const yCeil = s.ceiling
    const isInterior = isRoom(s.kind) || (orchard && s.id === 'vestibule')
    const intWallStyle = styleOf(w.surface ?? s.wallSurface, isInterior ? 'plaster' : s.material)
    const portal = w.portal ? portalsById.get(w.portal) : undefined
    const abovePortals = (w.above ?? []).map(id => portalsById.get(id)!).filter(Boolean)
    const otherSector = portal ? byId.get(portal.from === s.id ? portal.to : portal.from) : undefined

    // Interior walls facing inside the sector
    if (isInterior) {
      const openings = [portal, ...abovePortals].filter((p): p is Portal => Boolean(p)).sort((p, q) => p.bottom - q.bottom)
      if (!openings.length) {
        wallQuad(`${w.id}-int`, s.id, s.region, layer, 'wall', w.a, w.b, yFloor, yCeil, inward, intWallStyle, uBase, yFloor)
      } else {
        let cursor = yFloor
        openings.forEach((op, oi) => {
          if (op.kind !== 'step' && op.bottom > cursor + 1e-4) {
            const lowerSt = styleOf(op.lowerSurface ?? intWallStyle, intWallStyle.material, intWallStyle.tint)
            wallQuad(`${w.id}-int-lo-${oi}`, s.id, s.region, layer, 'wall-lower', w.a, w.b, cursor, Math.min(op.bottom, yCeil), inward, lowerSt, uBase, yFloor)
          }
          cursor = Math.max(cursor, op.top)
        })
        if (yCeil > cursor + 1e-4) {
          const upperSt = styleOf(openings[openings.length - 1]!.upperSurface ?? intWallStyle, intWallStyle.material, intWallStyle.tint)
          wallQuad(`${w.id}-int-hi`, s.id, s.region, layer, 'wall-upper', w.a, w.b, cursor, yCeil, inward, upperSt, uBase, yCeil)
        }
      }
    }

    // Exterior building facade faces pointing out into outside/courtyard/street/passage
    // (Facade blocks emit stepped ground + upper stories below for accurate skyline heights.)
    const midX = (w.a[0] + w.b[0]) * 0.5
    const midZ = (w.a[1] + w.b[1]) * 0.5
    const baseExtY = !orchard ? yFloor : s.id === 'apartment' ? 3.0 : s.kind === 'interior' && s.floor < 3 ? 0 : yFloor
    const extIntervals =
      (isInterior || (!orchard && s.kind === 'facade')) && (!otherSector || otherSector.kind === 'outside')
        ? exposedWallIntervals(s, midX, midZ, outward, baseExtY, yCeil, block.sectors, sectorTops, orchard)
        : []
    if (extIntervals.length) {
      const firstExterior = quads.length
      const extDefaultMat = !orchard ? s.material : s.id === 'laundry' ? 'stucco' : 'brick'
      const extDefaultTint = !orchard ? undefined : s.id === 'laundry' ? 0x8c9ca6 : 0x9c4d3f
      const extWallStyle = styleOf(!orchard || s.kind === 'facade' ? s.wallSurface : undefined, extDefaultMat, extDefaultTint)
      const openings = [portal, ...abovePortals].filter((p): p is Portal => Boolean(p)).sort((p, q) => p.bottom - q.bottom)
      for (const [spanLo, spanHi] of extIntervals) {
        const spanSuffix = extIntervals.length > 1 ? `-${Math.round(spanLo * 100)}` : ''
        // Exterior facade spans the interval unless portal is open to another indoor space
        if (!openings.length || (otherSector && otherSector.kind !== 'outside' && s.kind !== 'facade')) {
          if (!portal || otherSector?.kind === 'outside') {
            wallQuad(`${w.id}-ext${spanSuffix}`, s.id, s.region, layer, 'wall', w.b, w.a, spanLo, spanHi, outward, extWallStyle, uBase, baseExtY)
          }
        } else {
          let cursor = spanLo
          openings.forEach((op, oi) => {
            if (op.bottom > cursor + 1e-4 && op.bottom < spanHi + 1e-4) {
              const lowerSt = styleOf(op.lowerSurface ?? extWallStyle, extWallStyle.material, extWallStyle.tint)
              wallQuad(`${w.id}-ext${spanSuffix}-lo-${oi}`, s.id, s.region, layer, 'wall-lower', w.b, w.a, cursor, Math.min(op.bottom, spanHi), outward, lowerSt, uBase, baseExtY)
            }
            if (op.bottom >= spanLo - 1e-4 && op.top <= spanHi + 1e-4) cursor = Math.max(cursor, op.top)
          })
          if (spanHi > cursor + 1e-4) {
            const upperSt = styleOf(openings[openings.length - 1]!.upperSurface ?? extWallStyle, extWallStyle.material, extWallStyle.tint)
            wallQuad(`${w.id}-ext${spanSuffix}-hi`, s.id, s.region, layer, 'wall-upper', w.b, w.a, cursor, spanHi, outward, upperSt, uBase, yCeil)
          }
        }
      }
      if (!orchard) for (let i = firstExterior; i < quads.length; i++) quads[i].exposure = 'outside'
    }

  }

  // Dedicated portal mid-wall pass (covers windows, doors and outside-to-outside partitions like sidewalk-passage)
  for (const portal of block.portals) {
    if (portal.kind !== 'window' && portal.kind !== 'door' && portal.kind !== 'partition') continue
    const target = byId.get(portal.to) ?? byId.get(portal.from)
    const source = byId.get(portal.from)
    if (!target || !source) continue
    const owner = source.kind === 'outside' && target.kind !== 'outside' ? target : source
    const layer = sectorLayer(owner, orchard)
    const dx = portal.b[0] - portal.a[0]
    const dz = portal.b[1] - portal.a[1]
    const uBase = Math.abs(dx) >= Math.abs(dz) ? Math.min(portal.a[0], portal.b[0]) : Math.min(portal.a[1], portal.b[1])
    // Orient normal out toward portal.from
    const fromCenterX = source.loop.reduce((n, p) => n + p[0], 0) / source.loop.length
    const fromCenterZ = source.loop.reduce((n, p) => n + p[1], 0) / source.loop.length
    const mx = (portal.a[0] + portal.b[0]) * 0.5
    const mz = (portal.a[1] + portal.b[1]) * 0.5
    let out = unit([-dz, 0, dx])
    if ((fromCenterX - mx) * out[0] + (fromCenterZ - mz) * out[2] < 0) out = [-out[0], 0, -out[2]]
    const isPartition = portal.kind === 'partition'
    const midSt = styleOf(
      portal.midSurface,
      isPartition ? 'timber' : 'glass',
      isPartition ? 0x8c684a : 0x5d8eb8,
    )
    if (!isPartition && portal.midSurface?.opacity === undefined) midSt.opacity = 0.28
    wallQuad(
      `portal-mid-${portal.id}`,
      owner.id,
      owner.region,
      layer,
      'wall-mid',
      portal.b,
      portal.a,
      portal.bottom,
      portal.top,
      out,
      midSt,
      uBase,
      portal.bottom,
      portal.piece,
      true,
    )
  }

  // Each plain sector has one portable sphere fallback. Piece IDs remain
  // independent so a host can animate or replace one prop at a time.
  const sectorAssemblies = orchard ? undefined : sectorAssemblyIds(block)
  for (const id of sectorAssemblies ?? []) fallbackAssemblyIds.add(id)
  if (orchard) addOrchardDetails()
  else addPieceSurfaces()

  function addPieceSurfaces() {
    const portalPieces = new Set(block.portals.map(p => p.piece))
    for (const piece of block.pieces) {
      fallbackAssemblyIds.add(piece.id)
      if (portalPieces.has(piece.id)) continue
      const [x, y, z, X, Y, Z] = piece.bounds
      const candidates = block.sectors.filter(s => s.region === piece.region)
      const s = candidates.find(s => y >= s.floor && y < s.ceiling && pointInSector(s, (x + X) / 2, (z + Z) / 2)) ?? candidates[0]
      const layer = sectorLayer(s, orchard)
      const st = styleOf(undefined, piece.material)
      const corners: Point[] = [[x, z], [X, z], [X, Z], [x, Z]]
      for (let i = 0; i < 4; i++) {
        const a = corners[i], b = corners[(i + 1) % 4]
        const normal = unit([b[1] - a[1], 0, a[0] - b[0]])
        wallQuad('piece-' + piece.id + '-' + i, s.id, s.region, layer, 'wall', a, b, y, Y, normal, st, 0, y, piece.id)
      }
      for (const top of [false, true]) {
        const h = top ? Y : y
        pushQuad({
          id: 'piece-' + piece.id + (top ? '-top' : '-base'), pieceId: piece.id,
          sector: s.id, region: s.region, layer, role: 'wall',
          verts: [[x, h, z], [X, h, z], [X, h, Z], [x, h, Z]],
          normal: [0, top ? 1 : -1, 0], uv: [[0, 0], [X-x, 0], [X-x, Z-z], [0, Z-z]],
          material: st.material, tint: st.tint, scale: st.scale, condition: st.condition,
          atlas: st.atlas, opacity: st.opacity, emissive: st.emissive,
        })
      }
    }
  }

  function addOrchardDetails() {
    // 3. Upper tenement masonry & shopfront details for solid brick/stucco facades above ground sectors
    const grocery = byId.get('grocery')
    const laundry = byId.get('laundry')
    const apartment = byId.get('apartment')
    const vestibule = byId.get('vestibule')
    const shops = byId.get('shops')
    const backshops = byId.get('backshops')
    const backshopsEast = byId.get('backshops-east')

    if (grocery) fallbackAssemblyIds.add('shell-grocery')

    if (laundry) {
      const [x, z, X, Z] = extentsOf(laundry)
      const brickSt = styleOf(undefined, 'brick', 0x78504a)
      wallQuad('tenement-laundry-front', 'laundry', laundry.region, 1, 'wall', [X, z], [x, z], 3.0, 9.6, [0, 0, -1], brickSt, x, 3.0)
      // West face above stairtower ceiling (9.2..9.6) avoids overlapping stairtower wall at x = 2
      wallQuad('tenement-laundry-west', 'laundry', laundry.region, 1, 'wall', [x, z], [x, Z], 9.2, 9.6, [-1, 0, 0], brickSt, z, 9.2)
      wallQuad('tenement-laundry-east', 'laundry', laundry.region, 1, 'wall', [X, Z], [X, z], 3.0, 9.6, [1, 0, 0], brickSt, z, 3.0)
      wallQuad('tenement-laundry-back', 'laundry', laundry.region, 1, 'wall', [x, Z], [X, Z], 3.0, 9.6, [0, 0, 1], brickSt, x, 3.0)
      pushQuad({
        id: 'tenement-laundry-roof', sector: 'laundry', region: laundry.region, layer: 1, role: 'ceiling',
        verts: [[x, 9.6, z], [X, 9.6, z], [X, 9.6, Z], [x, 9.6, Z]],
        normal: [0, 1, 0], uv: [[x, z], [X, z], [X, Z], [x, Z]],
        material: 'asphalt', tint: 0x464a54, scale: DEFAULT_SURFACE_SCALE, condition: 'weathered', atlas: 'residual', opacity: 1, emissive: 0,
      })
      fallbackAssemblyIds.add('shell-laundry')
    }

    if (apartment) {
      const [x, z, X, Z] = extentsOf(apartment)
      const brickSt = styleOf(undefined, 'brick', 0x9c4d3f)
      wallQuad('tenement-walkup-front', 'apartment', apartment.region, 1, 'wall', [X, z], [x, z], apartment.ceiling, apartment.ceiling + 3, [0, 0, -1], brickSt, x, apartment.ceiling)
      wallQuad('tenement-walkup-west', 'apartment', apartment.region, 1, 'wall', [x, z], [x, Z], apartment.ceiling, apartment.ceiling + 3, [-1, 0, 0], brickSt, z, apartment.ceiling)
      wallQuad('tenement-walkup-back', 'apartment', apartment.region, 1, 'wall', [x, Z], [X, Z], apartment.ceiling, apartment.ceiling + 3, [0, 0, 1], brickSt, x, apartment.ceiling)
      pushQuad({
        id: 'tenement-walkup-roof', sector: 'apartment', region: apartment.region, layer: 1, role: 'ceiling',
        verts: [[x, apartment.ceiling + 3, z], [X, apartment.ceiling + 3, z], [X, apartment.ceiling + 3, Z], [x, apartment.ceiling + 3, Z]],
        normal: [0, 1, 0], uv: [[x, z], [X, z], [X, Z], [x, Z]],
        material: 'asphalt', tint: 0x494950, scale: DEFAULT_SURFACE_SCALE, condition: 'weathered', atlas: 'residual', opacity: 1, emissive: 0,
      })
      fallbackAssemblyIds.add('shell-apartment')
    }

    if (vestibule) {
      const [x, z, X] = extentsOf(vestibule)
      const towerSt = styleOf(undefined, 'brick', 0x8a5b54)
      wallQuad('tenement-stairtower-front', 'vestibule', vestibule.region, 1, 'wall', [X, z], [x, z], vestibule.ceiling, vestibule.ceiling + 3, [0, 0, -1], towerSt, x, vestibule.ceiling)
      wallQuad('tenement-stairtower-back', 'vestibule', vestibule.region, 1, 'wall', [x, 12], [X, 12], vestibule.ceiling, vestibule.ceiling + 3, [0, 0, 1], towerSt, x, vestibule.ceiling)
      pushQuad({
        id: 'tenement-stairtower-roof', sector: 'vestibule', region: vestibule.region, layer: 1, role: 'ceiling',
        verts: [[x, vestibule.ceiling + 3, z], [X, vestibule.ceiling + 3, z], [X, vestibule.ceiling + 3, 12], [x, vestibule.ceiling + 3, 12]],
        normal: [0, 1, 0], uv: [[x, z], [X, z], [X, 12], [x, 12]],
        material: 'asphalt', tint: 0x4b4a50, scale: DEFAULT_SURFACE_SCALE, condition: 'weathered', atlas: 'residual', opacity: 1, emissive: 0,
      })
      fallbackAssemblyIds.add('shell-vestibule')
    }

    for (const bs of [shops, backshops, backshopsEast].filter((v): v is Sector => Boolean(v))) {
      const [x, z, X, Z] = extentsOf(bs)
      const mid = (x + X) / 2
      const isFront = bs.id === 'shops'
      const groundSt = styleOf(bs.wallSurface, 'stucco', 0x6e6764)
      const shutterSt = styleOf(undefined, 'shutter', 0x7d838a)
      const glassSt = { ...styleOf(undefined, 'glass', 0x4b7496), opacity: 0.34 }
      const leftBrick = styleOf(undefined, 'brick', isFront ? 0x8a5b54 : 0x78504a)
      const rightBrick = styleOf(undefined, 'brick', 0xa8694a)
      const frontZ = isFront ? z : Z
      const rearZ = isFront ? Z : z
      const frontNorm: Vec3 = isFront ? [0, 0, -1] : [0, 0, 1]
      const rearNorm: Vec3 = isFront ? [0, 0, 1] : [0, 0, -1]
      const dir = isFront ? -1 : 1
      // Ground floor shop bays + recessed glazing/shutters
      wallQuad(`${bs.id}-ground-front`, bs.id, bs.region, 0, 'wall', isFront ? [X, frontZ + 0.18] : [x, frontZ - 0.18], isFront ? [x, frontZ + 0.18] : [X, frontZ - 0.18], 0, 3.27, frontNorm, groundSt, x, 0)
      const span = (X - x) / 4
      for (let i = 0; i < 4; i++) {
        const a = x + i * span
        const winA = a + 1.63
        const winB = a + span - 0.26
        const winZ = frontZ + dir * 0.06
        if (i % 2 === 1) {
          wallQuad(`${bs.id}-shutter-${i}`, bs.id, bs.region, 0, 'wall', isFront ? [winB, winZ] : [winA, winZ], isFront ? [winA, winZ] : [winB, winZ], 0.05, 2.36, frontNorm, shutterSt, winA, 0.05)
        } else {
          wallQuad(`${bs.id}-glass-${i}`, bs.id, bs.region, 0, 'wall', isFront ? [winB, winZ] : [winA, winZ], isFront ? [winA, winZ] : [winB, winZ], 0.67, 2.25, frontNorm, glassSt, winA, 0.67)
        }
      }
      // Stepped upper brick stories + courtyard service rear wall + end walls + roofs
      wallQuad(`${bs.id}-upper-w`, bs.id, bs.region, 1, 'wall', isFront ? [mid, frontZ] : [x, frontZ], isFront ? [x, frontZ] : [mid, frontZ], 3.27, 9.27, frontNorm, leftBrick, x, 3.27)
      wallQuad(`${bs.id}-upper-e`, bs.id, bs.region, 1, 'wall', isFront ? [X, frontZ] : [mid, frontZ], isFront ? [mid, frontZ] : [X, frontZ], 3.27, 6.27, frontNorm, rightBrick, mid, 3.27)
      wallQuad(`${bs.id}-rear-w`, bs.id, bs.region, 0, 'wall', isFront ? [x, rearZ] : [mid, rearZ], isFront ? [mid, rearZ] : [x, rearZ], 0, 9.27, rearNorm, leftBrick, x, 0)
      wallQuad(`${bs.id}-rear-e`, bs.id, bs.region, 0, 'wall', isFront ? [mid, rearZ] : [X, rearZ], isFront ? [X, rearZ] : [mid, rearZ], 0, 6.27, rearNorm, rightBrick, mid, 0)
      wallQuad(`${bs.id}-side-w`, bs.id, bs.region, 0, 'wall', [x, z], [x, Z], 0, 9.27, [-1, 0, 0], leftBrick, z, 0)
      wallQuad(`${bs.id}-side-e`, bs.id, bs.region, 0, 'wall', [X, Z], [X, z], 0, 6.27, [1, 0, 0], rightBrick, z, 0)
      wallQuad(`${bs.id}-step-mid`, bs.id, bs.region, 1, 'wall', [mid, Z], [mid, z], 6.27, 9.27, [1, 0, 0], leftBrick, z, 6.27)
      pushQuad({
        id: `${bs.id}-roof-w`, sector: bs.id, region: bs.region, layer: 1, role: 'ceiling',
        verts: [[x, 9.27, z], [mid, 9.27, z], [mid, 9.27, Z], [x, 9.27, Z]],
        normal: [0, 1, 0], uv: [[x, z], [mid, z], [mid, Z], [x, Z]],
        material: 'asphalt', tint: 0x454850, scale: DEFAULT_SURFACE_SCALE, condition: 'weathered', atlas: 'residual', opacity: 1, emissive: 0,
      })
      pushQuad({
        id: `${bs.id}-roof-e`, sector: bs.id, region: bs.region, layer: 1, role: 'ceiling',
        verts: [[mid, 6.27, z], [X, 6.27, z], [X, 6.27, Z], [mid, 6.27, Z]],
        normal: [0, 1, 0], uv: [[mid, z], [X, z], [X, Z], [mid, Z]],
        material: 'asphalt', tint: 0x4b4a50, scale: DEFAULT_SURFACE_SCALE, condition: 'weathered', atlas: 'residual', opacity: 1, emissive: 0,
      })
      fallbackAssemblyIds.add('shell-' + bs.id)
    }

    // 4. Breakable canopy & Queens RGB fascia sign panels
    const canopyPiece = block.pieces.find(p => p.id === 'canopy')
    if (canopyPiece) {
      const [cx, cy, cz, cX, cY, cZ] = canopyPiece.bounds
      const canvasSt = styleOf(undefined, 'canvas', 0xc84a38)
      pushQuad({
        id: 'canopy-awning-slope',
        sector: 'grocery',
        region: canopyPiece.region,
        layer: 0,
        role: 'canopy',
        pieceId: canopyPiece.id,
        verts: [[cx, cy + 0.08, cz], [cX, cy + 0.08, cz], [cX, cY, cZ], [cx, cY, cZ]],
        normal: unit([0, cZ - cz, -(cY - cy - 0.08)]),
        uv: [[0, 0], [cX - cx, 0], [cX - cx, cZ - cz], [0, cZ - cz]],
        material: canvasSt.material,
        tint: canvasSt.tint,
        scale: DEFAULT_SURFACE_SCALE,
        condition: 'weathered',
        atlas: 'residual',
        opacity: 1,
        emissive: 0,
        doubleSided: true,
      })
      pushQuad({
        id: 'canopy-awning-valance',
        sector: 'grocery',
        region: canopyPiece.region,
        layer: 0,
        role: 'canopy',
        pieceId: canopyPiece.id,
        verts: [[cx, cy, cz], [cX, cy, cz], [cX, cy + 0.11, cz], [cx, cy + 0.11, cz]],
        normal: [0, 0, -1],
        uv: [[0, 0], [cX - cx, 0], [cX - cx, 0.11], [0, 0.11]],
        material: canvasSt.material,
        tint: 0xb23b2c,
        scale: DEFAULT_SURFACE_SCALE,
        condition: 'weathered',
        atlas: 'residual',
        opacity: 1,
        emissive: 0,
        doubleSided: true,
      })
    }

    if (grocery) {
      const [x, z, X] = extentsOf(grocery)
      const signBaseTints: Record<string, number> = {
        'sign-grocery': 0x165a4c,
        'sign-laundry': 0x126678,
        'sign-shops': 0x30222a,
        'sign-posters': 0x8c7458,
      }
      const signQuad = (id: string, signKey: string, region: string, ax: number, ay: number, bx: number, by: number, sz: number, emissive = 0.25) => {
        pushQuad({
          id,
          sector: region === 'shops' ? 'shops' : region,
          region,
          layer: 0,
          role: 'sign',
          verts: [[bx, ay, sz], [ax, ay, sz], [ax, by, sz], [bx, by, sz]],
          normal: [0, 0, -1],
          uv: [[0, 0], [1, 0], [1, 1], [0, 1]],
          material: 'timber',
          tint: signBaseTints[signKey] ?? 0x454b54,
          scale: DEFAULT_SURFACE_SCALE,
          condition: 'weathered',
          atlas: 'rgb',
          signKey,
          opacity: 1,
          emissive,
        })
      }
      const groceryFasciaSt = styleOf(undefined, 'stucco', 0x165a4c)
      wallQuad('grocery-fascia-backing', 'grocery', 'grocery', 0, 'wall', [X, z - 0.205], [x, z - 0.205], 2.84, 3.83, [0, 0, -1], groceryFasciaSt, x, 2.84)
      signQuad('rgb-sign-grocery', 'sign-grocery', 'grocery', x + 2.4, 2.86, X - 3.2, 3.92, z - 0.305, 0.28)
      signQuad('rgb-posters-grocery', 'sign-posters', 'grocery', -1.80, 0.76, -0.60, 1.48, z - 0.085, 0.04)
      if (laundry) {
        const [lx, lz, lX] = extentsOf(laundry)
        const laundryFasciaSt = styleOf(undefined, 'stucco', 0x126678)
        wallQuad('laundry-fascia-surround-w', 'laundry', 'laundry', 0, 'wall', [lx + 0.35, lz - 0.22], [lx, lz - 0.22], 2.57, 3.62, [0, 0, -1], laundryFasciaSt, lx, 2.57)
        wallQuad('laundry-fascia-backing', 'laundry', 'laundry', 0, 'wall', [lx + 6.45, lz - 0.22], [lx + 0.35, lz - 0.22], 2.57, 3.62, [0, 0, -1], laundryFasciaSt, lx + 0.35, 2.57)
        wallQuad('laundry-fascia-surround-e', 'laundry', 'laundry', 0, 'wall', [lX, lz - 0.22], [lx + 6.45, lz - 0.22], 2.57, 3.62, [0, 0, -1], laundryFasciaSt, lx + 6.45, 2.57)
        signQuad('rgb-sign-laundry', 'sign-laundry', 'laundry', lx + 0.35, 2.68, lx + 6.45, 3.68, lz - 0.32, 0.35)
      }
      if (shops) {
        const [sx, sz] = extentsOf(shops)
        const cafeBackingSt = styleOf(undefined, 'stucco', 0x30222a)
        wallQuad('shops-fascia-backing', 'shops', 'shops', 0, 'wall', [sx + 5.0, sz - 0.17], [sx, sz - 0.17], 2.39, 3.29, [0, 0, -1], cafeBackingSt, sx, 2.39)
        signQuad('rgb-sign-shops', 'sign-shops', 'shops', sx + 0.20, 2.44, sx + 4.80, 3.24, sz - 0.185, 0.26)
      }
    }
  }

  if (!orchard) {
    for (const face of [...quads, ...tris]) {
      const kind = byId.get(face.sector)!.kind
      face.exposure ??= isRoom(kind) ? 'inside' : kind === 'rail' ? 'track' : 'outside'
    }
  }
  // Canonical sort so output is completely independent of source array order
  quads.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  tris.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const fallbackList = [...fallbackAssemblyIds].sort()
  const payload = { version: '1.0' as const, quads, tris, fallbackAssemblyIds: fallbackList, ...(sectorAssemblies && { sectorAssemblies }) }
  const revision = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  return { ...payload, revision }
}
