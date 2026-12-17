import { buildCanopyAssembly, buildDoorHardware, buildSupportStanchion } from '../anatomy/storefront.ts'
import type { Piece, Portal, Sector } from '../sectors.ts'
import { Paint } from './paint.ts'
import { c, extents } from './street.ts'

function frame(p: Paint, x: number, y: number, z: number, X: number, Y: number, r: number, color: number) {
  for (const a of [x, X]) p.line([a, y, z], [a, Y, z], r, color)
  for (const b of [y, Y]) p.line([x, b, z], [X, b, z], r, color)
}

export function moving(p: Paint, piece: Piece) {
  const [x, y, z, X, Y, Z] = piece.bounds
  const d = (z + Z) / 2
  switch (piece.kind) {
    case 'door':
      buildDoorHardware(p, piece)
      break
    case 'panel':
      frame(p, x, y, d, X, Y, 0.024, c.silver)
      for (const a of [0.14, 0.23, 0.69]) {
        const i = x + (X - x) * a
        p.line([i, y + 0.44, z], [i + 0.33, Y - 0.21, z], 0.014, c.sky)
      }
      for (const i of [x + 0.47, X - 0.36]) p.line([i, Y - 0.1, d], [i, Y - 0.37, d], 0.009, c.ink)
      p.box(x + 0.19, Y - 0.65, d, x + 0.82, Y - 0.31, Z, c.amber, 0.088)
      p.sign('2.99', x + 0.51, Y - 0.46, z - 0.011, 0.54, 0.22, c.wine)
      break
    case 'partition':
      for (let i = 0; i < 12; i++) {
        const a = x + (i * (X - x)) / 12
        p.box(a, y, z, a + (X - x) / 12 - 0.014, Y, Z, i % 3 ? c.rust : c.sand, 0.12)
        p.line([a, y, z - 0.016], [a, Y, z - 0.016], 0.017, c.plum)
      }
      for (const h of [y + 0.32, Y - 0.34]) p.line([x, h, z], [X, h, z], 0.063, c.wine)
      p.line([x, y + 0.32, z - 0.06], [X, Y - 0.34, z - 0.06], 0.063, c.clay)
      p.line([X, y + 0.32, z - 0.06], [x, Y - 0.34, z - 0.06], 0.063, c.clay)
      break
    case 'support':
      buildSupportStanchion(p, piece)
      break
    case 'canopy':
      buildCanopyAssembly(p, piece)
      break
  }
}

type Opening = [number, number, number, number]

function frontageTrim(p: Paint, x: number, X: number, z: number, y: number, Y: number, holes: Opening[], body: number) {
  const highlight = body === c.silver ? c.chalk : body === c.brick ? c.clay : c.sand
  const sorted = [...holes].sort((u, v) => u[0] - v[0])
  for (const [a, A, b, B] of sorted) {
    frame(p, a, b, z - 0.045, A, B, 0.055, c.dark)
    if (b > y + 0.2) p.box(a - 0.08, b - 0.12, z - 0.14, A + 0.08, b, z + 0.04, c.plum, 0.115)
  }
  // Scattered projecting relief bricks proud of the facade plane
  for (let row = 0; row * 0.168 < Y - y; row++) {
    const h = y + row * 0.168 + 0.083
    if (h < y + 0.07 || h > Y - 0.07) continue
    for (let u = x + (row % 2) * 0.18; u < X; u += 0.36) {
      if (sorted.some(([a, A, b, B]) => u + 0.33 > a - 0.04 && u < A + 0.04 && h > b - 0.04 && h < B + 0.04)) continue
      if (p.random() > 0.07) continue
      p.line([u + 0.05, h, z - 0.047], [u + 0.29, h, z - 0.047], 0.058, p.random() < 0.59 ? highlight : c.plum)
    }
  }
}

