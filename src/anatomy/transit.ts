import { sculptTemplate, stampTemplate } from '../ink.ts'
import type { Piece, Sector } from '../sectors.ts'
import type { Paint, Vec3 } from '../scenery/paint.ts'
import { c } from '../scenery/street.ts'

export const transitSpec = {
  railHeadTopOffset: 0.22,
  wheelRadius: 0.28,
  wheelCenterOffset: 0.50, // wheel bottom = 0.50 - 0.28 = 0.22 = railHeadTopOffset
  catwalkClearanceM: 0.45,
}

function columnTemplate(height: number, hx: number, hz: number) {
  return sculptTemplate(
    `anatomy:column:${height.toFixed(2)}:${hx.toFixed(2)}`,
    503,
    [c.ink, c.iron, c.dark, c.moss, c.sand],
    S => {
      // Concrete footing plinth + steel H-column shaft + upper girder gussets
      S.box([0, 0.14, 0], [hx + 0.04, 0.14, hz + 0.04], { r: [0, 1, 1, 2] }, { rd: 0.02, res: 0.11 })
      S.box([0, height * 0.5, 0], [hx * 0.92, height * 0.5, hz * 0.92], { r: [1, 2, 2, 3] }, { rd: 0.025, res: 0.15 })
      // Recessed web channel on +/- X faces to form flanged H-beam silhouette
      S.box([-hx * 0.65, height * 0.5, 0], [hx * 0.38, height * 0.44, hz * 0.55], { r: [0, 0, 0, 0] }, { neg: true })
      S.box([hx * 0.65, height * 0.5, 0], [hx * 0.38, height * 0.44, hz * 0.55], { r: [0, 0, 0, 0] }, { neg: true })
      // Diagonal upper truss arms up to viaduct cross-girder
      S.tube([[0, height - 1.25, 0], [-1.3, height - 0.18, 0]], 0.095, 0.095, { r: [1, 2, 2, 3] }, { res: 0.12 })
      S.tube([[0, height - 1.25, 0], [1.3, height - 0.18, 0]], 0.095, 0.095, { r: [1, 2, 2, 3] }, { res: 0.12 })
    },
    { res: 0.14 },
  )
}

export function buildRailColumn(p: Paint, piece: Piece) {
  const [x, y, z, X, Y, Z] = piece.bounds
  const mid = (x + X) * 0.5
  const depth = (z + Z) * 0.5
  const tpl = columnTemplate(Y - y, (X - x) * 0.5, (Z - z) * 0.5)
  stampTemplate(p, tpl, [mid, y, depth])
  // Hazard yellow-black warning chevrons near street traffic level
  for (let i = 0; i < 5; i++) {
    const sign = i % 2 ? c.iron : c.amber
    p.line([x, 0.65 + i * 0.17, z - 0.015], [X, 0.84 + i * 0.17, z - 0.015], 0.068, sign)
    p.line([x, 0.65 + i * 0.17, Z + 0.015], [X, 0.84 + i * 0.17, Z + 0.015], 0.068, sign)
  }
  for (const h of [y + 0.29, Y - 0.38, Y - 0.18]) {
    p.box(x - 0.045, h, z - 0.045, X + 0.045, h + 0.12, Z + 0.045, c.iron, 0.115)
  }
}

