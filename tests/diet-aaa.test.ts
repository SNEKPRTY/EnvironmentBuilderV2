import assert from 'node:assert/strict'
import test from 'node:test'
import type { View3d } from '@automataframework/splat/browser'
import { World, type WorldBlock } from '@portable-scene/player'
import type { AnatomyPack } from '../src/anatomy/mesh-codec.ts'
import { queens } from '../src/block.ts'
import { compileBlock } from '../src/sectors.ts'
import { DEFAULT_SURFACE_SCALE, type CompiledSurfaces, type SurfaceQuad } from '../src/surfaces.ts'
import { weather } from '../src/weather.ts'
import {
  applyPropContactShadows,
  applyScreenSpaceAo,
  bakeSunShadowMap,
  extractPropShadowPools,
  sampleSunShadow,
} from '../src/render/shadows.ts'
import {
  buildSceneLights,
  evalSceneLights,
  sampleActorPointLight,
} from '../src/render/scene-lights.ts'
import { buildCameraBasis } from '../src/render/surfaces.ts'
import {
  duelPalette,
  finishStudioFrame,
  studioInk,
  type StudioBloomMode,
  type StudioGradeWeather,
} from '../packages/studio-render/src/index.ts'

const IDENTITY_MAT = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]

function makeQuad(
  id: string,
  verts: SurfaceQuad['verts'],
  normal: SurfaceQuad['normal'],
  pieceId?: string,
  role: SurfaceQuad['role'] = 'wall',
): SurfaceQuad {
  return {
    id,
    sector: 'sidewalk',
    region: 'sidewalk',
    layer: 0,
    role,
    ...(pieceId ? { pieceId } : {}),
    verts,
    normal,
    uv: [[0, 0], [1, 0], [1, 1], [0, 1]],
    material: 'concrete',
    tint: 0xb0aba0,
    scale: DEFAULT_SURFACE_SCALE,
    condition: 'weathered',
    atlas: 'residual',
    opacity: 1,
    emissive: 0,
  }
}

function makeSurfaces(quads: SurfaceQuad[]): CompiledSurfaces {
  return {
    version: '1.0',
    revision: 'test-shadows',
    quads,
    tris: [],
    fallbackAssemblyIds: [],
  }
}

