import assert from 'node:assert/strict'
import test from 'node:test'
import { queens } from '../src/block.ts'
import { compileBlock } from '../src/sectors.ts'
import { fracturePiece, sculptTemplate, stampTemplate, type SplatTemplate } from '../src/ink.ts'
import { bakeFractureShards, validateFracturePiece } from '../src/damage-fracture.ts'
import { Paint, type Assembly, type Vec3 } from '../src/scenery/paint.ts'
import { c } from '../src/scenery/street.ts'
import { washerSpec, buildWasherBank } from '../src/anatomy/washer.ts'
import {
  storefrontAnatomySpec,
  buildBottleRow,
  buildCanopyAssembly,
  buildCheckoutRegister,
  buildDoorHardware,
  buildPendantLamps,
  buildSupportStanchion,
} from '../src/anatomy/storefront.ts'
import { transitSpec, buildElevatedRail, buildRailColumn, buildSubwayTrain } from '../src/anatomy/transit.ts'
import { streetAnatomySpec, buildHydrant, buildRooftopTank, buildTree } from '../src/anatomy/street.ts'

function assertValidTemplate(tpl: SplatTemplate, label: string) {
  assert.ok(tpl.count > 0, `${label}: expected non-zero splat count`)
  assert.equal(tpl.positions.length, tpl.count * 3, `${label}: positions length`)
  assert.equal(tpl.normals.length, tpl.count * 3, `${label}: normals length`)
  assert.equal(tpl.radii.length, tpl.count, `${label}: radii length`)
  assert.equal(tpl.colors.length, tpl.count * 4, `${label}: colors length`)
  for (let i = 0; i < tpl.count; i++) {
    const o = i * 3
    const q = i * 4
    const x = tpl.positions[o]!
    const y = tpl.positions[o + 1]!
    const z = tpl.positions[o + 2]!
    assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), `${label}: finite position at ${i}`)
    const nx = tpl.normals[o]!
    const ny = tpl.normals[o + 1]!
    const nz = tpl.normals[o + 2]!
    assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz), `${label}: finite normal at ${i}`)
    assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-3, `${label}: unit normal at ${i}`)
    const r = tpl.radii[i]!
    assert.ok(Number.isFinite(r) && r > 0 && r < 0.5, `${label}: valid radius at ${i}: ${r}`)
    for (let ch = 0; ch < 4; ch++) {
      const v = tpl.colors[q + ch]!
      assert.ok(Number.isInteger(v) && v >= 0 && v <= 255, `${label}: RGBA channel ${ch} at ${i}`)
    }
  }
}

function assertTemplatesEqual(a: SplatTemplate, b: SplatTemplate, label: string) {
  assert.equal(a.count, b.count, `${label}: count match`)
  assert.deepEqual(a.positions, b.positions, `${label}: positions match`)
  assert.deepEqual(a.normals, b.normals, `${label}: normals match`)
  assert.deepEqual(a.radii, b.radii, `${label}: radii match`)
  assert.deepEqual(a.colors, b.colors, `${label}: colors match`)
}

function assertValidAssembly(asm: Assembly, label: string) {
  const n = asm.radii.length
  assert.ok(n > 0, `${label}: non-zero assembly splats`)
  assert.equal(asm.positions.length, n * 3, `${label}: positions length`)
  assert.equal(asm.normals.length, n * 3, `${label}: normals length`)
  assert.equal(asm.colors.length, n * 4, `${label}: colors length`)
  for (let i = 0; i < n; i++) {
    const o = i * 3
    const q = i * 4
    assert.ok(
      Number.isFinite(asm.positions[o]!) && Number.isFinite(asm.positions[o + 1]!) && Number.isFinite(asm.positions[o + 2]!),
      `${label}: finite position`,
    )
    const nLen = Math.hypot(asm.normals[o]!, asm.normals[o + 1]!, asm.normals[o + 2]!)
    assert.ok(Math.abs(nLen - 1) < 1e-4, `${label}: unit normal`)
    const r = asm.radii[i]!
    assert.ok(Number.isFinite(r) && r > 0 && r < 0.5, `${label}: valid radius ${r}`)
    assert.equal(asm.colors[q + 3], 255, `${label}: opaque alpha`)
  }
}

