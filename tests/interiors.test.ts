import assert from 'node:assert/strict'
import test from 'node:test'
import {queens} from '../src/block.ts'
import {compileBlock} from '../src/sectors.ts'
import {interiors} from '../src/interiors.ts'
test('three furnished interiors and an independent, concentric washer rotor',()=>{
 const data=interiors(compileBlock(queens()))
 for(const region of ['grocery','laundry','apartment']){
   const room=data.find(d=>d.region===region&&d.id!=='washer')!
   assert.ok(room.radii.length>1500)
   assert.ok(room.positions.every(Number.isFinite))
   assert.ok(room.radii.length<85000)
 }
 const drum=data.find(x=>x.id==='washer')!
 for(let i=0;i<drum.radii.length;i++)assert.ok(Math.hypot(drum.positions[3*i]-5,drum.positions[3*i+1]-.78)<.35)
 assert.ok(drum.radii.length>40)
 assert.deepEqual(data,interiors(compileBlock(queens())))
})