function frontageShell(p: Paint, x: number, X: number, z: number, y: number, Y: number, holes: Opening[], body: number) {
  function fill(a: number, A: number, b: number, B: number) {
    if (A <= a || B <= b) return
    p.sheet([a, b, z], [0, B - b, 0], [A - a, 0, 0], body, 0.16)
  }
  let edge = x
  for (const [a, A, b, B] of [...holes].sort((u, v) => u[0] - v[0])) {
    fill(edge, a, y, Y)
    fill(a, A, y, b)
    fill(a, A, B, Y)
    edge = A
  }
  fill(edge, X, y, Y)
}

function hanging(p: Paint, x: number, y: number, z: number, w: number, h: number, text: string, color: number) {
  for (const a of [x - w * 0.38, x + w * 0.38]) p.line([a, y + h * 0.5, z], [a, y + h, z], 0.018, c.steel)
  p.box(x - w / 2, y - h / 2, z, x + w / 2, y + h / 2, z + 0.08, color, 0.1)
  p.sign(text, x, y, z - 0.05, w * 0.88, h * 0.71, c.white)
}

function fascia(p: Paint, x: number, X: number, z: number, d: number, y: number, Y: number, color: number) {
  p.sheet([x, y, z - d], [0, Y - y, 0], [X - x, 0, 0], color, 0.152)
  for (const u of [x, X]) p.sheet([u, y, z - d], [0, 0, d], [0, Y - y, 0], color, 0.14)
  for (const h of [y, Y]) p.sheet([x, h, z - d], [0, 0, d], [X - x, 0, 0], color, 0.14)
}

function windows(s: Sector, portals: Portal[]): Opening[] {
  return portals
    .filter(h => h.kind === 'window' && h.to === s.id && h.from === 'sidewalk')
    .map(h => [Math.min(h.a[0], h.b[0]), Math.max(h.a[0], h.b[0]), h.bottom, h.top])
}

/** Flat wall shells & fallback fascia letters for Pure-Splat consumers (skipped in Hybrid mode). */
export function storefrontShell(p: Paint, sector: Sector, pieces: Piece[], portals: Portal[]) {
  const [x, z, X, Z] = extents(sector), { floor, ceiling } = sector
  const grocery = sector.id === 'grocery'
  const [a, b, , A, B] = pieces.find(q => q.id === 'door-' + sector.id)!.bounds
  const holes: Opening[] = [[a, A, b, B], ...windows(sector, portals)]
  const wall = grocery ? c.rust : c.silver
  frontageShell(p, x, X, z, 0, ceiling, holes, wall)
  p.sheet([x, 0, Z], [X - x, 0, 0], [0, ceiling, 0], wall, 0.22)
  p.sheet([x, ceiling, z], [X - x, 0, 0], [0, 0, Z - z], c.sand, 0.245)
  p.sheet([X, 0, z], [0, ceiling, 0], [0, 0, Z - z], wall, 0.21)
  p.sheet([a, 0, z], [0, floor, 0], [A - a, 0, 0], c.moss, 0.1)
  if (grocery) {
    const side = (from: number, to: number, y0: number, y1: number) => p.sheet([x, y0, from], [0, 0, to - from], [0, y1 - y0, 0], c.rust, 0.18)
    const corner = portals.find(h => h.kind === 'window' && h.to === sector.id && h.from === 'west')
    if (corner) {
      const from = Math.min(corner.a[1], corner.b[1]), to = Math.max(corner.a[1], corner.b[1])
      side(z, from, 0, ceiling)
      side(from, to, 0, corner.bottom)
      side(from, to, corner.top, ceiling)
      side(to, Z, 0, ceiling)
    } else side(z, Z, 0, ceiling)
    fascia(p, x - 0.03, X, z, 0.19, 2.84, 3.83, c.pine)
    p.sign('ORCHARD MARKET', (x + X) / 2, 3.38, z - 0.29, X - x - 2.4, 0.68, c.butter)
    p.sheet([-1.77, 0.83, z - 0.093], [0, 0.61, 0], [0.64, 0, 0], c.cream, 0.072)
    p.sheet([-1.03, 0.87, z - 0.1], [0, 0.55, 0], [0.37, 0, 0], c.butter, 0.064)
  } else {
    p.sheet([x, 0, z], [0, 0, Z - z], [0, ceiling, 0], c.silver, 0.21)
    fascia(p, x, X, z, 0.22, 2.57, 3.62, c.lake)
    p.sign('WASH & FOLD', x + 4.05, 3.08, z - 0.31, 7.48, 0.72, c.chalk)
  }
}