test('bakeSunShadowMap and sampleSunShadow cast real shadows, honor skipPieceIds, and fall back cleanly', () => {
  const blocker = makeQuad(
    'canopy-blocker',
    [
      [-2, 3, 2],
      [2, 3, 2],
      [2, 3, 6],
      [-2, 3, 6],
    ],
    [0, 1, 0],
  )
  const trainQuad = makeQuad(
    'train-body',
    [
      [4, 4, 1],
      [12, 4, 1],
      [12, 4, 5],
      [4, 4, 5],
    ],
    [0, 1, 0],
    'train',
  )
  const surfaces = makeSurfaces([blocker, trainQuad])
  const world = {
    transform: (id: string) => (id === 'train' ? IDENTITY_MAT : null),
  }

  // Sun angled from +Y, -Z so y=3, z=4 blocker projects shadow onto y=0, z = 4 + 3 * (0.6 / 0.8) = 6.25
  const lightDir = [0, 0.8, -0.6]
  const mapWithTrain = bakeSunShadowMap(surfaces, null, world, lightDir, { size: 512 })
  assert.equal(mapWithTrain.valid, true)

  const underBlocker = sampleSunShadow(mapWithTrain, 0, 0, 6.25, 0, 1, 0)
  const inOpenSun = sampleSunShadow(mapWithTrain, -8, 0, 6.25, 0, 1, 0)
  const underTrain = sampleSunShadow(mapWithTrain, 8, 0, 6.0, 0, 1, 0)
  assert.ok(underBlocker < 0.5, `Expected shadow under blocker < 0.5, got ${underBlocker}`)
  assert.equal(inOpenSun, 1, 'Expected open sunlit point to return 1.0')
  assert.ok(underTrain < 0.5, `Expected shadow under train when not skipped, got ${underTrain}`)

  const mapSkipTrain = bakeSunShadowMap(surfaces, null, world, lightDir, {
    size: 512,
    skipPieceIds: new Set(['train']),
  })
  assert.equal(
    sampleSunShadow(mapSkipTrain, 8, 0, 6.0, 0, 1, 0),
    1,
    'Expected train shadow skipped when train is in skipPieceIds',
  )
  assert.ok(
    sampleSunShadow(mapSkipTrain, 0, 0, 6.25, 0, 1, 0) < 0.5,
    'Non-skipped blocker must still cast shadow',
  )

  // Invalid / zero / horizon / below-horizon lights return valid=false and sample fallback 1
  for (const badLight of [
    [0, 0, 0],
    [1, 0.02, 0],
    [0, -0.5, -0.8],
  ]) {
    const badMap = bakeSunShadowMap(surfaces, null, world, badLight, { size: 64 })
    assert.equal(badMap.valid, false)
    assert.equal(sampleSunShadow(badMap, 0, 0, 6.25, 0, 1, 0), 1)
  }

  // AnatomyPack group casting sun shadow and respecting skipPieceIds
  const anatomyBlocker: AnatomyPack = {
    version: 1,
    positions: new Float32Array([
      -12, 3, 2,
      -9, 3, 2,
      -9, 3, 6,
      -12, 3, 6,
    ]),
    normals: new Float32Array([
      0, 1, 0,
      0, 1, 0,
      0, 1, 0,
      0, 1, 0,
    ]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    partIds: new Uint16Array([0, 0, 0, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    groups: [
      {
        id: 'prop-roof',
        sector: 'sidewalk',
        layer: 0,
        role: 'outside',
        finish: 'steel',
        tint: 0x808080,
        opacity: 1,
        emissive: 0,
        pieceId: 'train',
        vertOffset: 0,
        vertCount: 4,
        triOffset: 0,
        triCount: 2,
      },
    ],
    replacedAssemblyIds: [],
    parts: [],
  }
  const emptySurfaces = makeSurfaces([])
  const anatMap = bakeSunShadowMap(emptySurfaces, anatomyBlocker, world, lightDir, { size: 512 })
  assert.ok(sampleSunShadow(anatMap, -10.5, 0, 6.25, 0, 1, 0) < 0.5)
  const anatSkipMap = bakeSunShadowMap(emptySurfaces, anatomyBlocker, world, lightDir, {
    size: 512,
    skipPieceIds: new Set(['train']),
  })
  assert.equal(sampleSunShadow(anatSkipMap, -10.5, 0, 6.25, 0, 1, 0), 1)
})

test('extractPropShadowPools and applyPropContactShadows darken floor under couch without touching owner >= 2000', () => {
  const pack: AnatomyPack = {
    version: 1,
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    uvs: new Float32Array(0),
    partIds: new Uint16Array(0),
    indices: new Uint32Array(0),
    groups: [],
    replacedAssemblyIds: [],
    parts: [
      {
        name: 'couch:frame',
        assembly: 'couch',
        sector: 'apartment',
        pieceId: 'couch',
        bounds: [-8, 3.2, 8.4, -5, 4.1, 9.5],
        contact: 'ground',
        expectedY: 3.2,
      },
      {
        name: 'vestibule-pilaster-w',
        assembly: 'stair-tower',
        sector: 'vestibule',
        bounds: [0, 0, 3.88, 0.16, 2.66, 4.0],
        contact: 'ground',
        expectedY: 0,
      },
    ],
  }

  const pools = extractPropShadowPools(pack)
  assert.equal(pools.length, 1, 'Expected only freestanding couch prop pool (pilaster skipped)')
  assert.equal(pools[0]!.assembly, 'couch')
  assert.ok(Math.abs(pools[0]!.cx - -6.5) < 1e-6)
  assert.ok(Math.abs(pools[0]!.cz - 8.95) < 1e-6)
  assert.ok(Math.abs(pools[0]!.groundY - 3.2) < 1e-6)

  const w = 96
  const h = 96
  const view: View3d = {
    eye: [-6.5, 6.4, 5.75],
    target: [-6.5, 3.2, 8.95],
    fov: 0.9,
    width: w,
    height: h,
    background: 0x000000,
  }
  const b = buildCameraBasis(view)
  const size = w * h
  const data = new Uint8ClampedArray(size * 4)
  const depth = new Float32Array(size).fill(Infinity)
  const owner = new Int32Array(size).fill(-1)
  const hw = w * 0.5
  const hh = h * 0.5

  for (let row = 0; row < h; row++) {
    const ndcY = hh - (row + 0.5)
    for (let col = 0; col < w; col++) {
      const q = row * w + col
      const p = q * 4
      data[p] = 200
      data[p + 1] = 180
      data[p + 2] = 160
      data[p + 3] = 255
      const dirY = b.fy + (ndcY / b.f) * b.uy
      if (dirY < -1e-4) {
        depth[q] = (3.2 - b.eye[1]!) / dirY
      }
      // Mark right half of image as anatomy solid (owner >= 2000)
      if (col >= (w >> 1)) {
        owner[q] = 2001
      }
    }
  }

  applyPropContactShadows(view, pools, { data, depth, owner })

  const floorCenterLeft = (h >> 1) * w + (w >> 1) - 2
  const solidCenterRight = (h >> 1) * w + (w >> 1) + 2
  const farCorner = 0

  assert.ok(
    data[floorCenterLeft * 4]! < 185,
    `Expected floor (owner=-1) under couch to darken, got R=${data[floorCenterLeft * 4]}`,
  )
  assert.deepEqual(
    [data[solidCenterRight * 4], data[solidCenterRight * 4 + 1], data[solidCenterRight * 4 + 2]],
    [200, 180, 160],
    'Anatomy solid pixels (owner >= 2000) must not be darkened by prop contact shadow',
  )
  assert.deepEqual(
    [data[farCorner * 4], data[farCorner * 4 + 1], data[farCorner * 4 + 2]],
    [200, 180, 160],
    'Floor outside prop pool must remain untouched',
  )
})

test('applyScreenSpaceAo darkens concave corners while keeping Cast 1000..1999 and sky untouched', () => {
  const w = 64
  const h = 64
  const size = w * h
  const data = new Uint8ClampedArray(size * 4)
  const depth = new Float32Array(size).fill(Infinity)
  const owner = new Int32Array(size).fill(-1)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const p = i * 4
      if (y < 10) {
        // Sky background: depth remains Infinity
        data[p] = 143
        data[p + 1] = 211
        data[p + 2] = 255
        data[p + 3] = 255
      } else {
        // Interior concave trough along y=32: deepest at y=32 (z=5.0), smoothly approaching on both sides
        depth[i] = 5.0 - 0.03 * Math.abs(y - 32)
        data[p] = 180
        data[p + 1] = 170
        data[p + 2] = 160
        data[p + 3] = 255
      }
      if (x >= 26 && x <= 38 && y >= 48 && y <= 58) {
        owner[i] = 1000
        depth[i] = 4.6
        data[p] = 95
        data[p + 1] = 135
        data[p + 2] = 195
      }
    }
  }

  const before = data.slice()
  applyScreenSpaceAo(data, depth, owner, w, h, 0.85)

  // Concave corner along y=32 must darken
  const cornerIdx = 32 * w + 32
  assert.ok(
    data[cornerIdx * 4]! < before[cornerIdx * 4]!,
    `Expected concave corner to darken from ${before[cornerIdx * 4]} to < ${before[cornerIdx * 4]}, got ${data[cornerIdx * 4]}`,
  )

  // Flat sloped interior far from corner (y=20) should remain unoccluded
  const flatIdx = 20 * w + 32
  assert.equal(data[flatIdx * 4], before[flatIdx * 4])

  // Sky pixels (y < 10) must be bit-for-bit untouched
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      assert.equal(data[p], before[p])
      assert.equal(data[p + 1], before[p + 1])
      assert.equal(data[p + 2], before[p + 2])
    }
  }

  // Cast pixels (1000..1999) must be bit-for-bit untouched
  for (let y = 48; y <= 58; y++) {
    for (let x = 26; x <= 38; x++) {
      const p = (y * w + x) * 4
      assert.equal(data[p], before[p])
      assert.equal(data[p + 1], before[p + 1])
      assert.equal(data[p + 2], before[p + 2])
    }
  }
})

