import assert from 'node:assert/strict'
import test from 'node:test'
import { World, type Vec3 } from '@portable-scene/player'
import { queens } from '../src/block.ts'
import { compileBlock } from '../src/sectors.ts'
import { weather } from '../src/weather.ts'

const block=compileBlock(queens())
type Frame=ReturnType<typeof weather>
function effect(frame:Frame,id:string) {
  const group=frame.effects.find(g=>g.id===id)
  assert.ok(group,id)
  return group
}
function shade(frame:Frame,id:string,position:Vec3) {
  const sample={ positions:Float32Array.from(position), normals:Float32Array.of(0,1,0),
    colors:Uint8Array.of(157,161,170,255), radii:Float32Array.of(.09) }
  const out=frame.shade(id,sample)
  assert.deepEqual([...sample.colors],[157,161,170,255])
  assert.equal(out.colors[3],255)
  return out.colors[0]
}

test('each preview is a pure sample of one 60 Hz snapshot with the same train clock', () => {
  const world=new World(block)
  world.advance(41)
  const before=world.snapshot()
  const day=weather(block,world,'Day'), dusk=weather(block,world,'Dusk')
  const rain=weather(block,world,'Rain'), fog=weather(block,world,'Fog')
  assert.deepEqual(world.snapshot(),before)
  assert.ok(dusk.view.ambient<day.view.ambient)
  assert.ok(fog.view.haze>rain.view.haze && rain.view.haze>day.view.haze)
  assert.equal(rain.trainX,day.trainX)
  assert.ok(!day.effects.some(g=>g.id==='rain'))
  assert.throws(()=>weather(block,world,'Typo'),/Typo/)
  world.advance()
  assert.notDeepEqual(weather(block,world,'Rain').effects,rain.effects)
  world.restore(before)
  assert.deepEqual(weather(block,world,'Rain').effects,rain.effects)
})

test('world-space rain stops at roofs, train, deck, bus shelter and moving canopy', () => {
  const world=new World(block)
  const sky=weather(block,world,'Rain')
  for(const point of [[-3,1,5],[-3,5,5],[20,2,23],[1,2,-6],[2,7,-5],[9,1,-.3],[-6,1,3]] as Vec3[]) {
    assert.equal(sky.sheltered(point),true,point.join(','))
  }
  for(const point of [[1,1,0],[-4,10,7],[13.5,1,6],[33,7,-5],[2,9.8,-5]] as Vec3[])
    assert.equal(sky.sheltered(point),false,point.join(','))
  const rain=effect(sky,'rain')
  assert.ok(rain.radii.length>500 && rain.radii.length<12000)
  for(let i=0;i<rain.positions.length;i+=3) {
    const [x,y,z]=rain.positions.subarray(i,i+3)
    assert.ok(y>0)
    assert.ok(!sky.sheltered([x,y,z]))
  }
  world.apply({part:'support',seed:19,id:'drop'})
  world.advance(120)
  assert.ok(!weather(block,world,'Rain').sheltered([-6,1,3]))
  assert.ok(sky.sheltered([-6,1,3]))
})

test('opening the grocery changes the sidewalk spill at the threshold but not under the tracks', () => {
  const world=new World(block)
  const closed=weather(block,world,'Dusk')
  world.apply({id:'open',part:'door-grocery',seed:0})
  world.advance(40)
  const open=weather(block,world,'Dusk')
  const at:Vec3=[-3.45,0,3.5]
  assert.ok(shade(open,'floor-sidewalk',at)>shade(closed,'floor-sidewalk',at)+24)
  assert.equal(shade(open,'floor-street',[0,0,-5]),shade(closed,'floor-street',[0,0,-5]))
})

test('the car moves its headlights, track signal and shadow through the apartment window', () => {
  const world=new World(block)
  const day=weather(block,world,'Day'), dusk=weather(block,world,'Dusk')
  world.advance(420)
  const later=weather(block,world,'Day'), evening=weather(block,world,'Dusk')
  assert.equal(later.trainX-day.trainX,35)
  assert.ok(Math.abs(effect(later,'train-lamps').positions[0]-effect(day,'train-lamps').positions[0]-35)<1e-5)
  assert.notDeepEqual(effect(day,'track-signal').colors,effect(later,'track-signal').colors)
  const road:Vec3=[0,0,2], room:Vec3=[-6.8,3.2,6.5], hidden:Vec3=[-5,3.2,6.5]
  assert.ok(shade(day,'floor-sidewalk',road)<shade(later,'floor-sidewalk',road))
  assert.ok(shade(dusk,'floor-apartment',room)<shade(evening,'floor-apartment',room))
  assert.equal(shade(dusk,'floor-apartment',hidden),shade(evening,'floor-apartment',hidden))
  assert.ok(shade(dusk,'rail',[16,5.5,-5])>shade(evening,'rail',[16,5.5,-5]))
})

test('the machine indicator follows the same lock after seeking and restarting', () => {
  const world=new World(block)
  const lamp=()=>effect(weather(block,world,'Day'),'washer-light').colors
  const idle=lamp()
  world.apply({id:'start',part:'washer',seed:3})
  const lit=lamp()
  assert.notDeepEqual(lit,idle)
  const saved=world.snapshot()
  world.advance(360)
  assert.deepEqual(lamp(),idle)
  world.restore(saved)
  assert.deepEqual(lamp(),lit)
})
