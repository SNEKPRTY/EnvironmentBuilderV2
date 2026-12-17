import { sculptTemplate, stampTemplate, soft } from '../ink.ts'
import type { Piece } from '../sectors.ts'
import type { Paint, Vec3 } from '../scenery/paint.ts'
import { c } from '../scenery/street.ts'

export const storefrontAnatomySpec = {
  stanchionBaseY: 0,
  doorPullMinClearanceM: 0.04,
  canopyBracketStepCount: 3,
}

const woodPalette = [c.ink, c.plum, c.rust, c.brick, c.clay, c.copper, c.sand]
const bottlePalette = [c.ink, c.teal, c.mint, c.amber, c.red, c.white, c.water]
const steelPalette = [c.ink, c.iron, c.steel, c.silver, c.pine]

function bottleTemplate(colorIdx: number) {
  return sculptTemplate(
    'anatomy:bottle:' + colorIdx,
    301 + colorIdx,
    bottlePalette,
    S => {
      S.lathe([0, 0, 0], 0.24, (t: number) => (t < 0.62 ? 0.042 : t < 0.8 ? 0.042 - (t - 0.62) * 0.14 : 0.017), { r: [0, colorIdx, colorIdx, 5] }, { res: 0.025 })
    },
    { res: 0.025 },
  )
}

function pendantTemplate(shadeColor: number) {
  return sculptTemplate(
    'anatomy:pendant:' + shadeColor.toString(16),
    351,
    [c.ink, c.iron, shadeColor, c.butter],
    S => {
      // Ceiling rose, drop cord tube, flared lathe shade, warm inner bulb
      S.lathe([0, 0.41, 0], 0.04, 0.06, { r: [0, 1, 1, 1] }, { res: 0.03 })
      S.tube([[0, 0.42, 0], [0, 0.08, 0]], 0.015, 0.015, { r: [0, 0, 1, 1] }, { res: 0.025 })
      S.lathe([0, -0.05, 0], 0.14, (t: number) => 0.22 * (1 - 0.68 * t), { r: [0, 2, 2, 2] }, { res: 0.035 })
    },
    { res: 0.032 },
  )
}

function stanchionTemplate() {
  return sculptTemplate(
    'anatomy:stanchion',
    377,
    steelPalette,
    S => {
      // Bolted steel baseplate meeting y=0 flush, upright steel post, top flange collar
      S.box([0, 0.025, 0], [0.09, 0.025, 0.09], { r: [1, 2, 3, 3] }, { rd: 0.008, res: 0.03 })
      S.lathe([0, 0.04, 0], 0.16, [0.068, 0.052], { r: [1, 4, 4, 3] }, { res: 0.03 })
    },
    { res: 0.03 },
  )
}

export function buildPendantLamps(p: Paint, x0: number, ceilingY: number, shadeColor: number) {
  const tpl = pendantTemplate(shadeColor)
  for (let k = 0; k < 3; k++) {
    const x = x0 + 3 * k
    stampTemplate(p, tpl, [x, ceilingY - 0.36, 8.8])
    p.dot([x, ceilingY - 0.41, 8.8], 0.115, 0xfbff86)
  }
}

export function buildBottleRow(p: Paint, x: number, y: number, z: number, count: number, stepX: number, seedOffset: number) {
  for (let j = 0; j < count; j++) {
    if (p.random() < 0.11) continue
    const idx = ((seedOffset + j) % 5) + 1
    const tpl = bottleTemplate(idx)
    stampTemplate(p, tpl, [x + j * stepX, y, z], { scale: 0.92 })
  }
}

export function buildCheckoutRegister(p: Paint, x: number, floorY: number, z: number) {
  const tpl = sculptTemplate(
    'anatomy:register',
    401,
    [c.ink, c.iron, c.steel, c.mint, c.silver],
    S => {
      S.box([0, 0.07, 0], [0.24, 0.07, 0.19], { r: [0, 1, 2, 2] }, { rd: 0.015, res: 0.04 })
      S.box([0, 0.21, 0.04], [0.22, 0.11, 0.14], { r: [1, 2, 4, 4] }, { rd: 0.02, res: 0.04 })
      S.box([0, 0.34, -0.05], [0.17, 0.08, 0.04], { r: [0, 3, 3, 3] }, { rd: 0.01, res: 0.035 })
    },
    { res: 0.04 },
  )
  stampTemplate(p, tpl, [x, floorY, z])
}

