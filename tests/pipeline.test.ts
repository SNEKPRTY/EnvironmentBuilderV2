import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { World } from '@portable-scene/player'
import { collectLegacyAssemblyIds } from '../src/anatomy/engine.ts'
import { compileBlock, type Plan, type Point } from '../src/sectors.ts'
import { compileSurfaces } from '../src/surfaces.ts'
import { generate } from '../src/scenery/index.ts'
import { pack } from '../src/pack.ts'
import { interiors } from '../src/interiors.ts'
import { pointInSector, sectorAnchor, sectorHeight, usesOrchard } from '../src/scene.ts'
import { weather } from '../src/weather.ts'
import { buildSceneLights } from '../src/render/scene-lights.ts'
import { buildSectorOcclusion } from '../src/render/sector-occlusion.ts'
import { buildEnvGeometry, ENV_VERTEX_FLOATS, packWeatherUniforms } from '../src/render/gl/packers.ts'
import { createSkyBake } from '../src/render/gl/vertex-light.ts'
import { buildSunShadowMatrix } from '../src/render/gl/math.ts'
import { bakeSunShadowMap, shadowBounds } from '../src/render/shadows.ts'
import { bakeVertexLight, encodeSkyAsset, verifySkyAsset } from '../src/vertex-light-asset.ts'
import { sectorLayout } from '../viewer/scene-layout.ts'
import { trace } from '../viewer/trace.ts'

const gallery = (): Plan => JSON.parse(readFileSync(new URL('../data/gallery.json', import.meta.url), 'utf8'))

function translated(plan: Plan, dx: number, dy: number, dz: number) {
  const move = (p: Point) => { p[0] += dx; p[1] += dz }
  for (const s of plan.sectors) {
    s.loop.forEach(move)
    s.holes?.forEach(h => h.forEach(move))
    s.floor += dy
    s.ceiling += dy
  }
  for (const p of plan.portals) { move(p.a); move(p.b) }
  for (const p of plan.pieces) {
    for (const j of [0, 3]) {
      p.bounds[j] += dx
      p.bounds[j + 1] += dy
      p.bounds[j + 2] += dz
    }
  }
  return plan
}

test('an independent plan compiles only its own assets, with stable IDs and deterministic assembly order', () => {
  const plan = gallery()
  const block = compileBlock(plan)
  const surfaces = compileSurfaces(block)
  const scene = pack(block, generate(block, surfaces))
  assert.deepEqual(interiors(block), [])
  assert.deepEqual(scene.manifest.instances.map(i => i.id), ['column', 'plinth-a', 'plinth-b', 'sector-atrium', 'sector-terrace'])
  assert.deepEqual(collectLegacyAssemblyIds(block), surfaces.fallbackAssemblyIds)
  assert.deepEqual(surfaces.fallbackAssemblyIds, scene.manifest.instances.map(i => i.id))
  assert.equal(surfaces.quads.filter(q => q.role === 'wall-mid').length, 2)
  assert.equal(surfaces.tris.find(t => t.sector === 'atrium')?.exposure, 'inside')
  assert.equal(surfaces.tris.find(t => t.sector === 'terrace')?.exposure, 'outside')
  assert.equal(surfaces.quads.find(q => q.id.endsWith('-ext'))?.exposure, 'outside')
  assert.equal(surfaces.quads.find(q => q.id.endsWith('-int'))?.tint, plan.sectors[0].wallSurface?.tint)
  const replay = trace(block, 'test')
  assert.deepEqual(replay.actions, [])
  assert.deepEqual(replay.frames[0].route, [plan.start])
  plan.pieces.reverse()
  plan.sectors.reverse()
  plan.portals.reverse()
  const reversed = compileBlock(plan)
  assert.equal(reversed.revision, block.revision)
  assert.equal(compileSurfaces(reversed).revision, surfaces.revision)
  assert.deepEqual(pack(reversed, generate(reversed)).manifest, scene.manifest)
})

test('renaming a plan and moving it in XYZ leaves the light rig, exposure, shadows and framing in local space', () => {
  const a = compileBlock(gallery())
  const p = translated(gallery(), -95, -6, -46)
  // Reuse names with the opposite meaning from the demo.
  p.id = 'orchard-block'
  p.start = p.sectors[0].id = 'street'
  p.required[0] = p.sectors[1].id = 'apartment'
  for (const portal of p.portals) { portal.from = 'apartment'; portal.to = 'street' }
  p.pieces[0].id = 'train'
  const b = compileBlock(p)
  assert.equal(usesOrchard(b), false)
  assert.equal(usesOrchard({ id: 'orchard-block' }), true)
  const results = [a, b].map((block, i) => {
    const world = new World(block)
    const sky = weather(block, world, 'Day')
    assert.equal(sky.trainX, 0)
    assert.deepEqual(sky.effects, [])
    assert.equal(packWeatherUniforms(block, world).openingCount, 0)
    const lights = buildSceneLights(block, sky, 'Day', true, world)
    assert.equal(lights.length, 2)
    const surfaces = compileSurfaces(block)
    assert.ok(surfaces.quads.every(q => q.layer === 0))
    const bounds = shadowBounds(surfaces, null)
    const shadow = buildSunShadowMatrix(sky.view.light, bounds)
    const cpu = bakeSunShadowMap(surfaces, null, world, sky.view.light, { size: 64 })
    assert.ok(cpu.depth.some(Number.isFinite))
    assert.deepEqual([shadow.cx, shadow.cy, shadow.cz], [cpu.cx, cpu.cy, cpu.cz])
    for (const face of [...surfaces.tris, ...surfaces.quads]) for (const [x, y, z] of face.verts) {
      const m = shadow.lightViewProj
      for (let j = 0; j < 3; j++) assert.ok(Math.abs(m[j] * x + m[4 + j] * y + m[8 + j] * z + m[12 + j]) < 1)
    }
    const { cameras, start, project } = sectorLayout(block)
    assert.equal(start.id, i ? 'street' : 'atrium')
    assert.ok(pointInSector(start, cameras[0].eye[0], cameras[0].eye[2]))
    const bake = createSkyBake(buildSectorOcclusion(block))
    const local = (x: number, y: number, z: number) => [x + 95 * i, y + 6 * i, z + 46 * i].map(n => +n.toFixed(5))
    return {
      extents: [shadow.halfX, shadow.halfY].map(n => +n.toFixed(6)),
      lights: lights.map(l => [local(l.x, l.y, l.z), l.r, l.g, l.b, l.radius, l.intensity]),
      cameras: cameras.map(c => [local(...c.eye), local(...c.target)]),
      mapPoint: project(start.loop[0]),
      exposure: surfaces.tris.filter(t => t.sector === start.id).map(t => t.exposure),
      sky: [0, 1, 2, 3, 4, 5].map(k => bake(95 - i * 95, 2.01 - i * 6, 41 + k - i * 46, 0, 1, 0)),
    }
  })
  assert.deepEqual(results[0], results[1])
  assert.ok(results[0].sky[0] > results[0].sky.at(-1)!)
})

