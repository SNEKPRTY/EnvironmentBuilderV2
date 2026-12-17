import { usesOrchard } from '../scene.ts'
import { compileSurfaces, type CompiledSurfaces } from '../surfaces.ts'
import { sectorSplats } from './sector-splats.ts'
import { trim } from './trim.ts'
import { courtyard } from './courtyard.ts'
import { neighbours } from './distance.ts'
import type { Block } from '../sectors.ts'
import { Paint, type Assembly } from './paint.ts'
import { streetPart, paving, rail, train, extents, c } from './street.ts'
import { apartment, apartmentShell, moving, stairs, storefront, storefrontShell } from './storefront.ts'
import { rooftopTank, roofline, storefrontRow, storefrontRowShell, terrace, terraceShell } from './tenements.ts'

export { Paint, type Assembly } from './paint.ts'

/** One portable buffer set per stable placement, in world metres. No viewer state. */
export function generate(block: Block, surfaces?: CompiledSurfaces): Assembly[] {
  if (!usesOrchard(block)) return sectorSplats(block, surfaces ?? compileSurfaces(block))
  const output: Assembly[] = []
  function group(id: string, region: string, paint: (p: Paint) => void) {
    const p = new Paint(id, region, block.seed)
    paint(p)
    output.push(p.finish())
  }
  if (block.regions.some(r => r.id === 'horizon')) group('neighbours', 'horizon', neighbours)
  for (const s of block.sectors) {
    const [x, z, X, Z] = extents(s)
    const part = (id: string, paint: (p: Paint) => void) => group(id, s.region, paint)
    if (s.walkable) part('floor-' + s.id, p => paving(p, s, block.pieces))
    if (['grocery', 'laundry', 'apartment'].includes(s.id)) part('trim-' + s.id, p => trim(p, s))
    if (s.id === 'courtyard') {
      part('courtyard-service', p => courtyard(p, s, block.sectors))
    } else if (s.id === 'grocery' || s.id === 'laundry') {
      part('face-' + s.id, p => storefront(p, s, block.pieces, block.portals))
      if (s.id === 'grocery') {
        part('shell-grocery', p => storefrontShell(p, s, block.pieces, block.portals))
      } else {
        part('shell-laundry', p => {
          storefrontShell(p, s, block.pieces, block.portals)
          terraceShell(p, x, X, z, Z, 3.6, 2, c.plum)
        })
        part('wash-block', p => {
          terrace(p, x, X, z, Z, 3.6, 2, c.plum, true)
          roofline(p, x, X, z, Z, 9.6, false)
        })
      }
    } else if (s.id === 'apartment') {
      part('shell-apartment', p => {
        apartmentShell(p, s, block.portals)
        terraceShell(p, x, X, z, Z, s.ceiling, 1, c.brick)
      })
      part('apartment', p => apartment(p, s, block.portals))
      part('walkup', p => {
        terrace(p, x, X, z, Z, s.ceiling, 1, c.brick, true)
        roofline(p, x, X, z, Z, s.ceiling + 3, true)
      })
      part('water-tank', p => rooftopTank(p, x + 3, s.ceiling + 3, z + 4))
    } else if (s.id === 'vestibule') {
      part('shell-vestibule', p => {
        p.sheet([x, 0, 12], [X - x, 0, 0], [0, 6.2, 0], c.plum, 0.21)
        p.sheet([x, 2.6, z], [0, 3.6, 0], [X - x, 0, 0], c.plum, 0.17)
        p.sheet([x, 6.2, z], [X - x, 0, 0], [0, 0, 12 - z], c.sand, 0.21)
        terraceShell(p, x, X, z, 12, s.ceiling, 1, c.rust)
      })
      part('stairs', p => stairs(p, s))
      part('stair-tower', p => terrace(p, x, X, z, 12, s.ceiling, 1, c.rust))
    } else if (s.kind === 'facade') {
      const names = s.id === 'shops' ? ['CAFÉ SOL', 'CORTES', 'MÚSICA', 'LAS FLORES'] : ['PAN DULCE', 'SASTRE', 'CLEANERS', 'ORCHARD']
      const mid = (x + X) / 2
      part('shell-' + s.id, p => {
        storefrontRowShell(p, x, X, z, Z)
        terraceShell(p, x, mid, z, Z, 3.27, 2, c.rust)
        terraceShell(p, mid, X, z, Z, 3.27, 1, c.clay)
      })
      part('stores-' + s.id, p => storefrontRow(p, x, X, z, Z, names, s.id !== 'shops'))
      part('west-' + s.id, p => terrace(p, x, mid, z, Z, 3.27, 2, c.rust, s.id === 'shops'))
      part('east-' + s.id, p => terrace(p, mid, X, z, Z, 3.27, 1, c.clay))
    } else if (s.id === 'rail') {
      part('rail', p => rail(p, s))
      part('train', p => train(p, s))
    }
  }
  for (const piece of block.pieces) {
    if (['panel', 'door', 'support', 'canopy', 'partition'].includes(piece.kind)) {
      group(piece.id, piece.region, p => moving(p, piece))
    }
    if (['hydrant', 'grocery-produce', 'bus-stop', 'lamp-central'].includes(piece.id) || /^(tree|column)-/.test(piece.id)) {
      group(piece.id, piece.region, p => streetPart(p, piece))
    }
  }
  return output.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