export function buildDoorHardware(p: Paint, piece: Piece) {
  const [x, y, z, X, Y, Z] = piece.bounds
  const d = (z + Z) * 0.5
  // Aluminum perimeter stiles/rails, lower kickplate, overhead slide rail track, tubular D-pull
  for (const a of [x, X]) p.line([a, y, d], [a, Y, d], 0.052, c.dark)
  for (const b of [y, Y]) p.line([x, b, d], [X, b, d], 0.052, c.dark)
  p.box(x + 0.02, y, z, X - 0.02, y + 0.32, Z, c.moss, 0.085)
  // Overhead sliding door track rail inside bounds
  p.box(x, Y - 0.07, z, X, Y, Z, c.steel, 0.045)
  // Vertical D-pull handle + standoffs
  p.line([x + 0.19, y + 0.78, z - 0.038], [x + 0.19, y + 1.32, z - 0.038], 0.03, c.amber)
  for (const hy of [y + 0.84, y + 1.26]) p.line([x + 0.19, hy, z], [x + 0.19, hy, z - 0.038], 0.018, c.silver)
  // Open placard & glass diagonal sheen
  p.box(X - 0.73, y + 1.4, z, X - 0.19, y + 1.74, Z, c.pine, 0.08)
  p.sign('OPEN', X - 0.46, y + 1.57, z - 0.04, 0.48, 0.18, c.butter)
  p.line([x, y + 0.4, z], [X, y + 0.4, z], 0.024, c.mint)
}

export function buildCanopyAssembly(p: Paint, piece: Piece) {
  const [x, y, z, X, Y, Z] = piece.bounds
  // Scalloped canvas roof + valance
  for (let i = 0; i < 16; i++) {
    const a = x + ((X - x) * i) / 16
    const w = (X - x) / 16
    const stripe = i % 2 ? c.cream : c.red
    p.sheet([a, y + 0.08, z], [0, Y - y - 0.08, Z - z], [w, 0, 0], stripe, 0.1)
    p.sheet([a, y, z], [0, 0.11, 0], [w, 0, 0], stripe, 0.065)
    p.dot([a + w * 0.5, y + 0.051, z], 0.105, stripe, [0, 0, -1])
  }
  // Wall ledger beam + 3 tubular diagonal truss brackets + front header bar
  p.line([x, Y - 0.02, Z - 0.03], [X, Y - 0.02, Z - 0.03], 0.042, c.iron)
  p.line([x, y, z], [X, y, z], 0.034, c.dark)
  for (const bx of [x + 0.12, (x + X) * 0.5, X - 0.12]) {
    p.line([bx, y, z], [bx, y, Z], 0.035, c.dark)
    p.line([bx, y, z], [bx, Y, Z], 0.038, c.pine)
    p.dot([bx, y, z + 0.03], 0.046, c.amber)
  }
}

export function buildSupportStanchion(p: Paint, piece: Piece) {
  const [x, y, z, X, Y, Z] = piece.bounds
  const mx = (x + X) * 0.5
  const mz = (z + Z) * 0.5
  const r = Math.min((X - x) * 0.5, (Z - z) * 0.5)
  // Baseplate seated flush on y=0 + steel shaft + upper canopy collar
  const foot = stanchionTemplate()
  stampTemplate(p, foot, [mx, y, mz], { scale: 0.72 })
  p.cylinder([mx, y + 0.12, mz], [mx, Y, mz], Math.max(0.03, r), c.pine, 0.05)
  for (const h of [y + 0.22, Y - 0.16]) p.ring([mx, h, mz], 'y', r + 0.012, 0.024, c.amber)
}

export function buildSofaCushions(p: Paint, positions: number[], y: number, z: number) {
  for (let i = 0; i < positions.length; i++) {
    soft(p, [positions[i]!, y, z], [0.36, 0.27, 0.168], i === 1 ? c.lemon : c.leaf)
  }
}

export function buildWoodCrateSample(p: Paint, x: number, y: number, z: number) {
  const tpl = sculptTemplate(
    'anatomy:crate-base',
    433,
    woodPalette,
    S => {
      S.box([0, 0.16, 0], [0.19, 0.16, 0.19], { r: [1, 2, 5, 6] }, { rd: 0.01, res: 0.06 })
      S.box([0, 0.20, 0], [0.15, 0.14, 0.15], { r: [0, 0, 0, 0] }, { neg: true })
    },
    { res: 0.06 },
  )
  stampTemplate(p, tpl, [x + 0.2, y, z + 0.2])
}