function axisExtents(asm: Assembly, axis: 0 | 1 | 2): [number, number] {
  let min = Infinity
  let max = -Infinity
  for (let i = axis; i < asm.positions.length; i += 3) {
    const v = asm.positions[i]!
    if (v < min) min = v
    if (v > max) max = v
  }
  return [min, max]
}

test('Ink Studio sculptTemplate produces valid deterministic splats across representative templates', () => {
  // Representative SDF recipes matching the authored scene templates
  const recipes: {
    name: string
    seed: number
    palette: number[]
    buildFn: Parameters<typeof sculptTemplate>[3]
    options?: Parameters<typeof sculptTemplate>[4]
  }[] = [
    {
      name: 'hydrant',
      seed: 607,
      palette: [c.ink, c.wine, c.garnet, c.red, c.orange, c.amber],
      buildFn: S => {
        S.lathe([0, 0, 0], 0.72, (t: number) => (t < 0.12 ? 0.165 : t < 0.8 ? 0.128 : 0.10), { r: [1, 2, 3, 4] }, { res: 0.045 })
        S.tube([[-0.18, 0.46, 0], [0.18, 0.46, 0]], 0.072, 0.072, { r: [1, 2, 2, 5] }, { res: 0.04 })
      },
      options: { res: 0.045 },
    },
    {
      name: 'washer-tub',
      seed: 107,
      palette: [c.ink, c.steel, c.silver, c.chalk, c.white],
      buildFn: S => {
        S.box([0, 0, 0], [0.47, 0.68, 0.59], { r: [2, 2, 3, 4] }, { rd: 0.045, res: 0.095 })
        S.lathe([0, -0.06, -0.60], 0.35, 0.325, { r: [0, 0, 0, 0] }, { neg: true, ax: [[1, 0, 0], [0, 0, 1], [0, 1, 0]] })
        S.torus([0, -0.04, -0.605], 0.355, 0.032, { r: [1, 2, 3, 4] }, { ax: [[1, 0, 0], [0, 0, 1], [0, 1, 0]], res: 0.048 })
      },
      options: {
        res: 0.085,
        filter: (x, y, z) => !(z < -0.49 && Math.hypot(x, y + 0.04) < 0.315),
      },
    },
    {
      name: 'washer-drum',
      seed: 211,
      palette: [c.ink, c.steel, c.blue, c.silver],
      buildFn: S => {
        S.lathe([0, 0, -0.02], 0.06, 0.295, { r: [0, 1, 2, 3] }, { ax: [[1, 0, 0], [0, 0, 1], [0, 1, 0]], res: 0.05 })
        for (let j = 0; j < 3; j++) {
          const a = (Math.PI * 2 * j) / 3
          S.tube([[Math.cos(a) * 0.11, Math.sin(a) * 0.11, -0.035], [Math.cos(a) * 0.255, Math.sin(a) * 0.255, -0.035]], 0.028, 0.022, { r: [1, 2, 3, 3] }, { res: 0.04 })
        }
      },
      options: { res: 0.05 },
    },
    {
      name: 'rail-truss',
      seed: 503,
      palette: [c.ink, c.iron, c.dark, c.moss, c.sand],
      buildFn: S => {
        S.box([0, 2.75, 0], [0.20, 2.75, 0.20], { r: [1, 2, 2, 3] }, { rd: 0.025, res: 0.15 })
        S.box([-0.14, 2.75, 0], [0.08, 2.4, 0.12], { r: [0, 0, 0, 0] }, { neg: true })
        S.tube([[0, 4.25, 0], [-1.3, 5.32, 0]], 0.095, 0.095, { r: [1, 2, 2, 3] }, { res: 0.12 })
        S.tube([[0, 4.25, 0], [1.3, 5.32, 0]], 0.095, 0.095, { r: [1, 2, 2, 3] }, { res: 0.12 })
      },
      options: { res: 0.14 },
    },
    {
      name: 'tree-crown',
      seed: 641,
      palette: [c.dark, c.pine, c.leaf, c.lime, c.butter],
      buildFn: S => {
        const g = S.grp(0.28)
        S.ball([0, 0.55, 0], [1.05, 0.78, 0.88], { r: [0, 1, 2, 3] }, { ...g, res: 0.18 })
        S.ball([-0.78, 0.35, 0.25], [0.76, 0.62, 0.72], { r: [0, 1, 2, 3] }, { ...g, res: 0.18 })
      },
      options: { res: 0.18 },
    },
    {
      name: 'rooftop-tank',
      seed: 709,
      palette: [c.ink, c.iron, c.sand, c.copper, c.steel],
      buildFn: S => {
        S.lathe([0, 1.05, 0], 2.15, 1.22, { r: [1, 2, 2, 3] }, { res: 0.16 })
        S.lathe([0, 3.2, 0], 0.8, (t: number) => 1.38 * (1 - t), { r: [0, 4, 4, 4] }, { res: 0.16 })
        for (const lx of [-0.68, 0.68]) {
          for (const lz of [-0.68, 0.68]) {
            S.tube([[lx, 0, lz], [lx, 1.15, lz]], 0.09, 0.09, { r: [0, 1, 1, 1] }, { res: 0.14 })
          }
        }
      },
      options: { res: 0.16 },
    },
  ]

  for (const recipe of recipes) {
    // Use two uncached keys to verify deterministic generation rather than cache identity
    const first = sculptTemplate(`test:ink:${recipe.name}:a`, recipe.seed, recipe.palette, recipe.buildFn, recipe.options)
    const second = sculptTemplate(`test:ink:${recipe.name}:b`, recipe.seed, recipe.palette, recipe.buildFn, recipe.options)
    assertValidTemplate(first, recipe.name)
    assertTemplatesEqual(first, second, `${recipe.name} determinism`)
  }

  // Verify radiusScale and stampTemplate scaling/rotation
  const baseHydrant = sculptTemplate('test:ink:hydrant:a', 607, recipes[0]!.palette, recipes[0]!.buildFn, { res: 0.045 })
  const scaledHydrant = sculptTemplate('test:ink:hydrant:half', 607, recipes[0]!.palette, recipes[0]!.buildFn, {
    res: 0.045,
    radiusScale: 0.5,
  })
  assert.equal(scaledHydrant.count, baseHydrant.count)
  for (let i = 0; i < baseHydrant.count; i++) {
    const expected = Math.max(0.008, Math.min(0.45, baseHydrant.radii[i]! * 0.5))
    assert.ok(Math.abs(scaledHydrant.radii[i]! - expected) < 1e-6)
  }

  const paintA = new Paint('stamp-a', 'sidewalk', 73)
  const paintB = new Paint('stamp-b', 'sidewalk', 73)
  stampTemplate(paintA, baseHydrant, [1, 0, -2], { yaw: Math.PI * 0.25, scale: [1.2, 0.9, 1.2], radiusMul: 0.85 })
  stampTemplate(paintB, baseHydrant, [1, 0, -2], { yaw: Math.PI * 0.25, scale: [1.2, 0.9, 1.2], radiusMul: 0.85 })
  const asmA = paintA.finish()
  const asmB = paintB.finish()
  assertValidAssembly(asmA, 'stamped-hydrant')
  assert.deepEqual(asmA.positions, asmB.positions)
  assert.deepEqual(asmA.normals, asmB.normals)
  assert.deepEqual(asmA.radii, asmB.radii)
  assert.deepEqual(asmA.colors, asmB.colors)
})

