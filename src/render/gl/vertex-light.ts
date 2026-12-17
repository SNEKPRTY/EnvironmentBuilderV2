import { pointInSector, sectorHeight } from '../../scene.ts'
import type { Sector } from '../../sectors.ts'
import { sampleSectorAo, wallBetween, type SectorOcclusionIndex } from '../sector-occlusion.ts'

// Version the sampling pattern and packed vertex order together. The dot in
// the name also keeps the file outside the namespace of splat assembly IDs.
export const SKY_ASSET = 'vertex-light.v1.bin'

export const SKY_HEADER_BYTES = 32

// Staggered rings sample grazing and overhead sky. Both stop at the same
// vertical distance so the low rays reach farther across the floor.
const rays = Array.from({ length: 16 }, (_, i) => {
  const angle = (i + 0.25) * Math.PI / 8
  const reach = i % 2 ? 2.4 : 5
  return { x: reach * Math.cos(angle), y: i % 2 ? 4 : 2, z: reach * Math.sin(angle) }
})

/** Deterministic, camera-independent skylight. No DOM or WebGL required. */
export function createSkyBake(index: SectorOcclusionIndex) {
  // Runtime doors/partitions change. Only static pieces can block this bake.
  // Keep traversal stamps private so the first live visibility query is valid.
  const solids = index.block.pieces.filter(p => p.kind === 'solid').map(p => ({
    pieceId: p.id, restBounds: p.bounds, active: true,
    x0: p.bounds[0], y0: p.bounds[1], z0: p.bounds[2],
    x1: p.bounds[3], y1: p.bounds[4], z1: p.bounds[5],
  }))
  const occ = { ...index, doors: solids, wallStamps: new Uint32Array(index.wallStamps.length), stamp: 0 }
  // Intersect the actual sloping ceiling/floor planes and then test their
  // footprints. A room AABB alone will roof over a courtyard or light well.
  const planes = index.sectors.flatMap(box => {
    const s = box.sector as Sector
    const plane = (top: boolean) => {
      const [dx, dz] = (top ? s.ceilingSlope : s.slope) ?? [0, 0]
      const inverse = rays.map(r => 1 / (r.y - dx * r.x - dz * r.z))
      return { box, s, top, inverse }
    }
    const list = []
    if (box.inside) list.push(plane(true))
    if (s.walkable || s.kind === 'rail') list.push(plane(false))
    return list
  })
  const nearby: typeof planes = []
  const heights: number[] = []
  return (x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
    const contact = sampleSectorAo(occ, x, y, z, nx, ny, nz)
    x += nx * 0.04
    y += ny * 0.04
    z += nz * 0.04
    nearby.length = 0
    for (const p of planes) {
      const b = p.box
      if (x < b.x0 - 15 || x > b.x1 + 15 || z < b.z0 - 15 || z > b.z1 + 15) continue
      const h = sectorHeight(p.s, x, z, p.top) - y
      if (h <= 0 && !p.s.slope && !p.s.ceilingSlope) continue
      heights[nearby.length] = h
      nearby.push(p)
    }
    let visible = 0, total = 0
    rayLoop: for (let ri = 0; ri < rays.length; ri++) {
      const ray = rays[ri]
      const weight = nx * ray.x + ny * ray.y + nz * ray.z
      if (weight <= 0) continue
      total += weight
      const reach = 6 / ray.y
      for (let j = 0; j < nearby.length; j++) {
        const p = nearby[j]
        const t = heights[j] * p.inverse[ri]
        if (!(t > 0 && t <= reach)) continue
        const cx = x + ray.x * t, cz = z + ray.z * t
        const b = p.box
        if (cx >= b.x0 && cx <= b.x1 && cz >= b.z0 && cz <= b.z1 && pointInSector(p.s, cx, cz)) continue rayLoop
      }
      if (!wallBetween(occ, x, y, z, x + ray.x * reach, y + 6, z + ray.z * reach)) visible += weight
    }
    return contact * (total ? visible / total : 0)
  }
}