export function buildElevatedRail(p: Paint, sector: Sector) {
  const xs = sector.loop.map(pt => pt[0])
  const zs = sector.loop.map(pt => pt[1])
  const x = Math.min(...xs), X = Math.max(...xs), z = Math.min(...zs), Z = Math.max(...zs)
  const y = sector.floor
  p.sheet([x, y, z], [0, 0, Z - z], [X - x, 0, 0], c.iron, 0.24)
  for (let i = x + 0.3; i < X; i += 0.67) {
    p.line([i, y - 0.15, z], [i, y - 0.15, Z], 0.135, c.dark)
    p.line([i, y + 0.06, z + 0.38], [i, y + 0.06, Z - 0.38], 0.105, c.rust)
  }
  // Open Warren girder skirts + catwalk safety railing + third rail
  for (const depth of [z + 0.1, Z - 0.1]) {
    p.sheet([x, y - 0.65, depth], [X - x, 0, 0], [0, 0.77, 0], c.dark, 0.25)
    for (const h of [y - 0.68, y + 0.09, y + 0.76, y + 1.12]) {
      p.line([x, h, depth], [X, h, depth], h > y + 0.1 ? 0.036 : 0.082, h > y + 0.8 ? c.steel : c.moss)
    }
    for (let i = x; i < X - 1.2; i += 1.2) {
      p.line([i, y - 0.63, depth], [i, y + 1.12, depth], 0.048, c.iron)
      p.line([i, y - 0.62, depth], [i + 1.18, y + 0.1, depth], 0.045, c.moss)
      p.dot([i, y - 0.55, depth], 0.065, c.rust)
    }
  }
  // Running steel rails seated at railHeadTopOffset (y + 0.22)
  for (const depth of [z + 1.28, Z - 1.28]) {
    p.line([x, y + transitSpec.railHeadTopOffset - 0.04, depth], [X, y + transitSpec.railHeadTopOffset - 0.04, depth], 0.068, c.silver)
  }
  // Third rail protection board
  p.line([x, y + 0.20, (z + Z) * 0.5 - 0.55], [X, y + 0.20, (z + Z) * 0.5 - 0.55], 0.048, c.sand)
  for (const side of [-1, 1]) {
    const d = side < 0 ? z - 0.036 : Z + 0.036
    p.line([x, y - 0.49, d], [X, y - 0.49, d], 0.061, c.steel)
    p.line([x, y + 0.062, d], [X, y + 0.062, d], 0.055, c.sand)
    for (let a = x + 0.56; a < X - 0.4; a += 3.6) {
      p.line([a, y - 0.58, d], [a, y + 0.012, d], 0.102, c.slate)
      for (const h of [-0.56, -0.32, -0.082]) p.dot([a, y + h, d + 0.059 * side], 0.065, c.sand)
    }
  }
}

