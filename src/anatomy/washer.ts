import { sculptTemplate, stampTemplate, soft } from '../ink.ts'
import type { Paint, Vec3 } from '../scenery/paint.ts'
import { c } from '../scenery/street.ts'

// Audited working-part dimensions (wheresryan22/anatomy method):
// Every moving/hinged/rotating part preserves explicit physical clearance from its housing.
export const washerSpec = {
  housingWidth: 0.96,
  housingHeight: 1.38,
  housingDepth: 1.22,
  bezelOuterRadius: 0.37,
  sealInnerRadius: 0.326,
  drumRadius: 0.305,
  radialClearance: 0.326 - 0.305, // 21 mm radial clearance >= 15 mm
  hingeAxisXOffset: -0.366,
  latchAxisXOffset: 0.366,
  pivot: [5, 0.78, 10.4] as Vec3,
}

const housingPalette = [c.ink, c.steel, c.silver, c.chalk, c.white, c.teal, c.lake, c.mint]
const drumPalette = [c.ink, c.steel, c.blue, c.silver]

function washerHousingTemplate(creamBody: boolean) {
  const key = creamBody ? 'anatomy:washer:cream' : 'anatomy:washer:white'
  const bodyIdx = creamBody ? 3 : 4
  return sculptTemplate(
    key,
    107,
    housingPalette,
    S => {
      // Main steel cabinet with beveled top edge + recessed front porthole cutout
      S.box([0, 0, 0], [0.47, 0.68, 0.59], { r: [2, 2, bodyIdx, bodyIdx] }, { rd: 0.045, res: 0.055 })
      // Recessed front drum cavity carved out via negative cylinder/ball
      S.lathe([0, -0.06, -0.60], 0.35, 0.325, { r: [0, 0, 0, 0] }, { neg: true, ax: [[1, 0, 0], [0, 0, 1], [0, 1, 0]] })
      // Top-mounted control fascia panel
      S.box([0, 0.56, -0.61], [0.45, 0.10, 0.035], { r: [6, 5, 5, 7] }, { rd: 0.015, res: 0.048 })
      // Detergent drawer pull recess + handle
      S.box([-0.24, 0.56, -0.645], [0.14, 0.05, 0.015], { r: [2, 3, 4, 4] }, { rd: 0.008, res: 0.055 })
      // Sculpted chrome door bezel torus (clear of the 0.305 m inner rotor!)
      S.torus([0, -0.04, -0.605], 0.355, 0.032, { r: [1, 2, 3, 4] }, { ax: [[1, 0, 0], [0, 0, 1], [0, 1, 0]], res: 0.048 })
    },
    {
      res: 0.055,
      radiusScale: 1.55,
      // Keep the center drum sight hole clear of cabinet front samples
      filter: (x, y, z) => !(z < -0.49 && Math.hypot(x, y + 0.04) < 0.315),
    },
  )
}

function washerRotorTemplate() {
  return sculptTemplate(
    'anatomy:washer:rotor',
    211,
    drumPalette,
    S => {
      // Perforated drum backplate + 3 angled lifters inside 0.305 m radius
      S.lathe([0, 0, -0.02], 0.06, 0.295, { r: [0, 1, 2, 3] }, { ax: [[1, 0, 0], [0, 0, 1], [0, 1, 0]], res: 0.05 })
      for (let j = 0; j < 3; j++) {
        const angle = (Math.PI * 2 * j) / 3
        const nx = Math.cos(angle)
        const ny = Math.sin(angle)
        S.tube([[nx * 0.11, ny * 0.11, -0.035], [nx * 0.255, ny * 0.255, -0.035]], 0.028, 0.022, { r: [1, 2, 3, 3] }, { res: 0.04 })
      }
    },
    { res: 0.05 },
  )
}

export function buildWasherBank(staticPaint: Paint, rotorPaint: Paint) {
  const creamTpl = washerHousingTemplate(true)
  const whiteTpl = washerHousingTemplate(false)
  const rotorTpl = washerRotorTemplate()

  for (let i = 0; i < 9; i++) {
    const x = i + 3
    const y = 0.78
    const center: Vec3 = [x, 0.81, 11.09]
    stampTemplate(staticPaint, i % 3 === 0 ? creamTpl : whiteTpl, center)
    // Rubber gasket ring, left hinge barrel, right door latch & LED indicator housing
    staticPaint.ring([x, y, 10.315], 'z', washerSpec.sealInnerRadius, 0.027, c.ink)
    staticPaint.line([x + washerSpec.hingeAxisXOffset, y - 0.075, 10.28], [x + washerSpec.hingeAxisXOffset, y + 0.075, 10.28], 0.029, c.chalk)
    staticPaint.box(x + washerSpec.latchAxisXOffset - 0.03, y - 0.05, 10.27, x + washerSpec.latchAxisXOffset + 0.03, y + 0.05, 10.32, c.silver, 0.04)
    staticPaint.line([x - 0.28, 1.35, 10.31], [x - 0.08, 1.35, 10.31], 0.045, c.mint)
    staticPaint.dot([x + 0.27, 1.35, 10.32], 0.068, c.amber)

    const target = i === 2 ? rotorPaint : staticPaint
    stampTemplate(target, rotorTpl, [x, y, 10.42])
    if (i === 2) {
      // Tumbled laundry load anchored cleanly inside drum radius (< 0.28 m)
      soft(rotorPaint, [x + 0.07, y - 0.07, 10.35], [0.13, 0.075, 0.045], c.red)
      soft(rotorPaint, [x - 0.06, y + 0.04, 10.36], [0.09, 0.06, 0.04], c.sky)
    }
  }
}
