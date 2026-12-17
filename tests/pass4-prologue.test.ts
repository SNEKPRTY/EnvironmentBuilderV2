import assert from 'node:assert/strict'
import test from 'node:test'
import type { View3d } from '@automataframework/splat/browser'
import { World } from '@portable-scene/player'
import { queens } from '../src/block.ts'
import { compileBlock } from '../src/sectors.ts'
import { weather } from '../src/weather.ts'
import {
  buildSectorOcclusion,
  sampleSectorAo,
  syncDoorOccluders,
  wallBetween,
} from '../src/render/sector-occlusion.ts'
import {
  LAMP_ARCHETYPES,
  buildSceneLights,
  evalSceneLights,
  sampleActorPointLight,
  type ScenePointLight,
} from '../src/render/scene-lights.ts'
import { renderAtmospherePass } from '../src/render/atmosphere.ts'
import { checkViewer } from '../viewer/bundle.ts'
import { build } from 'esbuild'

test('sector occlusion: solid walls, window openings, sliding door-grocery, and breakable partition', () => {
  const block = compileBlock(queens())
  const world = new World(block)
  const occ = buildSectorOcclusion(block)
  syncDoorOccluders(occ, world)

  assert.ok(occ.walls.length > 20, 'Expected compiled wall segments')
  assert.ok(occ.doors.length >= 3, 'Expected door-grocery, door-laundry, and partition occluders')
  assert.ok(occ.sectors.length > 10, 'Expected sector bounds records')

  // Solid apartment front wall outside window openings blocks exterior-to-interior rays
  assert.equal(wallBetween(occ, -9.4, 4.5, 3.2, -9.4, 4.5, 4.8), true)
  assert.equal(wallBetween(occ, -6.5, 4.5, 3.2, -6.5, 4.5, 4.8), true)

  // Apartment window opening at [-8.8..-7.2, bottom: 4.0, top: 5.74] passes mid-window, blocks sill & lintel
  assert.equal(wallBetween(occ, -8.0, 4.5, 3.2, -8.0, 4.5, 4.8), false)
  assert.equal(wallBetween(occ, -8.0, 3.5, 3.2, -8.0, 3.5, 4.8), true)
  assert.equal(wallBetween(occ, -8.0, 5.95, 3.2, -8.0, 5.95, 4.8), true)

  // Closed door-grocery blocks ray across doorway; opening + advance(40) + syncDoorOccluders unblocks it
  assert.equal(wallBetween(occ, -3.0, 1.2, 3.2, -3.0, 1.2, 4.8), true)
  world.apply({ id: 'open-test', part: 'door-grocery', seed: 0, kind: 'open' })
  world.advance(40)
  syncDoorOccluders(occ, world)
  assert.equal(wallBetween(occ, -3.0, 1.2, 3.2, -3.0, 1.2, 4.8), false)

  // Intact partition blocks passage ray; breaking/removing or shifting it unblocks the ray
  assert.equal(wallBetween(occ, 13.5, 1.2, 3.2, 13.5, 1.2, 4.8), true)
  world.apply({ id: 'break-partition', part: 'partition', seed: 1, kind: 'break' })
  syncDoorOccluders(occ, world)
  assert.equal(wallBetween(occ, 13.5, 1.2, 3.2, 13.5, 1.2, 4.8), false)

  // Shifted transform also unblocks via updated AABB
  const shiftedOcc = buildSectorOcclusion(block)
  syncDoorOccluders(shiftedOcc, {
    transform: id =>
      id === 'partition'
        ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1]
        : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  })
  assert.equal(wallBetween(shiftedOcc, 13.5, 1.2, 3.2, 13.5, 1.2, 4.8), false)
})