export function buildSubwayTrain(p: Paint, sector: Sector) {
  const zs = sector.loop.map(pt => pt[1])
  const Z = Math.max(...zs)
  const z = Z - 2
  const railTop = sector.floor + transitSpec.railHeadTopOffset
  const y = sector.floor + 0.88
  const x = -8, X = 12
  p.box(x, y, z - 1.42, X, y + 2.46, z + 1.42, c.silver, 0.195)
  p.box(x + 0.1, y + 2.42, z - 1.24, X - 0.1, y + 2.67, z + 1.24, c.chalk, 0.28)
  p.box(x + 0.3, y - 0.25, z - 1.18, X - 0.3, y, z + 1.18, c.iron, 0.28)
  // Rooftop HVAC packs + fans
  for (const a of [x + 2, X - 4.8]) {
    p.box(a, y + 2.67, z - 0.82, a + 2.8, y + 2.89, z + 0.82, c.silver, 0.205)
    for (const u of [a + 0.71, a + 2.09]) {
      p.sheet([u - 0.47, y + 2.96, z - 0.47], [0, 0, 0.94], [0.94, 0, 0], c.slate, 0.14)
      p.ring([u, y + 3, z], 'y', 0.403, 0.045, c.steel)
      for (let j = -2; j <= 2; j++) p.line([u - 0.28, y + 3, z + 0.115 * j], [u + 0.28, y + 3, z + 0.115 * j], 0.032, c.grey)
    }
  }
  for (const d of [-1.08, 1.08]) p.line([x + 0.25, y + 2.708, z + d], [X - 0.25, y + 2.708, z + d], 0.058, c.grey)
  // Wheel bogies seated flush on railTop (wheel center = sector.floor + 0.50, radius = 0.28)
  const wheelY = railTop + transitSpec.wheelRadius
  for (const i of [x + 1, x + 2.7, X - 2.7, X - 1]) {
    p.cylinder([i, wheelY, z - 0.87], [i, wheelY, z + 0.87], transitSpec.wheelRadius, c.ink, 0.12)
  }
  // Bogie side frames connecting pairs of axles
  for (const side of [-1, 1]) {
    for (const bx of [x + 1.85, X - 1.85]) {
      p.line([bx - 0.95, wheelY + 0.04, z + side * 0.98], [bx + 0.95, wheelY + 0.04, z + side * 0.98], 0.08, c.dark)
    }
  }
  for (const end of [x, X]) {
    const dx = (end === x ? -1 : 1) * 0.128
    p.line([end + dx, y + 0.78, z - 1.32], [end + dx, y + 0.78, z + 1.32], 0.107, c.cobalt)
    p.line([end + dx, y + 2.3, z - 1.25], [end + dx, y + 2.3, z + 1.25], 0.102, c.iron)
    for (const side of [-1, 1]) {
      const a = z + side * 0.85
      p.sheet([end + dx, y + 1.2, a - 0.3], [0, 0.91, 0], [0, 0, 0.6], c.blue, 0.095)
      p.line([end + dx * 1.3, y + 1.77, a - 0.25], [end + dx * 1.3, y + 1.92, a + 0.25], 0.038, c.sky)
      p.ring([end + dx, y + 0.48, a], 'x', 0.158, 0.044, c.iron)
      p.dot([end + dx, y + 0.48, a], 0.12, end === x ? c.red : c.butter)
      p.dot([end + dx * 1.2, y + 2.31, a], 0.067, c.red)
    }
    p.box(end - 0.09, y + 0.4, z - 0.35, end + 0.09, y + 2.24, z + 0.35, c.dark, 0.12)
  }
  for (const side of [-1, 1]) {
    const depth = z + side * 1.42
    for (const h of [0.25, 0.4, 0.55]) p.line([x, y + h, depth + 0.082 * side], [X, y + h, depth + 0.082 * side], 0.048, c.grey)
    p.line([x, y + 0.78, depth + 0.044 * side], [X, y + 0.78, depth + 0.044 * side], 0.116, c.cobalt)
    p.line([x, y + 2.3, depth + 0.109 * side], [X, y + 2.3, depth + 0.109 * side], 0.085, c.dark)
    p.line([x, y + 2.5, depth + 0.035 * side], [X, y + 2.5, depth + 0.035 * side], 0.085, c.silver)
    for (let i = 0; i < 12; i++) {
      const a = x + 0.27 + i * 1.63
      const pt = (dx: number, h: number, offset: number): Vec3 => [a + dx, y + h, depth + offset * side]
      const door = i % 3 === 1
      if (door) {
        p.sheet(pt(0, 0.04, 0.06), [1.38, 0, 0], [0, 2.14, 0], c.grey, 0.122)
        for (const k of [0.04, 0.69, 1.34]) p.line(pt(k, 0.06, 0.176), pt(k, 2.17, 0.176), 0.028, c.steel)
        p.line(pt(0.04, 0.07, 0.168), pt(1.34, 0.07, 0.168), 0.041, c.amber)
        for (const k of [0.48, 0.84]) p.dot(pt(k, 0.92, 0.187), 0.062, c.lemon)
      }
      for (const j of door ? [0, 0.7] : [0]) {
        const w = door ? 0.46 : 1.21
        p.sheet(pt(0.1 + j, 1.07, 0.11), [w, 0, 0], [0, 0.92, 0], c.blue, 0.108)
        p.sheet(pt(0.15 + j, 1.2, 0.14), [w - 0.1, 0, 0], [0, 0.65, 0], i % 4 === 0 ? c.amber : c.dusk, 0.096)
        p.line(pt(0.13 + j, 1.72, 0.18), pt(j + w, 1.83, 0.18), 0.033, c.sky)
      }
    }
    const mid = (x + X) * 0.5
    p.sheet([mid - 1.42, y + 1.42, depth + 0.207 * side], [0, 0.61, 0], [2.84, 0, 0], c.ink, 0.093)
    p.sign('QUEENS', mid + 0.31 * side, y + 1.73, depth + 0.254 * side, 2, 0.345, c.amber, side === 1)
    p.dot([mid - 1.008 * side, y + 1.73, depth + 0.24 * side], 0.253, c.orange)
    p.sign('M', mid - 1.008 * side, y + 1.73, depth + 0.29 * side, 0.28, 0.32, c.white, side === 1)
  }
}
