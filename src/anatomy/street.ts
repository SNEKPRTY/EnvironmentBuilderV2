import { sculptTemplate, stampTemplate } from '../ink.ts'
import type { Piece } from '../sectors.ts'
import type { Paint, Vec3 } from '../scenery/paint.ts'
import { c } from '../scenery/street.ts'

export const streetAnatomySpec = {
  hydrantBaseY: 0,
  treeBranchMinY: 2.1,
  fireEscapeClearHeadroomM: 2.4,
}

function hydrantTemplate() {
  return sculptTemplate(
    'anatomy:hydrant',
    607,
    [c.ink, c.wine, c.garnet, c.red, c.orange, c.amber],
    S => {
      // Turned hydrant body with bolted base flange, shoulder ring & domed bonnet
      S.lathe([0, 0, 0], 0.72, (t: number) => {
        if (t < 0.10) return 0.165
        if (t < 0.76) return 0.128
        if (t < 0.85) return 0.15
        return 0.135 * Math.cos(((t - 0.85) / 0.15) * Math.PI * 0.45)
      }, { r: [1, 2, 3, 4] }, { res: 0.045 })
      // Side hose nozzles along X & front pumper port
      S.tube([[-0.18, 0.46, 0], [0.18, 0.46, 0]], 0.072, 0.072, { r: [1, 2, 2, 5] }, { res: 0.04 })
      S.tube([[0, 0.46, 0], [0, 0.46, -0.15]], 0.075, 0.075, { r: [1, 2, 2, 5] }, { res: 0.04 })
      // Top pentagonal operating nut
      S.lathe([0, 0.71, 0], 0.055, 0.036, { r: [5, 5, 5, 5] }, { res: 0.03 })
    },
    { res: 0.042 },
  )
}

function treeCrownTemplate() {
  return sculptTemplate(
    'anatomy:tree:crown',
    641,
    [c.dark, c.pine, c.leaf, c.lime, c.butter],
    S => {
      const lobes: [Vec3, Vec3][] = [
        [[0, 0.55, 0], [1.05, 0.78, 0.88]],
        [[-0.78, 0.35, 0.25], [0.76, 0.62, 0.72]],
        [[0.82, 0.40, -0.22], [0.80, 0.64, 0.70]],
        [[0.12, 0.85, 0.35], [0.72, 0.56, 0.65]],
      ]
      const g = S.grp(0.28)
      for (const [pos, rad] of lobes) {
        S.ball(pos, rad, { r: [0, 1, 2, 3] }, { ...g, res: 0.18 })
      }
    },
    { res: 0.18 },
  )
}

export function buildHydrant(p: Paint, piece: Piece) {
  const [x, y, z, X, , Z] = piece.bounds
  const mid = (x + X) * 0.5
  const depth = (z + Z) * 0.5
  stampTemplate(p, hydrantTemplate(), [mid, y, depth])
  p.line([mid - 0.088, 0.25, depth - 0.103], [mid - 0.088, 0.55, depth - 0.103], 0.025, c.orange)
}

export function buildStreetLamp(p: Paint, piece: Piece) {
  const [x, y, z, X, Y, Z] = piece.bounds
  const mid = (x + X) * 0.5
  const depth = (z + Z) * 0.5
  p.line([mid, y, depth], [mid, Y, depth], 0.072, c.iron)
  p.line([mid, y, depth], [mid, 0.74, depth], 0.144, c.dark)
  p.line([mid, Y - 0.39, depth], [mid, Y + 0.17, depth - 0.53], 0.064, c.dark)
  p.line([mid, Y + 0.17, depth - 0.53], [mid, Y + 0.17, depth - 1.2], 0.069, c.dark)
  p.box(mid - 0.16, Y, depth - 1.49, mid + 0.16, Y + 0.19, depth - 0.86, c.moss, 0.126)
  p.line([mid, Y - 0.035, depth - 1.41], [mid, Y - 0.035, depth - 0.99], 0.092, c.butter)
  p.box(mid - 0.77, 2.68, depth - 0.09, mid + 0.77, 3.09, depth + 0.09, c.pine, 0.108)
  p.sign('ORCHARD', mid, 2.9, depth - 0.137, 1.42, 0.24, c.chalk)
  p.sign('ORCHARD', mid, 2.9, depth + 0.137, 1.42, 0.24, c.chalk, true)
  p.box(x, 1.4, z, X, 1.86, Z, c.chalk, 0.11)
  for (let i = 0; i < 3; i++) p.line([x + 0.03, 1.52 + i * 0.094, z], [X - 0.03, 1.52 + i * 0.094, z], 0.022, i === 2 ? c.garnet : c.rust)
}

export function buildTree(p: Paint, piece: Piece) {
  const [x, y, z, X, Y, Z] = piece.bounds
  const a = (x + X) * 0.5
  const b = (z + Z) * 0.5
  // Tree grate + trunk strictly inside piece.bounds below 1.95 m
  p.box(x, y, z, X, y + 0.2, Z, c.dark, 0.12)
  p.box(x + 0.08, y + 0.2, z + 0.08, X - 0.08, y + 0.23, Z - 0.08, c.plum, 0.12)
  p.line([a, y + 0.22, b], [a + 0.06, Y, b], 0.14, c.plum)
  p.line([a - 0.07, y + 0.22, b - 0.06], [a - 0.02, Y, b - 0.06], 0.065, c.rust)
  // Upper limbs & sculpted crown above walk height (>= 2.15 m)
  for (let i = 0; i < 6; i++) {
    const t = (Math.PI * 2 * i) / 6
    p.line([a, Y - 0.15, b], [a + Math.cos(t) * 0.72, Y + 0.95, b + Math.sin(t) * 0.52], 0.058, c.plum)
  }
  stampTemplate(p, treeCrownTemplate(), [a, Y + 0.85, b], { yaw: (a + b) * 0.37 })
}

export function buildRooftopTank(p: Paint, x: number, y: number, z: number) {
  for (const i of [-0.68, 0.68]) {
    for (const j of [-0.68, 0.68]) {
      p.line([x + i, y, z + j], [x + i, y + 1.17, z + j], 0.099, c.iron)
      p.line([x + i, y, z + j], [x - i, y + 1.13, z + j], 0.072, c.dark)
    }
  }
  p.cylinder([x, y + 1.03, z], [x, y + 3.2, z], 1.23, c.sand, 0.22)
  for (let i = 0; i < 26; i++) {
    const t = (Math.PI * i) / 13
    const a = x + 1.229 * Math.cos(t)
    const d = z + 1.229 * Math.sin(t)
    p.line([a, y + 1.12, d], [a, y + 3.14, d], 0.085, i % 3 === 0 ? c.rust : c.copper)
  }
  for (const h of [1.08, 1.94, 2.58, 3.19]) p.ring([x, y + h, z], 'y', 1.316, 0.066, c.iron)
  for (const a of [x - 0.23, x + 0.23]) p.line([a, y, z - 1.491], [a, y + 3.47, z - 1.491], 0.042, c.iron)
  for (let h = 0.18; h < 3.52; h += 0.25) p.line([x - 0.23, y + h, z - 1.491], [x + 0.23, y + h, z - 1.491], 0.033, c.steel)
  for (let i = 0; i < 36; i++) {
    const a = (i * Math.PI) / 18
    p.line([x + 1.39 * Math.cos(a), y + 3.27, z + 1.39 * Math.sin(a)], [x, y + 4, z], 0.145, c.steel)
  }
}