test('sampleSectorAo darkens interior wall corners and wall bases vs room centers on default and resized queens', () => {
  for (const edits of [undefined, { front: 5, groceryFloor: 0.22, awningDepth: 2.0 }] as const) {
    const plan = queens(edits)
    const block = compileBlock(plan)
    const occ = buildSectorOcclusion(block)
    const front = edits?.front ?? 4
    const gFloor = edits?.groceryFloor ?? 0.12

    // Interior floor corner vs interior floor center inside grocery
    const cornerAo = sampleSectorAo(occ, -9.85, gFloor, front + 0.15, 0, 1, 0)
    const wallEdgeAo = sampleSectorAo(occ, -9.85, gFloor, front + 4.0, 0, 1, 0)
    const centerAo = sampleSectorAo(occ, -5.0, gFloor, front + 4.0, 0, 1, 0)

    assert.ok(cornerAo >= 0.62 && cornerAo <= 1.0)
    assert.ok(
      cornerAo < wallEdgeAo && wallEdgeAo < centerAo,
      `Expected cornerAo (${cornerAo}) < wallEdgeAo (${wallEdgeAo}) < centerAo (${centerAo})`,
    )
    assert.equal(centerAo, 1.0, 'Expected unobstructed grocery room center AO to be 1.0')

    // Interior wall base vs mid-wall height inside grocery
    const wallBaseAo = sampleSectorAo(occ, -9.98, gFloor + 0.06, front + 4.0, 1, 0, 0)
    const midWallAo = sampleSectorAo(occ, -9.98, gFloor + 1.4, front + 4.0, 1, 0, 0)
    assert.ok(
      wallBaseAo < midWallAo,
      `Expected interior wall base AO (${wallBaseAo}) < mid-wall AO (${midWallAo})`,
    )

    // Apartment floor corner vs apartment center
    const aptCorner = sampleSectorAo(occ, -9.85, 3.2, front + 0.15, 0, 1, 0)
    const aptCenter = sampleSectorAo(occ, -5.0, 3.2, front + 4.0, 0, 1, 0)
    assert.ok(aptCorner < aptCenter, `Expected apartment corner (${aptCorner}) < center (${aptCenter})`)
    assert.equal(aptCenter, 1.0)
  }
})

test('evalSceneLights and sampleActorPointLight respect wall/door occlusion and LAMP_ARCHETYPES', () => {
  assert.equal(LAMP_ARCHETYPES.pendant, 0xffd59b)
  assert.equal(LAMP_ARCHETYPES.sodium, 0xffbc4e)
  assert.equal(LAMP_ARCHETYPES.fluorescent, 0xc6ecff)
  assert.equal(LAMP_ARCHETYPES.neonCyan, 0x74f5fd)

  const block = compileBlock(queens())
  const world = new World(block)
  const occ = buildSectorOcclusion(block)
  syncDoorOccluders(occ, world)

  // Single bright 'any' lamp inside grocery just behind the doorway
  const doorLampRig: ScenePointLight[] = [
    {
      x: -3.0,
      y: 1.97,
      z: 4.35,
      r: 255,
      g: 213,
      b: 155,
      radius: 5.4,
      intensity: 1.35,
      role: 'any',
      coneDown: 0.15,
    },
  ]

  const behindSolidWall: [number, number, number] = [0, 0, 0]
  const atClosedDoor: [number, number, number] = [0, 0, 0]
  const atOpenDoor: [number, number, number] = [0, 0, 0]

  // Behind solid brick front wall at x = -6.5 (far from doorway [-3.8..-2.2]): always [0, 0, 0]
  evalSceneLights(doorLampRig, -6.5, 0, 3.2, 0, 1, 0, false, behindSolidWall, occ)
  assert.deepEqual(behindSolidWall, [0, 0, 0])

  // Sidewalk in front of closed door-grocery: blocked -> [0, 0, 0]
  evalSceneLights(doorLampRig, -3.0, 0, 3.2, 0, 1, 0, false, atClosedDoor, occ)
  assert.deepEqual(atClosedDoor, [0, 0, 0])

  const actorClosed = sampleActorPointLight(doorLampRig, [-3.0, 0, 3.2], occ)
  assert.equal(actorClosed.strength, 0)

  // Open door-grocery -> syncDoorOccluders + buildSceneLights(world) lights sidewalk through doorway
  world.apply({ id: 'open-door', part: 'door-grocery', seed: 0, kind: 'open' })
  world.advance(40)
  syncDoorOccluders(occ, world)

  evalSceneLights(doorLampRig, -3.0, 0, 3.2, 0, 1, 0, false, atOpenDoor, occ)
  assert.ok(atOpenDoor[0] > 10 && atOpenDoor[0] > atOpenDoor[2], `Expected warm doorway light on sidewalk, got [${atOpenDoor}]`)

  // Solid brick wall still blocks the open doorway lamp at x = -6.5
  evalSceneLights(doorLampRig, -6.5, 0, 3.2, 0, 1, 0, false, behindSolidWall, occ)
  assert.deepEqual(behindSolidWall, [0, 0, 0])

  const actorOpen = sampleActorPointLight(doorLampRig, [-3.0, 0, 3.2], occ)
  assert.ok(actorOpen.strength > 0 && actorOpen.r > actorOpen.b)

  // Full rig with world adds doorway spill lights when door-grocery opens
  const skyNight = weather(block, world, 'Night')
  const closedWorld = new World(block)
  const rigClosed = buildSceneLights(block, skyNight, 'Night', true, closedWorld)
  const rigOpen = buildSceneLights(block, skyNight, 'Night', true, world)
  assert.ok(rigOpen.length > rigClosed.length, 'Opening door-grocery should add doorway spill lights')
})