export function apartmentShell(p: Paint, s: Sector, portals: Portal[]) {
  const [x, z, X, Z] = extents(s)
  frontageShell(p, x, X, z, 3, 6.2, windows(s, portals), c.brick)
  p.sheet([x, 3.06, z], [0, 0, Z - z], [0, 3.14, 0], c.rust, 0.216)
  p.sheet([X, 3.06, z], [0, 3.14, 0], [0, 0, 10.25 - z], c.sand, 0.213)
  p.sheet([X, 3.06, 11.75], [0, 3.14, 0], [0, 0, 0.25], c.sand, 0.13)
  p.sheet([X, 5.5, 10.25], [0, 0.7, 0], [0, 0, 1.5], c.sand, 0.13)
  p.sheet([x, 3, Z], [X - x, 0, 0], [0, 3.2, 0], c.rust, 0.24)
  p.sheet([x, 6.2, z], [X - x, 0, 0], [0, 0, Z - z], c.sand, 0.24)
}

export function storefront(p: Paint, sector: Sector, pieces: Piece[], portals: Portal[]) {
  const [x, z, X] = extents(sector), { floor, ceiling } = sector
  const grocery = sector.id === 'grocery'
  const [a, b, , A, B] = pieces.find(q => q.id === 'door-' + sector.id)!.bounds
  const holes: Opening[] = [[a, A, b, B], ...windows(sector, portals)]
  const wall = grocery ? c.rust : c.silver
  frontageTrim(p, x, X, z, 0, ceiling, holes, wall)
  p.line([a, floor, z], [A, floor, z], 0.027, c.lemon)
  if (grocery) {
    const corner = portals.find(h => h.kind === 'window' && h.to === sector.id && h.from === 'west')
    if (corner) {
      const { bottom, top } = corner
      const from = Math.min(corner.a[1], corner.b[1]), to = Math.max(corner.a[1], corner.b[1])
      for (const i of [from, (from + to) / 2, to]) p.line([x, bottom, i], [x, top, i], 0.051, c.pine)
      p.line([x, bottom, from], [x, bottom, to], 0.076, c.dark)
    }
    for (const u of [x + 0.18, x + 0.43, X - 0.24]) p.line([u, 0.04, z - 0.105], [u, 2.65, z - 0.105], 0.047, c.pine)
    // Fascia border molding & 3 gooseneck sign lamps (keeps face clear for RGB sign in Hybrid mode)
    for (const u of [x - 0.03, X]) p.sheet([u, 2.84, z - 0.22], [0, 0, 0.22], [0, 0.99, 0], c.pine, 0.12)
    for (const h of [2.84, 3.83]) p.line([x, h, z - 0.22], [X, h, z - 0.22], 0.04, c.amber)
    for (const u of [0.19, 0.5, 0.81]) {
      const px = x + u * (X - x)
      p.line([px, 3.86, z], [px, 3.98, z - 0.45], 0.042, c.iron)
      p.line([px, 3.98, z - 0.45], [px, 3.89, z - 0.56], 0.042, c.iron)
      p.line([px - 0.21, 3.89, z - 0.56], [px + 0.21, 3.89, z - 0.56], 0.077, c.dark)
      p.line([px - 0.18, 3.84, z - 0.57], [px + 0.18, 3.84, z - 0.57], 0.044, c.butter)
    }
    for (const [u, U] of [[x + 0.15, a - 0.05], [A + 0.05, X - 0.15]]) {
      p.line([u, 0.13, z - 0.071], [U, 0.13, z - 0.071], 0.123, c.wine)
      p.line([u, 0.26, z - 0.099], [U, 0.26, z - 0.099], 0.039, c.clay)
    }
    p.line([-8.02, 0.598, z - 0.11], [-5.47, 0.598, z - 0.11], 0.072, c.pine)
    p.line([-8.02, 0.667, z - 0.142], [-5.47, 0.667, z - 0.142], 0.036, c.amber)
    p.box(-3.83, 2.49, z - 0.17, -0.42, 2.83, z - 0.02, c.garnet, 0.11)
    p.sign('ABARROTES', -2.13, 2.66, z - 0.225, 3, 0.28, c.white)
    p.box(-5.3, 0.4, z - 0.05, -4.1, 2.21, z + 0.02, c.cream, 0.12)
    for (let i = 0; i < 3; i++) {
      const h = 0.7 + i * 0.59
      p.sign(['FRUTA', 'CAFÉ', 'PAN'][i]!, -4.7, h, z - 0.1, 1, 0.27, c.wine)
      p.line([-5.11, h - 0.2, z - 0.11], [-4.26, h - 0.2, z - 0.11], 0.023, c.clay)
    }
    hanging(p, -1.21, 1.93, z - 0.18, 1.21, 0.52, 'ATM', c.teal)
    // Community bulletin board timber frame (RGB poster collage sits cleanly inside)
    frame(p, -1.84, 0.72, z - 0.08, -0.57, 1.51, 0.045, c.plum)
  } else {
    for (const [u, U, b0, B0] of holes.filter(h => h[2] > 0.5)) {
      p.line([(u + U) / 2, b0, z], [(u + U) / 2, B0, z], 0.031, c.steel)
      p.line([u + 0.12, b0 + 0.06, z], [u + 0.63, B0 - 0.23, z], 0.022, c.sky)
    }
    for (const u of [x, X]) p.sheet([u, 2.57, z - 0.24], [0, 0, 0.24], [0, 1.05, 0], c.lake, 0.12)
    p.line([x, 3.58, z - 0.26], [X, 3.58, z - 0.26], 0.054, c.mint)
    p.line([x, 2.58, z - 0.25], [X, 2.58, z - 0.25], 0.068, c.cobalt)
    p.box(X - 1.98, 2.64, z - 0.27, X - 0.1, 3.46, z - 0.19, c.cobalt, 0.122)
    p.sign('洗衣', X - 1.04, 3, z - 0.33, 1.72, 0.58, c.white)
    p.sign('24 H', x + 1.62, 1.74, z - 0.02, 1.64, 0.44, c.lemon)
    for (let i = 0; i < 3; i++) p.line([A + 0.47, 0.88 + i * 0.091, z], [X - 0.5, 0.88 + i * 0.091, z], 0.035, [c.cobalt, c.water, c.mint][i]!)
    hanging(p, X - 1.09, 1.78, z - 0.12, 1.19, 0.44, 'LIBRE', c.teal)
  }
}

