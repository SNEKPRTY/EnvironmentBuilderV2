import { buildRooftopTank } from '../anatomy/street.ts'
import { Paint } from './paint.ts'
import { c } from './street.ts'

function windowBay(p: Paint, x: number, y: number, z: number, size: number, dir: number) {
  const a = x - size / 2, d = (n: number) => z + dir * n
  const lit = p.random() < 0.26
  p.sheet([a, y, z], [0, 1.59, 0], [size, 0, 0], c.ink, 0.2)
  p.sheet([a + 0.105, y + 0.18, d(0.075)], [0, 1.27, 0], [size - 0.21, 0, 0], lit ? c.amber : c.blue, 0.155)
  for (const i of [a, a + size]) p.line([i, y, d(0.075)], [i, y + 1.56, d(0.075)], 0.067, c.plum)
  p.line([a, y + 0.88, d(0.11)], [a + size, y + 0.88, d(0.11)], 0.042, c.sand)
  p.line([a - 0.08, y + 0.02, d(0.146)], [a + size + 0.08, y + 0.02, d(0.146)], 0.108, c.sand)
  p.line([a - 0.03, y + 1.6, d(0.09)], [a + size + 0.03, y + 1.6, d(0.09)], 0.105, c.plum)
  if (p.random() < 0.42) {
    const y0 = y + 0.93 + 0.33 * p.random()
    p.sheet([a + 0.08, y0, d(0.13)], [0, y + 1.51 - y0, 0], [size - 0.16, 0, 0], lit ? c.butter : c.silver, 0.12)
  }
  if (p.random() < 0.21) {
    const edge = dir > 0 ? d(0.18) : d(0.49)
    p.box(x - 0.38, y + 0.08, edge, x + 0.38, y + 0.54, edge + 0.31, c.silver, 0.127)
    for (let i = 0; i < 4; i++) p.line([x - 0.24, y + 0.22 + i * 0.073, d(0.516)], [x + 0.26, y + 0.22 + i * 0.073, d(0.516)], 0.022, c.slate)
  } else if (p.random() < 0.16) {
    p.line([x - 0.26, y + 0.18, d(0.24)], [x + 0.26, y + 0.18, d(0.24)], 0.116, c.clay)
    for (let j = 0; j < 11; j++) p.dot([x - 0.24 + p.random() * 0.46, y + 0.33 + 0.3 * p.random(), d(0.23)], 0.117, j % 2 ? c.leaf : c.lime)
  }
}

function fireEscape(p: Paint, x: number, y: number, z: number, levels: number) {
  for (let k = 0; k < levels; k++) {
    const h = y + 3 * k
    p.sheet([x - 1.9, h, z - 0.94], [0, 0, 0.94], [3.8, 0, 0], c.iron, 0.17)
    for (const a of [x - 1.83, x + 1.83]) {
      p.line([a, h - 0.57, z], [a, h, z - 0.86], 0.051, c.steel)
      p.line([a, h + 0.84, z - 0.94], [a, h + 0.84, z], 0.053, c.iron)
    }
    for (const a of [h, h + 0.84]) p.line([x - 1.94, a, z - 0.94], [x + 1.94, a, z - 0.94], 0.058, c.iron)
    for (let i = 0; i <= 19; i++) {
      const a = x - 1.9 + i * 0.2
      p.line([a, h, z - 0.94], [a, h + 0.85, z - 0.94], 0.031, c.iron)
    }
    if (k + 1 === levels) break
    const dir = k % 2 ? -1 : 1
    for (const a of [z - 0.91, z - 0.43]) {
      p.line([x + 1.33 * dir, h, a], [x - 1.33 * dir, h + 3, a], 0.055, c.iron)
      p.line([x + 1.33 * dir, h + 0.8, a], [x - 1.33 * dir, h + 3.8, a], 0.042, c.iron)
    }
    for (let j = 0; j < 12; j++) {
      const at = x + (1.33 - j * 0.22) * dir
      p.line([at, h + j * 0.25, z - 0.91], [at, h + j * 0.25, z - 0.43], 0.073, c.iron)
    }
  }
}