test('room emitters are automatic, overridable, slope-aware, optional and weather-responsive', () => {
  const p = gallery()
  const room = p.sectors[0]
  const rig = (mode: string) => {
    const block = compileBlock(p)
    const world = new World(block)
    return buildSceneLights(block, weather(block, world, mode), mode, false, world)
  }
  room.slope = [0, 0.1]
  const explicit = rig('Day')
  assert.equal(explicit.length, 2)
  assert.equal(explicit[0].y, room.floor + 0.1 * 4.7 + 3.6)
  assert.equal(explicit[1].role, 'inside')
  assert.ok(rig('Night')[0].intensity > explicit[0].intensity)
  room.lights = []
  assert.deepEqual(rig('Day'), [])
  delete room.lights
  room.ceilingSlope = [0, 0.05]
  const generated = rig('Day')
  assert.equal(generated.length, 1)
  const l = generated[0]
  assert.ok(pointInSector(room, l.x, l.z))
  assert.ok(l.y < sectorHeight(room, l.x, l.z, true))
  assert.ok(l.y > sectorHeight(room, l.x, l.z))
  room.lights = [{ offset: [1, 2, 3], radius: -1, color: 0xffeedd, intensity: 2 }]
  assert.throws(() => compileBlock(p), /atrium invalid light/)
})

test('sky planes and rain leave a hole uncovered and honor a sloped roof', () => {
  const p = gallery()
  p.sectors = [p.sectors[0]]
  p.portals = []
  p.pieces = []
  p.required = []
  const s = p.sectors[0]
  s.loop = [[0, 0], [18, 0], [18, 18], [0, 18]]
  s.holes = [[[4, 4], [4, 14], [14, 14], [14, 4]]]
  s.ceilingSlope = [0.02, 0]
  const block = compileBlock(p)
  const sky = weather(block, new World(block), 'Rain')
  const bake = createSkyBake(buildSectorOcclusion(block))
  assert.ok(sky.sheltered([16, 6.7, 6]) && !sky.sheltered([1, 6.7, 6]))
  assert.equal(sky.sheltered([9, 3, 9]), false)
  assert.ok(bake(9, 4, 9, 0, 1, 0) > bake(2, 4, 2, 0, 1, 0))
  assert.equal(sky.effects.length, 1)
  const rain = sky.effects[0].positions
  assert.ok(rain.length > 0)
  for (let k = 0; k < rain.length; k += 3) assert.equal(sky.sheltered([rain[k], rain[k + 1], rain[k + 2]]), false)
  const anchor = sectorAnchor(s)
  assert.ok(pointInSector(s, anchor.x, anchor.z))
})

test('the baked visibility field exactly matches live packing and rejects stale or damaged inputs', () => {
  const block = compileBlock(gallery())
  const surfaces = compileSurfaces(block)
  const samples = bakeVertexLight(block, surfaces, null)
  const live = buildEnvGeometry(surfaces, null, new Map(), buildSectorOcclusion(block))
  const baked = buildEnvGeometry(surfaces, null, new Map(), buildSectorOcclusion(block), samples)
  assert.equal(samples.length, live.vertexCount)
  assert.deepEqual(live.vertices, baked.vertices)
  assert.ok(samples.some(v => v > 0 && v < 255))
  for (let i = 0; i < live.vertexCount; i++) {
    const base = i * ENV_VERTEX_FLOATS
    if (live.vertices[base + 15] < 0.99) assert.equal(live.vertices[base + 31], -1)
  }
  const world = Buffer.from(JSON.stringify(block)), mesh = Buffer.from(JSON.stringify(surfaces))
  const bytes = encodeSkyAsset(world, mesh, null, samples)
  verifySkyAsset(world, mesh, null, bytes)
  assert.throws(() => verifySkyAsset(world, mesh, Buffer.from('other anatomy'), bytes), /hash mismatch/)
  bytes[bytes.length - 1] ^= 1
  assert.throws(() => verifySkyAsset(world, mesh, null, bytes), /hash mismatch/)
})