test('Voronoi fracturePiece and bakeFractureShards are deterministic, bounded, and distinguish inner vs outer faces', () => {
  const block = compileBlock(queens())
  const shards = bakeFractureShards(block)
  assert.ok(shards.length >= 2, 'expected panel and partition shards')

  for (const shard of shards) {
    const piece = block.pieces.find(p => p.id === shard.partId)
    assert.ok(piece, `missing piece ${shard.partId}`)
    assert.ok(shard.cells.length >= 4, `${shard.partId}: expected >= 4 cells, got ${shard.cells.length}`)
    validateFracturePiece(piece, shard.cells)

    const [bx0, by0, bz0, bx1, by1, bz1] = piece.bounds
    for (const cell of shard.cells) {
      assertValidTemplate(cell.template, `${shard.partId}:cell:${cell.id}`)
      for (let i = 0; i < cell.template.count; i++) {
        const o = i * 3
        const wx = cell.center[0] + cell.template.positions[o]!
        const wy = cell.center[1] + cell.template.positions[o + 1]!
        const wz = cell.center[2] + cell.template.positions[o + 2]!
        const eps = 0.025 + cell.template.radii[i]!
        assert.ok(wx >= bx0 - eps && wx <= bx1 + eps, `${shard.partId}: x in bounds`)
        assert.ok(wy >= by0 - eps && wy <= by1 + eps, `${shard.partId}: y in bounds`)
        assert.ok(wz >= bz0 - eps && wz <= bz1 + eps, `${shard.partId}: z in bounds`)
      }
    }
  }

  // Deterministic fracture across independent cache keys
  const panel = block.pieces.find(p => p.id === 'panel')!
  const fracOpts = {
    n: 8,
    at: [-6.75, 1.55, 4.0] as Vec3,
    seed: 78,
    gap: 0.015,
    res: 0.08,
    outerPalette: [c.sky, c.blue, c.chalk],
    innerPalette: [c.white, c.sea],
  }
  const fracA = fracturePiece('test:frac:panel:a', panel.bounds, fracOpts)
  const fracB = fracturePiece('test:frac:panel:b', panel.bounds, fracOpts)
  assert.equal(fracA.length, fracB.length)
  assert.ok(fracA.length >= 4)
  for (let i = 0; i < fracA.length; i++) {
    assert.deepEqual(fracA[i]!.center, fracB[i]!.center)
    assert.deepEqual(fracA[i]!.bounds, fracB[i]!.bounds)
    assertTemplatesEqual(fracA[i]!.template, fracB[i]!.template, `panel cell ${i}`)
  }

  // Distinct outer vs newly-exposed inner face colors on a thick masonry piece
  const masonryBounds = [0, 0, 0, 2, 2, 0.8] as [number, number, number, number, number, number]
  const masonryCells = fracturePiece('test:frac:masonry:contrast', masonryBounds, {
    n: 6,
    at: [1, 1, 0.4],
    seed: 31,
    gap: 0.02,
    res: 0.1,
    outerPalette: [0x2040d0],
    innerPalette: [0xf0b020],
  })
  assert.ok(masonryCells.length >= 4)
  const [mx0, my0, mz0, mx1, my1, mz1] = masonryBounds
  let outerSum = [0, 0, 0]
  let outerCount = 0
  let innerSum = [0, 0, 0]
  let innerCount = 0
  for (const cell of masonryCells) {
    assertValidTemplate(cell.template, `masonry cell ${cell.id}`)
    for (let i = 0; i < cell.template.count; i++) {
      const o = i * 3
      const q = i * 4
      const wx = cell.center[0] + cell.template.positions[o]!
      const wy = cell.center[1] + cell.template.positions[o + 1]!
      const wz = cell.center[2] + cell.template.positions[o + 2]!
      const eps = 0.025 + cell.template.radii[i]!
      assert.ok(wx >= mx0 - eps && wx <= mx1 + eps)
      assert.ok(wy >= my0 - eps && wy <= my1 + eps)
      assert.ok(wz >= mz0 - eps && wz <= mz1 + eps)

      const r = cell.template.colors[q]!
      const g = cell.template.colors[q + 1]!
      const b = cell.template.colors[q + 2]!
      const nearBoundary =
        Math.abs(wx - mx0) < 0.06 ||
        Math.abs(wx - mx1) < 0.06 ||
        Math.abs(wy - my0) < 0.06 ||
        Math.abs(wy - my1) < 0.06 ||
        Math.abs(wz - mz0) < 0.06 ||
        Math.abs(wz - mz1) < 0.06
      if (nearBoundary && b > r + 40) {
        outerSum[0]! += r
        outerSum[1]! += g
        outerSum[2]! += b
        outerCount++
      } else if (!nearBoundary) {
        innerSum[0]! += r
        innerSum[1]! += g
        innerSum[2]! += b
        innerCount++
      }
    }
  }
  assert.ok(outerCount > 0 && innerCount > 0, 'expected both exterior and inner fracture face splats')
  const outerMean = outerSum.map(v => v / outerCount)
  const innerMean = innerSum.map(v => v / innerCount)
  const colorDelta = Math.hypot(
    outerMean[0]! - innerMean[0]!,
    outerMean[1]! - innerMean[1]!,
    outerMean[2]! - innerMean[2]!,
  )
  assert.ok(colorDelta > 100, `expected sharp inner/outer face color difference, got ${colorDelta}`)
})