test('buildSceneLights, evalSceneLights, and sampleActorPointLight scale with weather and spillEnabled', () => {
  const block = compileBlock(queens())
  const world = new World(block)
  const skyDay = weather(block, world, 'Day')
  const skyNight = weather(block, world, 'Night')
  const skyRain = weather(block, world, 'Rain')
  const skyDusk = weather(block, world, 'Dusk')
  const skyFog = weather(block, world, 'Fog')

  const lightsDay = buildSceneLights(block, skyDay, 'Day', true)
  const lightsNight = buildSceneLights(block, skyNight, 'Night', true)
  const lightsNightNoSpill = buildSceneLights(block, skyNight, 'Night', false)
  const lightsRain = buildSceneLights(block, skyRain, 'Rain', true)
  const lightsDusk = buildSceneLights(block, skyDusk, 'Dusk', true)
  const lightsFog = buildSceneLights(block, skyFog, 'Fog', true)

  assert.ok(lightsNight.length > lightsNightNoSpill.length, 'spillEnabled=true must add spill lights')
  assert.ok(lightsRain.length === lightsNight.length && lightsDusk.length === lightsNight.length && lightsFog.length === lightsNight.length)

  // Verify weather intensity ordering for outside streetlamp (Day < Fog < Rain < Dusk < Night)
  const streetByMode = [lightsDay, lightsFog, lightsRain, lightsDusk, lightsNight].map(rig => {
    const out: [number, number, number] = [0, 0, 0]
    evalSceneLights(rig, 12.75, 0, -1.9, 0, 1, 0, false, out)
    return out[0]
  })
  for (let i = 0; i < streetByMode.length - 1; i++) {
    assert.ok(
      streetByMode[i]! < streetByMode[i + 1]!,
      `Expected outside lighting monotonic Day<Fog<Rain<Dusk<Night, got [${streetByMode.join(', ')}]`,
    )
  }

  // Verify coneDown shapes downward pool stronger below bulb than above bulb
  const coneOutBelow: [number, number, number] = [0, 0, 0]
  const coneOutAbove: [number, number, number] = [0, 0, 0]
  const coneRig = [{ x: 0, y: 3, z: 0, r: 255, g: 200, b: 120, radius: 4, intensity: 1, role: 'outside' as const, coneDown: 0.45 }]
  evalSceneLights(coneRig, 0, 1.5, 0, 0, 1, 0, false, coneOutBelow)
  evalSceneLights(coneRig, 0, 4.5, 0, 0, -1, 0, false, coneOutAbove)
  assert.ok(coneOutBelow[0] > coneOutAbove[0] * 4, `Expected coneDown to focus downward (${coneOutBelow[0]} vs ${coneOutAbove[0]})`)

  // No scene-local emitters exist without sectors, even under the same night sky.
  const minimalBlock: WorldBlock = {
    version: '1.0',
    id: 'minimal',
    revision: '0',
    regions: [],
    sectors: [],
    portals: [],
    walls: [],
    pieces: [],
  }
  const minimalLights = buildSceneLights(minimalBlock, skyNight, 'Night', true)
  assert.deepEqual(minimalLights, [])

  // Evaluate surface lighting near 38-04 vestibule and under lamp-central
  const outDay: [number, number, number] = [0, 0, 0]
  const outNight: [number, number, number] = [0, 0, 0]
  const outNoSpill: [number, number, number] = [0, 0, 0]

  evalSceneLights(lightsDay, 1.0, 0, 3.8, 0, 1, 0, false, outDay)
  evalSceneLights(lightsNight, 1.0, 0, 3.8, 0, 1, 0, false, outNight)
  assert.ok(outNight[0] > outDay[0] * 3, `Expected Night vestibule light (${outNight[0]}) >> Day (${outDay[0]})`)
  assert.ok(outNight[0] > outNight[2], 'Vestibule tungsten light must be warm (R > B)')

  evalSceneLights(lightsDay, 12.75, 0, -1.9, 0, 1, 0, false, outDay)
  evalSceneLights(lightsNight, 12.75, 0, -1.9, 0, 1, 0, false, outNight)
  evalSceneLights(lightsNightNoSpill, 12.75, 0, -1.9, 0, 1, 0, false, outNoSpill)
  assert.ok(outNight[0] > outDay[0] * 4, `Expected Night streetlamp pool (${outNight[0]}) >> Day (${outDay[0]})`)
  assert.ok(outNoSpill[0] > 20, 'Core lamp-central sodium pool remains active when spillEnabled=false')

  // Sidewalk doorway spill in front of grocery door drops when spillEnabled=false
  evalSceneLights(lightsNight, -3.0, 0, 3.1, 0, 1, 0, false, outNight)
  evalSceneLights(lightsNightNoSpill, -3.0, 0, 3.1, 0, 1, 0, false, outNoSpill)
  assert.ok(outNight[0] > outNoSpill[0], `Expected doorway spill to increase sidewalk light (${outNight[0]} vs ${outNoSpill[0]})`)

  // Inside/outside isolation: outside-only streetlamp must not leak when isInside=true
  evalSceneLights(lightsNight, 12.75, 0, -1.9, 0, 1, 0, true, outNight)
  assert.deepEqual(outNight, [0, 0, 0], 'Outside-only streetlamp must be skipped when isInside=true')

  // Actor chest-height light sampling near 38-04 vestibule & lamp-central
  const actorVestDay = sampleActorPointLight(lightsDay, [1.0, 0, 3.2])
  const actorVestNight = sampleActorPointLight(lightsNight, [1.0, 0, 3.2])
  assert.ok(actorVestNight.strength > actorVestDay.strength * 2)
  assert.ok(actorVestNight.r > actorVestNight.b)

  const actorLampDay = sampleActorPointLight(lightsDay, [12.75, 0, -1.9])
  const actorLampNight = sampleActorPointLight(lightsNight, [12.75, 0, -1.9])
  assert.ok(actorLampNight.strength > actorLampDay.strength * 4)
  assert.ok(actorLampNight.r > actorLampNight.b)

  const actorDoorSpill = sampleActorPointLight(lightsNight, [-3.0, 0, 3.3])
  const actorDoorNoSpill = sampleActorPointLight(lightsNightNoSpill, [-3.0, 0, 3.3])
  assert.ok(actorDoorSpill.strength > actorDoorNoSpill.strength)

  const actorFar = sampleActorPointLight(lightsNight, [200, 0, 200])
  assert.equal(actorFar.strength, 0)
})

