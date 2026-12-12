import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {queens} from '../src/block.ts'
import {compileBlock} from '../src/sectors.ts'
import {interiors} from '../src/interiors.ts'
import {pack} from '../src/pack.ts'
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