export function stairs(p: Paint, sector: Sector) {
  const [x, z, X] = extents(sector)
  const landing = 10
  for (const i of [x + 0.14, X - 0.14]) {
    p.line([i, 0.84, z + 0.36], [i, 4.05, landing], 0.052, c.copper)
    for (let j = 0; j < 5; j++) {
      const t = j / 4, y = t * 3.2, d = z + 0.36 + (landing - z - 0.36) * t
      p.line([i, y, d], [i, y + 0.87, d], 0.032, c.dark)
    }
  }
  for (const a of [x + 0.054, X - 0.054]) {
    p.line([a, 0.03, z - 0.05], [a, 6.2, z - 0.05], 0.086, c.wine)
    for (let i = 0; i < 7; i++) p.line([a - 0.051, 0.37 + i * 0.74, z - 0.1], [a + 0.051, 0.37 + i * 0.74, z - 0.1], 0.088, c.rust)
  }
  p.line([x, 3.39, z - 0.13], [X, 3.39, z - 0.13], 0.15, c.steel)
  p.line([x, 3.53, z - 0.16], [X, 3.53, z - 0.16], 0.069, c.sand)
  p.box(x + 0.24, 2.69, z - 0.14, X - 0.24, 3.22, z, c.ink, 0.15)
  p.sign('38-04', x + 1, 2.94, z - 0.19, 1.12, 0.36, c.amber)
  p.line([x + 0.4, 2.56, z + 0.05], [X - 0.4, 2.56, z + 0.05], 0.05, c.butter)
}

