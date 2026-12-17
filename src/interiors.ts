import { usesOrchard } from './scene.ts'
import type { Block } from './sectors.ts'
import { Paint } from './scenery/paint.ts'
import { buildBottleRow, buildCheckoutRegister, buildPendantLamps, buildSofaCushions } from './anatomy/storefront.ts'
import { buildWasherBank } from './anatomy/washer.ts'

const bone = 0xc7dcd0, white = 0xffffff, plum = 0x45293f, steel = 0x7f708a, ink = 0x2e222f,
  dark = 0x323353, turquoise = 0x0b8a8f, teal = 0x0b5e65, blush = 0xf68181, gold = 0xf9c22b,
  red = 0xea4f36, peach = 0xfdcbb0, blue = 0x4d65b4, wood = 0x9e4539
const labels = [red, gold, blue, 0x1ebc73, 0xe83b3b, white, turquoise]

export function interiors(block: Block) {
  if (!usesOrchard(block)) return []
  const floor = (id: string) => block.sectors.find(s => s.id === id)!.floor
  const g = new Paint('stock', 'grocery', block.seed), h = floor('grocery')
  const l = new Paint('washroom', 'laundry', block.seed)
  const drum = new Paint('washer', 'laundry', block.seed)
  const a = new Paint('living', 'apartment', block.seed)

  // Sculpted Anatomy pendant lamps across all three interiors
  buildPendantLamps(g, -8, 2.81, teal)
  buildPendantLamps(l, 4, 2.81, teal)
  buildPendantLamps(a, -8, 5.96, gold)

  // Corner grocery: refrigerated beverage coolers with sculpted bottle rows & backlit header
  g.box(-9.7, h, 11, -0.3, h + 2.18, 11.7, teal, 0.18)
  for (let c = 0; c < 8; c++) {
    const x = -9.65 + c * 1.16
    g.sheet([x, h + 0.19, 10.9], [0, 1.69, 0], [1.09, 0, 0], dark, 0.11)
    for (let row = 0; row < 4; row++) {
      const y = h + 0.27 + 0.39 * row
      g.line([x, y, 10.75], [x + 1.07, y, 10.75], 0.041, bone)
      if (row === 1 && c % 2 === 0) {
        buildBottleRow(g, x + 0.15, y + 0.03, 10.78, 5, 0.19, c + row)
      } else {
        for (let j = 0; j < 6; j++) {
          if (g.random() < 0.11) continue
          const X = x + 0.12 + j * 0.16
          g.line([X, y + 0.08, 10.78], [X, y + 0.24, 10.78], 0.069, labels[(c * 3 + row + (j >> 2)) % 7]!)
          g.dot([X, y + 0.32, 10.78], 0.041, white)
        }
      }
    }
    g.line([x + 0.01, h + 0.19, 10.69], [x + 0.01, h + 1.82, 10.69], 0.032, bone)
    g.line([x + 0.12, h + 0.71, 10.65], [x + 0.12, h + 1.16, 10.65], 0.024, white)
  }
  g.sign('COLD    DRINKS', -5, h + 2.03, 10.74, 5.8, 0.22, white)
  for (let i = 0; i < 6; i++) {
    const z = 5 + i
    g.box(-9.7, h, z, -8.84, h + 0.88, z + 0.94, wood, 0.15)
    for (let j = 0; j < 45; j++) {
      g.dot([-9.57 + g.random() * 0.65, h + 0.91 + g.random() * 0.16, z + 0.08 + g.random() * 0.77], 0.103, [red, gold, 0x91db69][i % 3]!)
    }
  }
  for (let y = 0; y < 5; y++) {
    g.box(-7, h + 0.06 + y * 0.34, 6, -5.9, h + 0.12 + y * 0.34, 10, wood)
    for (let i = 0; i < 19; i++) {
      for (const x of [-6.9, -6.05]) {
        const b = h + 0.22 + y * 0.34
        g.line([x, b, 6.14 + 0.2 * i], [x, b + 0.095, 6.14 + 0.2 * i], 0.085, labels[(y + (i >> 2)) % 7]!)
      }
    }
  }
  // Checkout counter & Ink Studio sculpted register
  g.box(-2, h, 5.5, -0.5, h + 0.96, 8.4, wood)
  g.box(-2, h + 0.96, 5.5, -0.5, h + 1.05, 8.4, bone, 0.1)
  buildCheckoutRegister(g, -1.35, h + 1.05, 6.82)

  // Laundromat: Anatomy front-load washer bank & concentric rotating rotor (pivot=[5, 0.78, 10.4])
  buildWasherBank(l, drum)
  l.box(2.55, 1.81, 11.48, 11.45, 2.57, 11.66, teal)
  l.sign('WASH   AND   FOLD', 7, 2.17, 11.28, 7.5, 0.4, white)
  l.box(3.5, 0.53, 5.5, 4.3, 0.65, 8, red)
  l.box(3.5, 0.65, 5.5, 3.62, 1.12, 8, red)
  for (const z of [5.75, 7.7]) l.box(3.6, 0.12, z, 4.1, 0.53, z + 0.1, ink)
  l.box(8, 0.94, 6.2, 9.5, 1.05, 8.6, bone)
  for (const x of [8.14, 9.34]) for (const z of [6.34, 8.46]) l.line([x, 0.13, z], [x, 0.96, z], 0.054, steel)
  for (let i = 0; i < 4; i++) l.box(8.18, 1.12 + i * 0.1, 6.57, 8.93, 1.19 + i * 0.1, 7.14, i % 2 ? blush : blue, 0.075)

  // Upstairs apartment: warm living space, woven rug, couch cushions, table, bed, counter & plants
  a.sheet([-8.5, 3.22, 6.26], [0, 0, 2.08], [3.9, 0, 0], (x, _y, z) =>
    [plum, wood, 0xe6904e, wood][Math.floor((Math.abs(x + 6.55) + Math.abs(z - 7.3)) * 5) % 4]!, 0.105)
  a.box(-8, 3.36, 8.4, -5, 3.66, 9.5, teal)
  a.box(-8, 3.55, 9.2, -5, 4.14, 9.5, turquoise)
  for (const x of [-7.8, -5.2]) a.box(x - 0.16, 3.49, 8.4, x + 0.16, 3.91, 9.38, teal)
  buildSofaCushions(a, [-7.22, -6.51, -5.8], 3.97, 9.01)
  a.box(-7, 3.68, 6.8, -5.8, 3.79, 7.6, wood, 0.08)
  for (const x of [-6.86, -5.94]) for (const z of [6.94, 7.46]) a.line([x, 3.22, z], [x, 3.71, z], 0.051, plum)
  a.box(-6.61, 3.84, 7, -6.07, 3.9, 7.3, blue, 0.053)
  a.cylinder([-6.82, 3.83, 7.29], [-6.82, 4, 7.29], 0.077, bone, 0.035)
  a.box(-3, 3.38, 4.5, -0.5, 3.73, 6.5, peach)
  a.box(-2.29, 3.77, 4.48, -0.49, 3.83, 6.54, (x, _y, z) => Math.sin(x * 24) + Math.sin(z * 22) > 1 ? gold : wood, 0.09)
  buildSofaCushions(a, [-2.64], 3.83, 5.04)
  buildSofaCushions(a, [-2.64], 3.83, 5.96)
  a.box(-9.7, 3.2, 11, -4, 4.15, 11.7, wood)
  a.box(-9.7, 4.15, 10.96, -4, 4.22, 11.7, bone)
  a.box(-7.86, 4.54, 11.82, -5.21, 5.74, 11.92, plum)
  a.sheet([-7.72, 4.68, 11.66], [0, 0.92, 0], [2.36, 0, 0], (_x, y) => y > 5.1 ? blush : blue, 0.08)
  for (const x of [-8.93, -4.68]) {
    a.cylinder([x, 4.26, 11.28], [x, 4.56, 11.28], 0.163, red)
    for (let i = 0; i < 9; i++) {
      a.line([x, 4.56, 11.28], [x + 0.23 * Math.cos(i), 4.76 + 0.18 * a.random(), 11.28 + 0.22 * Math.sin(i)], 0.066, i % 2 ? 0x91db69 : teal)
    }
  }
  return [g.finish(), l.finish(), drum.finish(), a.finish()]
}