test('Washer anatomy verifies 21 mm radial clearance, valid rotor/cabinet assemblies, and block pivot match', () => {
  const block = compileBlock(queens())
  const washerPiece = block.pieces.find(p => p.id === 'washer')
  assert.ok(washerPiece, 'washer piece present in block')
  assert.deepEqual(washerPiece.pivot, washerSpec.pivot)

  const clearance = washerSpec.sealInnerRadius - washerSpec.drumRadius
  assert.ok(clearance >= 0.015 && clearance <= 0.030, `expected clearance in [0.015, 0.030], got ${clearance}`)
  assert.ok(Math.abs(clearance - 0.021) < 1e-6)
  assert.ok(Math.abs(washerSpec.radialClearance - clearance) < 1e-9)
  assert.ok(washerSpec.bezelOuterRadius > washerSpec.sealInnerRadius)
  assert.equal(washerSpec.hingeAxisXOffset, -washerSpec.latchAxisXOffset)

  const staticPaint = new Paint('washroom', 'laundry', block.seed)
  const rotorPaint = new Paint('washer', 'laundry', block.seed)
  buildWasherBank(staticPaint, rotorPaint)
  const staticAsm = staticPaint.finish()
  const rotorAsm = rotorPaint.finish()
  assertValidAssembly(staticAsm, 'washer-cabinet')
  assertValidAssembly(rotorAsm, 'washer-rotor')

  // Every active rotor splat must fit cleanly inside drumRadius around washerSpec.pivot
  const [px, py] = washerSpec.pivot
  let maxRotorRadial = 0
  for (let i = 0; i < rotorAsm.radii.length; i++) {
    const rXY = Math.hypot(rotorAsm.positions[3 * i]! - px, rotorAsm.positions[3 * i + 1]! - py)
    if (rXY > maxRotorRadial) maxRotorRadial = rXY
  }
  assert.ok(
    maxRotorRadial < washerSpec.drumRadius,
    `rotor max XY radius ${maxRotorRadial} should stay within drumRadius ${washerSpec.drumRadius}`,
  )
  assert.ok(washerSpec.sealInnerRadius - maxRotorRadial > 0.02, 'physical clearance preserved against sealInnerRadius')

  const [sxMin, sxMax] = axisExtents(staticAsm, 0)
  assert.ok(sxMin < 3 && sxMax > 11, 'washer bank spans all 9 cabinets (x = 3..11)')
})