export function apartment(p: Paint, s: Sector, portals: Portal[]) {
  const [x, z, X] = extents(s)
  const openings = windows(s, portals)
  frontageTrim(p, x, X, z, 3, 6.2, openings, c.brick)
  p.line([x, 6.12, z - 0.13], [X, 6.12, z - 0.13], 0.122, c.wine)
  p.line([x, 6.22, z - 0.18], [X, 6.22, z - 0.18], 0.061, c.clay)
  for (const u of [x + 0.16, X - 0.14]) {
    p.line([u, 3.83, z - 0.097], [u, 6.15, z - 0.097], 0.068, c.steel)
    for (const h of [4.06, 5.84]) p.line([u - 0.094, h, z - 0.14], [u + 0.094, h, z - 0.14], 0.041, c.sand)
  }
  for (const [a, A, b, B] of openings) {
    const mid = (a + A) / 2
    p.line([a - 0.14, B + 0.08, z - 0.1], [A + 0.14, B + 0.08, z - 0.1], 0.124, c.wine)
    p.line([a - 0.14, B + 0.164, z - 0.16], [A + 0.14, B + 0.164, z - 0.16], 0.059, c.sand)
    p.line([mid, B - 0.008, z - 0.155], [mid, B + 0.194, z - 0.155], 0.087, c.sand)
    p.line([mid, b, z - 0.048], [mid, B, z - 0.048], 0.039, c.dark)
    p.line([a, b, z - 0.089], [A, b, z - 0.089], 0.068, c.sand)
    p.line([a, 5.05, z - 0.06], [A, 5.05, z - 0.06], 0.047, c.dark)
    p.line([a, 5.66, z], [A, 5.66, z], 0.09, c.rust)
    for (const i of [a + 0.08, A - 0.08]) p.line([i, b, z + 0.04], [i, B, z + 0.04], 0.087, c.cream)
    if (a < -6) {
      p.box(a + 0.21, b - 0.04, z - 0.34, A - 0.21, b + 0.22, z, c.clay, 0.117)
      for (let i = 0; i < 18; i++) {
        const u = a + 0.23 + p.random() * 1.05, h = b + 0.2 + 0.24 * p.random()
        p.dot([u, h, z - 0.23], 0.117, i % 3 ? c.leaf : c.lime)
        if (i % 2 === 0) p.dot([u, h + 0.063, z - 0.329], 0.068, i % 4 ? c.pink : c.lemon)
      }
    } else if (a > -4) {
      p.box(a + 0.22, b, z - 0.42, A - 0.52, b + 0.5, z + 0.03, c.silver, 0.126)
      for (const u of [a + 0.32, A - 0.62]) p.line([u, b, z - 0.377], [u, b - 0.16, z], 0.043, c.steel)
      for (let i = 0; i < 4; i++) p.line([a + 0.32, b + 0.11 + 0.087 * i, z - 0.456], [A - 0.62, b + 0.11 + 0.087 * i, z - 0.456], 0.026, c.slate)
    }
  }
}