export function roofline(p: Paint, x: number, X: number, z: number, Z: number, top: number, walkup: boolean) {
  for (const a of [x, X]) p.line([a, top + 0.18, z], [a, top + 0.18, Z], 0.17, c.plum)
  p.line([x, top + 0.22, Z], [X, top + 0.22, Z], 0.16, c.plum)
  p.line([x, top + 0.27, z - 0.19], [X, top + 0.27, z - 0.19], 0.082, c.sand)
  for (let a = x + 0.19; a < X; a += 0.48) p.line([a, top - 0.37, z - 0.12], [a, top - 0.1, z - 0.19], 0.081, c.sand)
  const a = walkup ? X - 2.55 : x + 1.38, b = Z - 2.68
  p.box(a, top, b, a + 1.35, top + 1.47, b + 0.88, c.brick, 0.23)
  p.box(a - 0.14, top + 1.41, b - 0.12, a + 1.49, top + 1.59, b + 1, c.sand, 0.21)
  for (const d of [0.34, 1.02]) {
    p.line([a + d, top + 1.64, b + 0.44], [a + d, top + 1.99, b + 0.44], 0.166, c.clay)
    p.ring([a + d, top + 2.04, b + 0.44], 'y', 0.162, 0.05, c.plum)
  }
  const mast = walkup ? X - 1.02 : X - 2.16
  p.line([mast, top, z + 2], [mast, top + 2.5, z + 2], 0.049, c.iron)
  p.line([mast - 0.89, top + 2.37, z + 2], [mast + 0.89, top + 2.37, z + 2], 0.035, c.steel)
  for (let i = 0; i < 5; i++) {
    const u = mast - 0.82 + 0.41 * i, d = 0.63 - i * 0.08
    p.line([u, top + 2.37, z + 2 - d], [u, top + 2.37, z + 2 + d], 0.025, c.steel)
  }
  if (walkup) {
    p.box(X - 3, top, z + 2.6, X - 1.1, top + 0.43, z + 4.01, c.dark, 0.22)
    p.sheet([X - 2.88, top + 0.53, z + 2.73], [0, 0, 1.16], [1.68, 0, 0], c.water, 0.143)
    for (const i of [0, 0.56, 1.12, 1.68]) p.line([X - 2.88 + i, top + 0.55, z + 2.73], [X - 2.88 + i, top + 0.55, z + 3.89], 0.05, c.steel)
  }
}

export function terraceShell(p: Paint, x: number, X: number, z: number, Z: number, base: number, levels: number, brick: number) {
  const top = base + 3 * levels, span = X - x
  p.sheet([x, base, z], [0, top - base, 0], [span, 0, 0], brick, 0.244)
  p.sheet([x, base, Z], [span, 0, 0], [0, top - base, 0], brick, 0.316)
  p.sheet([x, base, z], [0, 0, Z - z], [0, top - base, 0], brick, 0.328)
  p.sheet([X, base, z], [0, top - base, 0], [0, 0, Z - z], brick, 0.328)
  p.sheet([x, top, z], [0, 0, Z - z], [span, 0, 0], c.slate, 0.35)
}

export function terrace(p: Paint, x: number, X: number, z: number, Z: number, base: number, levels: number, _brick: number, escape = false) {
  const top = base + 3 * levels, span = X - x, center = (x + X) / 2
  const windows = Math.max(1, Math.round(span / 3.2))
  p.line([x, top, z - 0.11], [X, top, z - 0.11], 0.21, c.plum)
  p.line([x, top + 0.17, z - 0.17], [X, top + 0.17, z - 0.17], 0.113, c.sand)
  p.line([x, top, Z], [X, top, Z], 0.15, c.plum)
  for (let k = 0; k < levels; k++) {
    const y = base + k * 3
    for (let i = 0; i < windows; i++) {
      const a = x + ((i + 0.5) * span) / windows
      windowBay(p, a, y + 0.64, z - 0.088, 1.16, -1)
      p.sheet([a - 0.53, y + 0.65, Z + 0.105], [1.06, 0, 0], [0, 1.51, 0], p.random() < 0.29 ? c.amber : c.blue, 0.24)
      p.line([a - 0.56, y + 0.6, Z + 0.14], [a + 0.56, y + 0.6, Z + 0.14], 0.079, c.sand)
    }
    p.line([x, y + 0.14, z - 0.03], [X, y + 0.14, z - 0.03], 0.081, c.plum)
    for (let i = 0; i < span; i++) {
      const a = x + 0.2 + p.random() * (span - 0.9), h = y + 0.24 + Math.floor(p.random() * 16) * 0.153
      p.line([a, h, z - 0.049], [a + 0.32, h, z - 0.049], 0.064, p.random() < 0.5 ? c.rust : c.plum)
    }
  }
  p.line([x + 0.21, base, z - 0.11], [x + 0.21, top, z - 0.11], 0.067, c.steel)
  if (escape) fireEscape(p, center, base + 0.52, z - 0.08, levels)
}