test('Storefront stanchion, canopy, and door hardware match y=0 and portal opening bounds', () => {
  const block = compileBlock(queens())
  const support = block.pieces.find(p => p.id === 'support')!
  const canopy = block.pieces.find(p => p.id === 'canopy')!

  const stanchionPaint = new Paint('support', 'sidewalk', block.seed)
  buildSupportStanchion(stanchionPaint, support)
  const stanchionAsm = stanchionPaint.finish()
  assertValidAssembly(stanchionAsm, 'support-stanchion')
  const [stMinY, stMaxY] = axisExtents(stanchionAsm, 1)
  assert.ok(Math.abs(stMinY - storefrontAnatomySpec.stanchionBaseY) < 1e-4, `stanchion minY ${stMinY} should touch 0`)
  assert.ok(Math.abs(stMaxY - canopy.bounds[1]) < 1e-4, 'stanchion top meets canopy bottom')

  const canopyPaint = new Paint('canopy', 'grocery', block.seed)
  buildCanopyAssembly(canopyPaint, canopy)
  const canopyAsm = canopyPaint.finish()
  assertValidAssembly(canopyAsm, 'canopy-assembly')
  assert.equal(storefrontAnatomySpec.canopyBracketStepCount, 3)
  const [canMinX, canMaxX] = axisExtents(canopyAsm, 0)
  const [canMinY, canMaxY] = axisExtents(canopyAsm, 1)
  const [canMinZ, canMaxZ] = axisExtents(canopyAsm, 2)
  assert.ok(Math.abs(canMinX - canopy.bounds[0]) < 0.15 && Math.abs(canMaxX - canopy.bounds[3]) < 0.15)
  assert.ok(Math.abs(canMinY - canopy.bounds[1]) < 1e-3 && Math.abs(canMaxY - canopy.bounds[4]) < 1e-3)
  assert.ok(Math.abs(canMinZ - canopy.bounds[2]) < 0.15 && Math.abs(canMaxZ - canopy.bounds[5]) < 0.15)

  for (const doorId of ['door-grocery', 'door-laundry']) {
    const piece = block.pieces.find(p => p.id === doorId)!
    const portal = block.portals.find(p => p.piece === doorId)!
    assert.ok(portal, `portal for ${doorId}`)
    const doorPaint = new Paint(doorId, piece.region, block.seed)
    buildDoorHardware(doorPaint, piece)
    const doorAsm = doorPaint.finish()
    assertValidAssembly(doorAsm, doorId)
    const [dxMin, dxMax] = axisExtents(doorAsm, 0)
    const [dyMin, dyMax] = axisExtents(doorAsm, 1)
    const [dzMin] = axisExtents(doorAsm, 2)
    const pMinX = Math.min(portal.a[0], portal.b[0])
    const pMaxX = Math.max(portal.a[0], portal.b[0])
    assert.ok(Math.abs(dxMin - pMinX) < 1e-4, `${doorId}: minX aligns with portal`)
    assert.ok(Math.abs(dxMax - pMaxX) < 1e-4, `${doorId}: maxX aligns with portal`)
    assert.ok(Math.abs(dyMin - portal.bottom) < 1e-4, `${doorId}: minY aligns with portal bottom`)
    assert.ok(Math.abs(dyMax - portal.top) < 1e-4, `${doorId}: maxY aligns with portal top`)
    // D-pull handle stands proud of the front glazing plane for hand clearance
    assert.ok(portal.a[1] - dzMin >= storefrontAnatomySpec.doorPullMinClearanceM, `${doorId}: pull clearance`)
  }

  // Interior sculpted storefront props also build valid assemblies
  const propPaint = new Paint('store-props', 'grocery', block.seed)
  buildPendantLamps(propPaint, -8, 2.81, c.teal)
  buildBottleRow(propPaint, -9.5, 0.42, 10.78, 5, 0.19, 1)
  buildCheckoutRegister(propPaint, -1.35, 1.17, 6.82)
  assertValidAssembly(propPaint.finish(), 'storefront-interior-props')
})

