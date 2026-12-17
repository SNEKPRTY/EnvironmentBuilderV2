import assert from 'node:assert/strict'
import test from 'node:test'
import { World } from '@portable-scene/player'
import { queens } from '../src/block.ts'
import { compileBlock, type Plan } from '../src/sectors.ts'
import { compileSurfaces, DEFAULT_SURFACE_SCALE } from '../src/surfaces.ts'

test('BUILD surfaces compile floors, ceilings, portal splits, RoR layers, signs and partition cleanly', () => {
  const block = compileBlock(queens())
  const world = new World(block)
  assert.equal(world.query([0, 1, -5], 'ceiling').status, 'hit')

  const surfaces = compileSurfaces(block)
  assert.equal(surfaces.version, '1.0')
  assert.equal(DEFAULT_SURFACE_SCALE, 0.5)
  assert.ok(surfaces.tris.some(t => t.role === 'floor' && t.sector === 'sidewalk'))
  assert.ok(surfaces.tris.some(t => t.role === 'ceiling' && t.sector === 'grocery'))
  assert.ok(surfaces.quads.some(q => q.role === 'wall-mid' && q.pieceId === 'partition' && q.id === 'portal-mid-sidewalk-passage'))
  assert.ok(surfaces.quads.some(q => q.role === 'wall-mid' && q.pieceId === 'panel'))
  assert.ok(surfaces.quads.some(q => q.role === 'wall-mid' && q.pieceId === 'door-grocery'))
  assert.ok(surfaces.quads.some(q => q.role === 'wall-mid' && q.pieceId === 'door-laundry'))
  assert.ok(surfaces.quads.some(q => q.role === 'canopy' && q.pieceId === 'canopy'))
  assert.ok(surfaces.quads.some(q => q.role === 'sign' && q.atlas === 'rgb' && q.signKey === 'sign-grocery'))
  assert.ok(surfaces.quads.some(q => q.role === 'sign' && q.atlas === 'rgb' && q.signKey === 'sign-laundry'))
  assert.ok(surfaces.quads.some(q => q.role === 'sign' && q.atlas === 'rgb' && q.signKey === 'sign-shops'))
  assert.ok(surfaces.quads.some(q => q.role === 'sign' && q.atlas === 'rgb' && q.signKey === 'sign-posters'))
  assert.ok(surfaces.quads.some(q => q.layer === 1 && q.sector === 'apartment'))
  assert.ok(surfaces.quads.some(q => q.layer === 2 && q.sector === 'rail'))
  assert.ok(surfaces.fallbackAssemblyIds.includes('floor-sidewalk'))
  assert.ok(surfaces.fallbackAssemblyIds.includes('shell-grocery'))
  for (const q of surfaces.quads) {
    assert.ok(Math.abs(Math.hypot(...q.normal) - 1) < 1e-4, q.id)
    assert.equal(q.scale > 0, true, q.id)
  }
})

test('sloped courtyard with hole triangulates cleanly and surface compilation is order-independent', () => {
  const plan = queens()
  const yard = plan.sectors.find(s => s.id === 'courtyard')!
  yard.slope = [0.002, 0.01]
  yard.holes = [[[3, 15], [3, 17], [5, 17], [5, 15]]]
  const first = compileSurfaces(compileBlock(plan))
  const yardTris = first.tris.filter(t => t.sector === 'courtyard')
  assert.ok(yardTris.length >= 4)
  for (const t of yardTris) {
    for (const v of t.verts) {
      const expected = 0.002 * (v[0] - yard.loop[0]![0]) + 0.01 * (v[2] - yard.loop[0]![1])
      assert.ok(Math.abs(v[1] - expected) < 1e-5)
    }
  }
  plan.sectors.reverse()
  plan.portals.reverse()
  plan.pieces.reverse()
  const second = compileSurfaces(compileBlock(plan))
  assert.equal(first.revision, second.revision)
})

test('compileBlock rejects unknown surface materials, invalid scales, opacities and signKeys', () => {
  for (const mutate of [
    (p: Plan) => { p.sectors.find(s => s.id === 'grocery')!.floorSurface = { material: 'obsidian' } },
    (p: Plan) => { p.sectors.find(s => s.id === 'grocery')!.floorSurface = { material: 'tile', scale: 0.01 } },
    (p: Plan) => { p.sectors.find(s => s.id === 'grocery')!.floorSurface = { material: 'tile', opacity: 0 } },
    (p: Plan) => { p.sectors.find(s => s.id === 'grocery')!.floorSurface = { material: 'tile', signKey: 'bad-sign' } },
  ]) {
    const p = queens()
    mutate(p)
    assert.throws(() => compileBlock(p), /grocery/)
  }
})