test('renderAtmospherePass adds Day apartment sunbeam and Night streetlamp glow without touching sky or close blockers', () => {
  const block = compileBlock(queens())
  const world = new World(block)
  const skyDay = weather(block, world, 'Day')
  const skyNight = weather(block, world, 'Night')
  const lightsDay = buildSceneLights(block, skyDay, 'Day', true, world)
  const lightsNight = buildSceneLights(block, skyNight, 'Night', true, world)

  const w = 128
  const h = 96
  const size = w * h

  function setupFrame(bgR: number, bgG: number, bgB: number, worldDepth: number) {
    const data = new Uint8ClampedArray(size * 4)
    const depth = new Float32Array(size)
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const q = row * w + col
        const p = q * 4
        data[p] = bgR
        data[p + 1] = bgG
        data[p + 2] = bgB
        data[p + 3] = 255
        if (row < 12) {
          // Background sky: depth = Infinity
          depth[q] = Infinity
        } else if (col < 20 && row >= h - 20) {
          // Close foreground blocker: depth = 0.5
          depth[q] = 0.5
        } else {
          depth[q] = worldDepth
        }
      }
    }
    return { data, depth }
  }

  function assertUntouchedSkyAndForeground(before: Uint8ClampedArray, after: Uint8ClampedArray, depth: Float32Array) {
    for (let q = 0; q < size; q++) {
      if (!Number.isFinite(depth[q]!) || depth[q]! <= 0.5) {
        const p = q * 4
        assert.equal(after[p], before[p], `Untouched depth=${depth[q]} R mismatch at pixel ${q}`)
        assert.equal(after[p + 1], before[p + 1], `Untouched depth=${depth[q]} G mismatch at pixel ${q}`)
        assert.equal(after[p + 2], before[p + 2], `Untouched depth=${depth[q]} B mismatch at pixel ${q}`)
      }
    }
  }

  // 1. Day apartment sun window shaft test
  const aptView: View3d = {
    eye: [-5.5, 5.2, 8.8],
    target: [-5.5, 3.8, 4.6],
    fov: 0.85,
    width: w,
    height: h,
    background: 0x8fd3ff,
  }
  const aptFrame = setupFrame(100, 96, 90, 12.0)
  const aptBefore = aptFrame.data.slice()
  renderAtmospherePass(aptView, block, world, skyDay, 'Day', lightsDay, aptFrame)
  assertUntouchedSkyAndForeground(aptBefore, aptFrame.data, aptFrame.depth)

  let aptLitPixels = 0
  let aptMaxWarmDelta = 0
  for (let q = 0; q < size; q++) {
    if (aptFrame.depth[q]! === 12.0) {
      const p = q * 4
      const dR = aptFrame.data[p]! - aptBefore[p]!
      const dB = aptFrame.data[p + 2]! - aptBefore[p + 2]!
      if (dR > 0) {
        aptLitPixels++
        if (dR - dB > aptMaxWarmDelta) aptMaxWarmDelta = dR - dB
      }
    }
  }
  assert.ok(aptLitPixels > 40, `Expected Day sunbeam pixels inside apartment, got ${aptLitPixels}`)
  assert.ok(aptMaxWarmDelta > 2, `Expected warm sunbeam tint (dR > dB), got delta=${aptMaxWarmDelta}`)

  // 2. Night streetlamp glow test
  const streetView: View3d = {
    eye: [12.75, 2.2, -7.0],
    target: [12.75, 2.0, -1.9],
    fov: 0.85,
    width: w,
    height: h,
    background: 0x16192c,
  }
  const streetFrame = setupFrame(24, 28, 38, 12.0)
  const streetBefore = streetFrame.data.slice()
  renderAtmospherePass(streetView, block, world, skyNight, 'Night', lightsNight, streetFrame)
  assertUntouchedSkyAndForeground(streetBefore, streetFrame.data, streetFrame.depth)

  let streetLitPixels = 0
  let streetMaxWarmDelta = 0
  for (let q = 0; q < size; q++) {
    if (streetFrame.depth[q]! === 12.0) {
      const p = q * 4
      const dR = streetFrame.data[p]! - streetBefore[p]!
      const dB = streetFrame.data[p + 2]! - streetBefore[p + 2]!
      if (dR > 0) {
        streetLitPixels++
        if (dR - dB > streetMaxWarmDelta) streetMaxWarmDelta = dR - dB
      }
    }
  }
  assert.ok(streetLitPixels > 40, `Expected Night streetlamp glow pixels, got ${streetLitPixels}`)
  assert.ok(streetMaxWarmDelta > 3, `Expected warm sodium streetlamp glow (dR > dB), got delta=${streetMaxWarmDelta}`)

  // 3. Open doorway spill cone at Night when door-grocery opens
  const doorWorld = new World(block)
  doorWorld.apply({ id: 'open-door-atmo', part: 'door-grocery', seed: 0, kind: 'open' })
  doorWorld.advance(40)
  const lightsOpenDoor = buildSceneLights(block, skyNight, 'Night', true, doorWorld)
  const doorView: View3d = {
    eye: [-3.4, 1.5, 0.2],
    target: [-3.4, 0.6, 4.0],
    fov: 0.85,
    width: w,
    height: h,
    background: 0x16192c,
  }
  const closedDoorFrame = setupFrame(24, 28, 38, 12.0)
  const openDoorFrame = setupFrame(24, 28, 38, 12.0)
  renderAtmospherePass(doorView, block, world, skyNight, 'Night', lightsNight, closedDoorFrame, { spillEnabled: true })
  renderAtmospherePass(doorView, block, doorWorld, skyNight, 'Night', lightsOpenDoor, openDoorFrame, { spillEnabled: true })
  let doorConeExtra = 0
  for (let q = 0; q < size; q++) {
    if (openDoorFrame.depth[q]! === 12.0) {
      const p = q * 4
      if (openDoorFrame.data[p]! > closedDoorFrame.data[p]!) doorConeExtra++
    }
  }
  assert.ok(doorConeExtra > 20, `Expected open doorway spill cone pixels on sidewalk, got ${doorConeExtra}`)

  // 4. Debug mode skip check
  const skipFrame = setupFrame(50, 50, 50, 12.0)
  const skipBefore = skipFrame.data.slice()
  renderAtmospherePass(streetView, block, world, skyNight, 'Night', lightsNight, skipFrame, { debugMode: 'depth' })
  assert.deepEqual(skipFrame.data, skipBefore)
})

test('browser bundle check passes for sector-occlusion, scene-lights, and atmosphere in automata profile', async () => {
  const result = await build({
    stdin: {
      contents: [
        "export * from './src/render/sector-occlusion.ts'",
        "export * from './src/render/scene-lights.ts'",
        "export * from './src/render/atmosphere.ts'",
      ].join('\n'),
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    metafile: true,
  })
  const js = result.outputFiles[0]?.text ?? ''
  assert.ok(js.length > 0)
  checkViewer('automata', js, result.metafile)
})