test('Elevated rail transit wheel rests on rail top and viaduct trusses & columns span without floating gaps', () => {
  const block = compileBlock(queens())
  const railSector = block.sectors.find(s => s.id === 'rail')!
  assert.ok(Math.abs(transitSpec.wheelCenterOffset - transitSpec.wheelRadius - transitSpec.railHeadTopOffset) < 1e-6)

  const railPaint = new Paint('rail', 'rail', block.seed)
  const trainPaint = new Paint('train', 'rail', block.seed)
  buildElevatedRail(railPaint, railSector)
  buildSubwayTrain(trainPaint, railSector)
  const railAsm = railPaint.finish()
  const trainAsm = trainPaint.finish()
  assertValidAssembly(railAsm, 'elevated-rail')
  assertValidAssembly(trainAsm, 'subway-train')

  const railTop = railSector.floor + transitSpec.railHeadTopOffset
  const [trainMinY] = axisExtents(trainAsm, 1)
  assert.ok(Math.abs(trainMinY - railTop) < 0.02, `train wheel bottom ${trainMinY} must rest on railTop ${railTop}`)

  // Every column touches street y=0 and connects directly into viaduct girder skirts
  const columns = block.pieces.filter(p => p.id.startsWith('column-'))
  assert.ok(columns.length >= 10)
  for (const col of columns) {
    const colPaint = new Paint(col.id, col.region, block.seed)
    buildRailColumn(colPaint, col)
    const colAsm = colPaint.finish()
    assertValidAssembly(colAsm, col.id)
    const [colMinY, colMaxY] = axisExtents(colAsm, 1)
    assert.ok(Math.abs(colMinY) < 1e-4, `${col.id} base at y=0`)
    assert.ok(Math.abs(colMaxY - railSector.floor) < 1e-4, `${col.id} top meets rail deck floor`)
  }

  // Viaduct Warren truss posts & diagonals along north girder span [floor - 0.65, floor + 0.10] without floating gaps
  const zs = railSector.loop.map(pt => pt[1])
  const zNorth = Math.min(...zs) + 0.1
  const girderYs: number[] = []
  for (let i = 0; i < railAsm.radii.length; i++) {
    const x = railAsm.positions[3 * i]!
    const y = railAsm.positions[3 * i + 1]!
    const z = railAsm.positions[3 * i + 2]!
    if (Math.abs(z - zNorth) < 0.05 && x >= -17 && x <= -15.5 && y >= railSector.floor - 0.7 && y <= railSector.floor + 0.15) {
      girderYs.push(y)
    }
  }
  girderYs.sort((a, b) => a - b)
  assert.ok(girderYs.length > 10, 'expected girder truss samples')
  assert.ok(girderYs[0]! <= railSector.floor - 0.62 && girderYs[girderYs.length - 1]! >= railSector.floor + 0.08)
  for (let i = 1; i < girderYs.length; i++) {
    assert.ok(girderYs[i]! - girderYs[i - 1]! <= 0.15, 'no vertical floating gap in viaduct girder truss')
  }
})