test('finishStudioFrame uses midpoint-gated DUEL dither, outputs 100% duelPalette, and leaves mid-ink exact pixels undithered', () => {
  const allowed = new Set(duelPalette)
  const w = 24
  const h = 12
  const size = w * h
  const data = new Uint8ClampedArray(size * 4)
  const depth = new Float32Array(size).fill(4.0)
  const owner = new Int32Array(size).fill(-1)

  // Left 8x12 block: exact mid-ink DUEL color 0x828b98 (err = 0 <= 120)
  // Middle 8x12 block: close-to-ink concrete (0x83, 0x8c, 0x99 -> err = 6 <= 120)
  // Right 8x12 block: midpoint straddling 0x626871 [98,104,113] and 0x73737f [115,115,127] -> [107, 110, 120] (err > 120)
  const exactInk = 0x828b98
  const exactR = (exactInk >> 16) & 255
  const exactG = (exactInk >> 8) & 255
  const exactB = exactInk & 255

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      if (x < 8) {
        data[p] = exactR
        data[p + 1] = exactG
        data[p + 2] = exactB
      } else if (x < 16) {
        data[p] = exactR + 1
        data[p + 1] = exactG + 1
        data[p + 2] = exactB + 1
      } else {
        data[p] = 107
        data[p + 1] = 110
        data[p + 2] = 120
      }
      data[p + 3] = 255
    }
  }

  finishStudioFrame(data, owner, depth, w, h, { outline: false })

  const exactRegionInks = new Set<number>()
  const closeRegionInks = new Set<number>()
  const midpointRegionInks = new Set<number>()

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      const rgb = (data[p]! << 16) | (data[p + 1]! << 8) | data[p + 2]!
      assert.ok(allowed.has(rgb), `Pixel (${x},${y}) = 0x${rgb.toString(16)} must be inside duelPalette`)
      if (x < 8) exactRegionInks.add(rgb)
      else if (x < 16) closeRegionInks.add(rgb)
      else midpointRegionInks.add(rgb)
    }
  }

  assert.deepEqual([...exactRegionInks], [exactInk], 'Exact DUEL ink pixels must stay completely undithered')
  assert.deepEqual([...closeRegionInks], [exactInk], 'Close-to-ink concrete/plaster pixels (err <= 120) must stay undithered')
  assert.equal(studioInk((107 << 16) | (110 << 8) | 120), 0x73737f)
  assert.ok(
    midpointRegionInks.has(0x73737f) && midpointRegionInks.has(0x626871),
    `Midpoint-straddling pixels (err > 120) should smoothly Bayer-dither between 0x73737f and 0x626871, got ${[...midpointRegionInks].map(v => '0x' + v.toString(16)).join(', ')}`,
  )
})