export function storefrontRowShell(p: Paint, x: number, X: number, z: number, Z: number) {
  p.sheet([x, 0, Z], [0, 3.25, 0], [X - x, 0, 0], c.plum, 0.272)
  for (const a of [x, X]) p.sheet([a, 0, z], [0, 3.25, 0], [0, 0, Z - z], c.rust, 0.243)
}

export function storefrontRow(p: Paint, x: number, X: number, z: number, Z: number, names: string[], reverse: boolean) {
  const inks = [c.garnet, c.blue, c.lake, c.plum, c.pine]
  const trim = [c.amber, c.cream, c.mint, c.pink, c.butter]
  const w = (X - x) / names.length, dir = reverse ? 1 : -1
  const front = reverse ? Z : z, d = (a: number) => front + dir * a
  for (const [i, name] of names.entries()) {
    const a = x + w * i, A = a + w, mid = (a + A) / 2
    const color = inks[i % inks.length]!
    const depth = d(-0.18 - p.random() * 0.23)
    p.sheet([a, 0, d(-0.49)], [0, 3.25, 0], [0, 0, 0.55 * dir], c.steel, 0.173)
    p.box(a, 0, Math.min(front, depth), a + 0.26, 3.24, Math.max(front, depth), c.rust, 0.168)
    // Skip splat fascia block on the first front bay where RGB 'CAFÉ SOL · PANADERÍA · FLORES' mounts
    if (reverse || i > 0) {
      p.box(a, 2.39, front - 0.16, A, 3.29, front + 0.16, color, 0.16)
      p.sign(name, mid, 2.86, d(0.23), w - 0.48, 0.62, trim[i % trim.length]!, reverse)
    } else {
      for (const u of [a, A]) p.line([u, 2.39, front - 0.18], [u, 3.29, front - 0.18], 0.05, color)
      for (const h of [2.39, 3.29]) p.line([a, h, front - 0.18], [A, h, front - 0.18], 0.05, color)
    }
    p.line([a, 3.26, d(0.2)], [A, 3.26, d(0.2)], 0.085, trim[i % trim.length]!)
    p.sheet([a + 0.41, 0.07, d(-0.08)], [0, 2.15, 0], [1, 0, 0], c.blue, 0.143)
    p.line([a + 0.53, 0.82, d(0)], [a + 0.53, 1.36, d(0)], 0.043, c.silver)
    p.line([a + 1.5, 0.03, d(0)], [a + 1.5, 2.36, d(0)], 0.075, c.ink)
    if (i % 2 === 0) {
      for (let j = 0; j < 2; j++) {
        const h = 1.03 + j * 0.57
        p.line([a + 1.63, h, d(0.025)], [A - 0.31, h, d(0.025)], 0.045, c.plum)
        for (let l = 0; l < 7; l++) {
          const at = a + 1.84 + (l * (w - 2.26)) / 7
          p.line([at, h + 0.1, d(0.009)], [at, h + 0.17 + 0.24 * p.random(), d(0.009)], 0.09, inks[(j + l) % 5]!)
        }
      }
      p.line([a + 1.59, 0.61, d(0.064)], [A - 0.21, 0.61, d(0.064)], 0.11, c.plum)
    } else {
      for (let h = 0.14; h < 2.38; h += 0.16) p.line([a + 1.63, h, d(-0.09)], [A - 0.26, h, d(-0.09)], 0.097, c.grey)
      p.line([mid + 0.47, 0.12, d(0.05)], [mid + 0.99, 0.12, d(0.05)], 0.084, c.iron)
    }
  }
}

export function rooftopTank(p: Paint, x: number, y: number, z: number) {
  buildRooftopTank(p, x, y, z)
}