test('Street anatomy: hydrant sits on sidewalk y=0, tree limbs clear walk height, rooftop tank is grounded', () => {
  const block = compileBlock(queens())
  const hydrantPiece = block.pieces.find(p => p.id === 'hydrant')!
  const hydPaint = new Paint('hydrant', 'sidewalk', block.seed)
  buildHydrant(hydPaint, hydrantPiece)
  const hydAsm = hydPaint.finish()
  assertValidAssembly(hydAsm, 'hydrant')
  const [hMinY, hMaxY] = axisExtents(hydAsm, 1)
  assert.ok(Math.abs(hMinY - streetAnatomySpec.hydrantBaseY) < 1e-4, `hydrant minY ${hMinY} should touch 0`)
  assert.ok(hMaxY >= 0.72 && hMaxY <= 0.82)

  const treePiece = block.pieces.find(p => p.id === 'tree-west')!
  const treePaint = new Paint('tree-west', 'sidewalk', block.seed)
  buildTree(treePaint, treePiece)
  const treeAsm = treePaint.finish()
  assertValidAssembly(treeAsm, 'tree-west')
  const [tMinY, tMaxY] = axisExtents(treeAsm, 1)
  assert.ok(Math.abs(tMinY) < 1e-4, 'tree grate sits on sidewalk y=0')
  assert.ok(tMaxY > streetAnatomySpec.treeBranchMinY + 1.0, 'tree crown rises above walk clearance')

  const tankPaint = new Paint('water-tank', 'apartment', block.seed)
  buildRooftopTank(tankPaint, -7, 9.2, 8)
  const tankAsm = tankPaint.finish()
  assertValidAssembly(tankAsm, 'rooftop-tank')
  const [tkMinY, tkMaxY] = axisExtents(tankAsm, 1)
  assert.ok(Math.abs(tkMinY - 9.2) < 1e-4, 'rooftop tank legs rest on roof elevation')
  assert.ok(tkMaxY >= 13.1, 'rooftop tank roof peak reaches expected height')
})
