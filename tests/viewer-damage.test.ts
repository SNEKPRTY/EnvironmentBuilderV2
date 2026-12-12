import assert from 'node:assert/strict'
import test from 'node:test'
import { World } from '@portable-scene/player'
import { compileBlock } from '../src/sectors.ts'
import { queens } from '../src/block.ts'
import { damageEffects } from '../viewer/damage.ts'
import { trace } from '../viewer/trace.ts'

const block = compileBlock(queens())

test('restored local ink follows the falling canopy without modifying the crossing trace', () => {
  const world = new World(block)
  const {interrupted,final} = trace(block,'fixture')
  world.restore(interrupted)
  const effects = damageEffects(block,world)
  const ink = effects.find(p=>p.id==='mark:ink')!
  assert.deepEqual(ink.transform,world.transform('canopy'))
  assert.ok(ink.positions.length>0)
  for (let i=0;i<ink.positions.length;i+=3) {
    assert.ok(Math.abs(ink.positions[i]+6)<.3)
    assert.ok(ink.positions[i+1]>=2.65 && ink.positions[i+1]<=2.85)
    assert.ok(ink.positions[i+2]<2.85)
  }
  assert.ok(ink.positions.some((z,i)=>i%3===2 && z<2.4))
  assert.ok(ink.positions.some((z,i)=>i%3===2 && z>2.7))
  assert.deepEqual(world.snapshot(),interrupted)
  const copy = new World(block)
  copy.restore(interrupted)
  assert.deepEqual(damageEffects(block,copy),effects)
  copy.restore(final)
  const settled = damageEffects(block,copy).find(p=>p.id===ink.id)!
  assert.deepEqual(settled.positions,ink.positions)
  assert.deepEqual(settled.transform,copy.transform('canopy'))
  assert.notDeepEqual(settled.transform,ink.transform)
  copy.advance(120)
  assert.deepEqual(damageEffects(block,copy),[settled])
})

test('seeded impact has a bounded lifetime, follows the local strike and leaves no orphan mark', () => {
  function impact(seed:number) {
    const world = new World(block)
    world.apply({id:'dent',part:'partition',kind:'mark',local:[.2,.4,0],seed})
    world.apply({id:'break',part:'partition',local:[.2,.4,0],seed})
    return world
  }
  const world=impact(12)
  const first=damageEffects(block,world)
  const chips=first.find(p=>p.id==='chips:break')!
  assert.ok(chips.radii.length>0)
  for (let i=0;i<chips.positions.length;i+=3) {
    assert.ok(Math.abs(chips.positions[i]-12.2)<.2)
    assert.ok(Math.abs(chips.positions[i+1]-.4)<.2)
  }
  assert.deepEqual(damageEffects(block,impact(12)),first)
  assert.notDeepEqual(damageEffects(block,impact(15)).find(p=>p.id===chips.id)?.positions,chips.positions)
  world.advance(15)
  const active = damageEffects(block,world)
  assert.equal(new Set(active.map(p=>p.id)).size,active.length)
  assert.ok(active.some(p=>p.id==='dust:break'))
  assert.ok(active.reduce((n,p)=>n+p.radii.length,0)<2000)
  assert.ok(active.every(p=>p.positions.every(Number.isFinite)))
  const stain = active.find(p=>p.id==='mark:dent')!
  assert.ok(active.some(p=>p.id.startsWith('cell:') && p.transform===stain.transform))
  world.advance(30)
  assert.ok(damageEffects(block,world).some(p=>p.id==='settling:break'))
  world.advance(75)
  assert.deepEqual(damageEffects(block,world),[])
})
