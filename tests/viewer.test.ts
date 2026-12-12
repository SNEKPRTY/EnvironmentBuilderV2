import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { World } from '@portable-scene/player'

const run = (...args:string[]) => spawnSync(process.execPath,args,{encoding:'utf8'})

test('preloads a verified block, records host revisions, and exports only the linked scene', t => {
  const tmp = mkdtempSync(join(tmpdir(),'block-viewer-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const block=join(tmp,'source'), out=join(tmp,'viewer')
  const result=run('tools/build.ts',block)
  assert.equal(result.status,0,result.stderr)
  writeFileSync(join(block,'unlisted.bin'),'unrelated bytes')
  const invalidActor=join(tmp,'invalid-reference')
  const badReference=run('viewer/build.ts',block,invalidActor,block)
  assert.notEqual(badReference.status,0)
  assert.ok(!existsSync(invalidActor))
  const build=run('viewer/build.ts',block,out)
  assert.equal(build.status,0,build.stderr)
  assert.ok(existsSync(join(out,'index.html')))
  assert.ok(existsSync(join(out,'viewer.js')))
  assert.ok(!readdirSync(out,{recursive:true}).some(s=>String(s).includes('unlisted')))
  const manifest=readFileSync(join(block,'manifest.json'))
  const data=JSON.parse(readFileSync(join(out,'scene/world.json'),'utf8'))
  const trace=JSON.parse(readFileSync(join(out,'world-trace.json'),'utf8'))
  assert.equal(trace.fingerprint,createHash('sha256').update(manifest).digest('hex'))
  assert.equal(trace.world,data.revision)
  let previous=-1
  for (const f of trace.frames) {
    assert.ok(f.revision>previous)
    previous=f.revision
  }
  assert.ok(trace.frames.some((f:{contacts:unknown[]})=>f.contacts.length))
  assert.ok(trace.frames[0].route.length>2)
  assert.deepEqual(trace.frames.at(-1).route,['sidewalk','passage'])
  const world=new World(data)
  assert.equal(world.sight([-8.5,4.5,6],[-8.5,4.5,2]),true)
  assert.equal(world.query([0,1,-5],'ceiling').status,'hit')
  for (let i=0;i<16;i++) {
    const z=4.225+0.35*i
    assert.equal(world.sweep([1,i*0.2,z],[1,(i+1)*0.2,z+0.35]).status,'clear')
  }
  for (const frame of trace.frames) {
    while (world.revision<frame.revision) {
      const action=trace.actions.find((event:{prior:number})=>event.prior===world.revision)
      if (action) world.apply(action)
      else assert.equal(world.advance(1,world.tick>=trace.actorFromTick&&world.tick<trace.actorUntilTick?trace.actors:[]).status,'ok')
    }
    assert.equal(frame.stateHash,createHash('sha256').update(JSON.stringify(world.snapshot())).digest('hex'))
    assert.deepEqual(frame.route,world.route('sidewalk','passage'))
  }
  world.restore(trace.final)
  assert.equal(world.transform('canopy')![13],-2.65)
  assert.equal(world.transform('panel'),null)
  assert.equal(world.query([-4,5,5]).status,'hit')
  assert.equal(world.sweep([13,0,3],[13,0,5]).status,'clear')
  assert.notEqual(run('viewer/build.ts',block,out).status,0)
  const file=join(block,JSON.parse(manifest.toString()).resources[0].file)
  const bytes=readFileSync(file)
  bytes[0]^=1
  writeFileSync(file,bytes)
  const broken=run('viewer/build.ts',block,join(tmp,'broken'))
  assert.notEqual(broken.status,0)
  assert.match(broken.stderr,/hash|digest/i)
  assert.ok(!existsSync(join(tmp,'broken')))
})

test('the walk inspector can leave a closing grocery doorway before the door finishes', async () => {
  const { queens } = await import('../src/block.ts')
  const { compileBlock } = await import('../src/sectors.ts')
  const { walkActor, advanceInspector } = await import('../viewer/walk.ts')
  const w = new World(compileBlock(queens()))
  w.apply({id:'enter',part:'door-grocery',kind:'open',seed:0})
  w.advance(36)
  const visitor = walkActor([-3.4,1.74,4])
  w.apply({id:'leave',part:'door-grocery',kind:'close',seed:0})
  for (let i=0;i<60;i++) advanceInspector(w,[-3.4,1.74,4])
  assert.equal(w.snapshot().contacts.length,1)
  assert.ok(w.transform('door-grocery')![12]>0.65)
  assert.equal(w.sweep(visitor.position,[-3.4,0,3],visitor.radius,visitor.height).status,'clear')
  for (let i=0;i<36;i++) advanceInspector(w,[-3.4,1.62,3])
  assert.equal(w.transform('door-grocery')![12],0)
})

test('scale references require neutral colors, fitted layers and covered torso samples', async () => {
  const { checkOutfit } = await import('../viewer/reference.ts')
  const actor = {regions:Uint8Array.of(5,5,6,6,7,7),positions:new Float32Array(18),
    colors:new Uint8Array(24).fill(255)}
  actor.positions[1]=1.1
  checkOutfit(actor,1.7)
  actor.regions[0]=0
  assert.throws(()=>checkOutfit(actor,1.7),/uncovered/)
  actor.regions[0]=5
  actor.colors[0]=3
  assert.throws(()=>checkOutfit(actor,1.7),/Resurrect/)
  actor.colors[0]=255
  for (const region of [5,6,7]) {
    const regions=actor.regions.map(r=>r===region?4:r)
    assert.throws(()=>checkOutfit({...actor,regions},1.7),/jacket/)
  }
})