test('finishStudioFrame Pass 4 post-finish preserves 100% DUEL in duel mode, selectively blooms warm bulbs, protects darks via shadowTaper, and skips Cast unsharp', () => {
  const allowed = new Set(duelPalette)
  const w = 48
  const h = 32
  const size = w * h

  const buildNightScene = () => {
    const data = new Uint8ClampedArray(size * 4)
    const depth = new Float32Array(size).fill(4.0)
    const owner = new Int32Array(size).fill(-1)

    // Base dark environment 0x1d1d21 [29, 29, 33]
    for (let i = 0; i < size; i++) {
      const p = i * 4
      data[p] = 29
      data[p + 1] = 29
      data[p + 2] = 33
      data[p + 3] = 255
    }

    // Warm glowing bulb patch (3x3) at x=6..8, y=6..8: [255, 198, 96]
    for (let y = 6; y <= 8; y++) {
      for (let x = 6; x <= 8; x++) {
        const p = (y * w + x) * 4
        data[p] = 255
        data[p + 1] = 198
        data[p + 2] = 96
      }
    }

    // Cool mid-tone shadow patch (3x3) at x=20..22, y=6..8: [70, 95, 130] (must NOT bloom)
    for (let y = 6; y <= 8; y++) {
      for (let x = 20; x <= 22; x++) {
        const p = (y * w + x) * 4
        data[p] = 70
        data[p + 1] = 95
        data[p + 2] = 130
      }
    }

    // Deep dark region (luma < 0.05) straddling 0x000000 / 0x002219 at x=2..13, y=18..29: [0, 14, 15]
    for (let y = 18; y <= 29; y++) {
      for (let x = 2; x <= 13; x++) {
        const p = (y * w + x) * 4
        data[p] = 0
        data[p + 1] = 14
        data[p + 2] = 15
      }
    }

    // Mid-tone straddling region at x=18..29, y=18..29: [102, 105, 115] (should Bayer dither smoothly after grade)
    for (let y = 18; y <= 29; y++) {
      for (let x = 18; x <= 29; x++) {
        const p = (y * w + x) * 4
        data[p] = 102
        data[p + 1] = 105
        data[p + 2] = 115
      }
    }

    // Sky strip along top row (y=0..1, depth=Infinity) with Day/Night sky color
    for (let y = 0; y <= 1; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        depth[i] = Infinity
        const p = i * 4
        data[p] = 0x16
        data[p + 1] = 0x19
        data[p + 2] = 0x2c
      }
    }

    return { data, depth, owner }
  }

  // 1. Night + DUEL quantized bloom + unsharp + film grade
  const duelScene = buildNightScene()
  const offScene = buildNightScene()
  const weatherMode: StudioGradeWeather = 'Night'
  const modeDuel: StudioBloomMode = 'duel'
  const modeOff: StudioBloomMode = 'off'

  finishStudioFrame(duelScene.data, duelScene.owner, duelScene.depth, w, h, {
    weather: weatherMode,
    bloomMode: modeDuel,
    sharpness: 0.24,
    grade: true,
    outline: false,
  })
  finishStudioFrame(offScene.data, offScene.owner, offScene.depth, w, h, {
    weather: weatherMode,
    bloomMode: modeOff,
    sharpness: 0.24,
    grade: true,
    outline: false,
  })

  // Every output pixel in duel mode is strictly in duelPalette
  let nonDuelCount = 0
  for (let i = 0; i < size; i++) {
    const p = i * 4
    const rgb = (duelScene.data[p]! << 16) | (duelScene.data[p + 1]! << 8) | duelScene.data[p + 2]!
    if (!allowed.has(rgb)) nonDuelCount++
  }
  assert.equal(nonDuelCount, 0, 'Every output pixel in bloomMode=duel must be inside duelPalette')

  // Warm bulb neighbor gains warm bloom (neighborR > initialR=29 and > bloomMode=off neighborR)
  const warmNeighborIdx = 7 * w + 9
  const warmNeighborR = duelScene.data[warmNeighborIdx * 4]!
  const warmOffNeighborR = offScene.data[warmNeighborIdx * 4]!
  assert.ok(
    warmNeighborR > 29 && warmNeighborR > warmOffNeighborR,
    `Expected warm bulb neighbor R (${warmNeighborR}) > initial (29) and off (${warmOffNeighborR})`,
  )

  // Cool mid-tone shadow patch neighbor does NOT bloom (duel === off bit-for-bit)
  for (const coolNeighborIdx of [7 * w + 23, 7 * w + 24]) {
    const p = coolNeighborIdx * 4
    assert.deepEqual(
      [duelScene.data[p], duelScene.data[p + 1], duelScene.data[p + 2]],
      [offScene.data[p], offScene.data[p + 1], offScene.data[p + 2]],
      'Cool mid-tone pixel must not emit bloom onto neighbor',
    )
  }

  // Deep dark region (luma < 0.05) stays uniform (0 Bayer speckle), while midpoint region dithers
  const darkInks = new Set<number>()
  for (let y = 20; y <= 27; y++) {
    for (let x = 4; x <= 11; x++) {
      const p = (y * w + x) * 4
      darkInks.add((duelScene.data[p]! << 16) | (duelScene.data[p + 1]! << 8) | duelScene.data[p + 2]!)
    }
  }
  assert.equal(
    darkInks.size,
    1,
    `Deep dark pixels (luma < 0.05) must not speckle under Bayer dither, got ${[...darkInks].map(v => '0x' + v.toString(16)).join(', ')}`,
  )

  const midInks = new Set<number>()
  for (let y = 20; y <= 27; y++) {
    for (let x = 20; x <= 27; x++) {
      const p = (y * w + x) * 4
      midInks.add((duelScene.data[p]! << 16) | (duelScene.data[p + 1]! << 8) | duelScene.data[p + 2]!)
    }
  }
  assert.ok(midInks.size >= 2, 'Mid-tone straddling region should still Bayer-dither')

  // Verify [0, 14, 15] stays un-speckled even with grade=false (pure shadowTaper proof vs legacy bare call)
  const legacyDark = buildNightScene()
  const taperedDark = buildNightScene()
  finishStudioFrame(legacyDark.data, legacyDark.owner, legacyDark.depth, w, h, { outline: false })
  finishStudioFrame(taperedDark.data, taperedDark.owner, taperedDark.depth, w, h, {
    weather: 'Night',
    bloomMode: 'off',
    sharpness: 0,
    grade: false,
    outline: false,
  })
  const legacyDarkInks = new Set<number>()
  const taperedDarkInks = new Set<number>()
  for (let y = 20; y <= 27; y++) {
    for (let x = 4; x <= 11; x++) {
      const p = (y * w + x) * 4
      legacyDarkInks.add((legacyDark.data[p]! << 16) | (legacyDark.data[p + 1]! << 8) | legacyDark.data[p + 2]!)
      taperedDarkInks.add((taperedDark.data[p]! << 16) | (taperedDark.data[p + 1]! << 8) | taperedDark.data[p + 2]!)
    }
  }
  assert.ok(legacyDarkInks.size >= 2, 'Legacy dither without shadowTaper dithers dark straddle [0, 14, 15]')
  assert.equal(taperedDarkInks.size, 1, 'Prologue shadowTaper protects dark straddle [0, 14, 15] from Bayer speckle')

  // 2. Optical bloom vs Off bloom
  const opticalScene = buildNightScene()
  finishStudioFrame(opticalScene.data, opticalScene.owner, opticalScene.depth, w, h, {
    weather: 'Night',
    bloomMode: 'optical',
    sharpness: 0.24,
    grade: true,
    outline: false,
  })
  const optNeighborR = opticalScene.data[warmNeighborIdx * 4]!
  const optNeighborRgb =
    (opticalScene.data[warmNeighborIdx * 4]! << 16) |
    (opticalScene.data[warmNeighborIdx * 4 + 1]! << 8) |
    opticalScene.data[warmNeighborIdx * 4 + 2]!
  assert.ok(
    optNeighborR > warmOffNeighborR && optNeighborR > 29,
    `Expected optical bloom halo R (${optNeighborR}) > off (${warmOffNeighborR})`,
  )
  assert.equal(
    allowed.has(optNeighborRgb),
    false,
    'Optical bloom adds smooth post-DUEL glow halos above palette base',
  )
  assert.ok(
    warmOffNeighborR <= 29,
    `With bloomMode=off, neighbor pixel must not gain bloom (got R=${warmOffNeighborR})`,
  )

  // 3. Cast pixels (owner = 1000) are NOT altered by the environment 5-tap unsharp mask
  const sw = 24
  const sh = 12
  const sharpData = new Uint8ClampedArray(sw * sh * 4)
  const sharpDepth = new Float32Array(sw * sh).fill(4.0)
  const sharpOwner = new Int32Array(sw * sh).fill(-1)

  // Checkerboard of 0x222323 [34,35,35] and 0x626871 [98,104,113] across env (x < 12) and Cast (x >= 12)
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = y * sw + x
      const p = i * 4
      if (x >= 12) sharpOwner[i] = 1000
      const hi = x === 6 && y === 6 ? true : x === 18 && y === 6 ? true : false
      if (hi) {
        sharpData[p] = 98
        sharpData[p + 1] = 104
        sharpData[p + 2] = 113
      } else {
        sharpData[p] = 34
        sharpData[p + 1] = 35
        sharpData[p + 2] = 35
      }
      sharpData[p + 3] = 255
    }
  }

  finishStudioFrame(sharpData, sharpOwner, sharpDepth, sw, sh, {
    weather: 'Night',
    bloomMode: 'off',
    sharpness: 0.8,
    grade: false,
    outline: false,
  })

  const envCenterP = (6 * sw + 6) * 4
  const castCenterP = (6 * sw + 18) * 4
  const envRgb = (sharpData[envCenterP]! << 16) | (sharpData[envCenterP + 1]! << 8) | sharpData[envCenterP + 2]!
  const castRgb = (sharpData[castCenterP]! << 16) | (sharpData[castCenterP + 1]! << 8) | sharpData[castCenterP + 2]!
  assert.notEqual(envRgb, 0x626871, 'Interior env pixel must be sharpened by 5-tap unsharp mask')
  assert.equal(castRgb, 0x626871, 'Cast pixel (owner=1000) must NOT be altered by 5-tap unsharp mask')

  // 4. Wide frame (width >= 320) uses radius-4 bloom halo and preserves Cast silhouette + skin ramps
  const ww = 320
  const wh = 16
  const wideData = new Uint8ClampedArray(ww * wh * 4)
  const wideDepth = new Float32Array(ww * wh).fill(4.0)
  const wideOwner = new Int32Array(ww * wh).fill(-1)
  for (let i = 0; i < ww * wh; i++) {
    const p = i * 4
    wideData[p] = 29
    wideData[p + 1] = 29
    wideData[p + 2] = 33
    wideData[p + 3] = 255
  }
  for (let y = 5; y <= 9; y++) {
    for (let x = 20; x <= 24; x++) {
      const p = (y * ww + x) * 4
      wideData[p] = 255
      wideData[p + 1] = 198
      wideData[p + 2] = 96
    }
  }
  finishStudioFrame(wideData, wideOwner, wideDepth, ww, wh, {
    weather: 'Night',
    bloomMode: 'optical',
    sharpness: 0.24,
    grade: true,
    outline: false,
  })
  const wideHalo3pxR = wideData[(7 * ww + 27) * 4]!
  assert.ok(wideHalo3pxR > 29, `Expected width>=320 radius-4 bloom halo 3px from bulb (R=${wideHalo3pxR}) > 29`)
})
