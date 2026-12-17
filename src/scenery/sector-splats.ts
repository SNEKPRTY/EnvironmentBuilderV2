import type { Block } from '../sectors.ts'
import type { CompiledSurfaces, SurfaceQuad, SurfaceTri, Vec3 } from '../surfaces.ts'
import { Paint } from './paint.ts'

const spacing = 0.18
const edge = (a: Vec3, b: Vec3): Vec3 => [b[0] - a[0], b[1] - a[1], b[2] - a[2]]

// Sample the same clipped faces used by the material pass. This keeps the
// portable sphere representation aligned with openings, slopes and holes.
function sampleFace(paint: Paint, face: SurfaceQuad | SurfaceTri) {
  const [a, b, c, d] = face.verts
  const u = edge(a, b), v = edge(a, d ?? c)
  const nx = Math.max(1, Math.ceil(Math.hypot(...u) / spacing))
  const ny = Math.max(1, Math.ceil(Math.hypot(...v) / spacing))
  if (nx * ny > 4_000_000) throw Error(face.id + ' exceeds the splat budget, split the surface')
  const r = Math.hypot(Math.hypot(...u) / nx, Math.hypot(...v) / ny) * 0.55
  for (let j = 0; j < ny; j++) {
    const t = (j + 0.5) / ny
    const count = d ? nx : Math.max(1, Math.ceil(nx * (1 - t)))
    for (let i = 0; i < count; i++) {
      const s = (i + 0.5) / count * (d ? 1 : 1 - t)
      paint.dot([
        a[0] + s * u[0] + t * v[0],
        a[1] + s * u[1] + t * v[1],
        a[2] + s * u[2] + t * v[2],
      ], r, face.tint, face.normal)
    }
  }
}

export function sectorSplats(block: Block, surfaces: CompiledSurfaces) {
  const groups = new Map<string, Paint>()
  const ids = new Map(block.sectors.map((s, i) => [s.id, surfaces.sectorAssemblies![i]]))
  for (const face of [...surfaces.tris, ...surfaces.quads]) {
    if (face.opacity < 1) continue
    const id = face.pieceId ?? ids.get(face.sector)!
    let paint = groups.get(id)
    if (!paint) {
      paint = new Paint(id, face.region, block.seed)
      groups.set(id, paint)
    }
    sampleFace(paint, face)
  }
  return [...groups.values()].map(p => p.finish())
}
