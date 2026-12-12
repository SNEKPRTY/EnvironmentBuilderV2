import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {queens} from '../src/block.ts'
import {compileBlock} from '../src/sectors.ts'
import {interiors} from '../src/interiors.ts'
import {pack} from '../src/pack.ts'
import {generate} from '../src/scenery/index.ts'
import {weather} from '../src/weather.ts'
import {World} from '@portable-scene/player'

test('region files are complete, stable and checksummed before writing',()=>{
 const block=compileBlock(queens())
 const list=interiors(block)
 const {manifest,buffers}=pack(block,list)
 for(const r of manifest.resources){
  assert.equal(r.layout,'static')
  assert.equal(r.count*32,r.bytes)
  assert.equal(createHash('sha256').update(buffers.get(r.file)!).digest('hex'),r.sha256)
 }
 assert.deepEqual(pack(block,[...list].reverse()).manifest,manifest)
 assert.throws(()=>pack(block,[...list,list[0]]),/Duplicate/)
 list[0].normals[1]=NaN
 assert.throws(()=>pack(block,list),/normal/)
})

test('rail region bounds include the full carriage at both ends of its weather cycle',()=>{
 const block=compileBlock(queens())
 const train=generate(block).find(a=>a.id==='train')!
 const {manifest}=pack(block,[train])
 const zone=manifest.regions.find(z=>z.id===train.region)!
 const world=new World(block)
 for(const tick of [671,672]){
  const {trainX}=weather(block,{tick,transform:world.transform.bind(world),machine:world.machine.bind(world)},'Day')
  for(let i=0;i<train.radii.length;i++){
   const x=trainX+train.positions[3*i],r=train.radii[i]
   assert.ok(zone.bounds[0]<=x-r&&zone.bounds[3]>=x+r,'train escapes at tick '+tick)
  }
 }
})
