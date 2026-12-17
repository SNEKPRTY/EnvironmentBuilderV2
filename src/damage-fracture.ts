import { fracturePiece, type FractureCellSpec } from './ink.ts'
import type { Block, Piece } from './sectors.ts'
import { c } from './scenery/street.ts'

export interface BakedFracturePiece {
  partId: string
  region: string
  cells: FractureCellSpec[]
}

/** Authoring-time progressive Voronoi fracture recipes baked via Ink Studio KIT.fracture. */
export function bakeFractureShards(block: Block): BakedFracturePiece[] {
  const results: BakedFracturePiece[] = []
  for (const piece of block.pieces) {
    if (piece.kind !== 'panel' && piece.kind !== 'partition') continue
    const glass = piece.material === 'glass'
    const [x, y, z, X, Y, Z] = piece.bounds
    const cells = fracturePiece(`${block.seed}:${piece.id}`, piece.bounds, {
      n: piece.cells?.length ?? 12,
      at: [x + (X - x) * 0.42, y + (Y - y) * 0.54, (z + Z) * 0.5],
      seed: block.seed + (glass ? 5 : 23),
      gap: 0.015,
      res: glass ? 0.08 : 0.11,
      outerPalette: glass ? [c.sky, c.blue, c.chalk] : [c.rust, c.sand, c.plum],
      innerPalette: glass ? [c.white, c.sea] : [c.copper, c.clay, c.wine],
    })
    results.push({ partId: piece.id, region: piece.region, cells })
  }
  return results
}

export function validateFracturePiece(piece: Piece, cells: FractureCellSpec[]) {
  if (!cells.length) throw new Error('Expected Voronoi fracture cells for ' + piece.id)
  for (const cell of cells) {
    if (!cell.template.count) throw new Error('Empty Voronoi shard on ' + piece.id)
    for (let i = 0; i < cell.template.count; i++) {
      const r = cell.template.radii[i]!
      if (!(r > 0 && r < 0.5)) throw new Error('Invalid shard splat radius on ' + piece.id)
      const nx = cell.template.normals[3 * i]!
      const ny = cell.template.normals[3 * i + 1]!
      const nz = cell.template.normals[3 * i + 2]!
      if (Math.abs(Math.hypot(nx, ny, nz) - 1) > 1e-4) throw new Error('Non-unit shard normal on ' + piece.id)
    }
  }
}
