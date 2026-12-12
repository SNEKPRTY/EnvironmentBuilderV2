import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import { Paint, type Assembly } from '../src/scenery/paint.ts'

function digest(parts: Assembly[]) {
  const hash = createHash('sha256')
  for (const {id,region,positions,radii,normals,colors} of parts) {
    hash.update(JSON.stringify([id,region])).update(positions).update(radii).update(normals).update(colors)
  }
  return hash.digest('hex')
}

function checkBuffers(group: Assembly) {
  const n = group.radii.length
  assert.ok(n > 0, group.id)
  assert.equal(group.positions.length,3*n)
  assert.equal(group.normals.length,3*n)
  assert.equal(group.colors.length,4*n)
  assert.ok(group.positions.every(Number.isFinite))
  for (let i=0;i<n;i++) {
    assert.ok(group.radii[i]>0 && group.radii[i]<.5, group.id)
    const normal = Math.hypot(group.normals[i*3],group.normals[i*3+1],group.normals[i*3+2])
    assert.ok(Math.abs(normal-1)<1e-5,group.id)
    assert.equal(group.colors[i*4+3],255)
  }
}

test('working parts are generated as metric splats with solid albedo and outward normals', () => {
  const p = new Paint('machine','laundry')
  p.dot([0,1,2],.01,0x8ff8e2,[0,0,-1])
  p.line([0,0,0],[0,1,0],.03,0x2e222f)
  p.box(0,0,0,1,1,.4,0xadadad)
  p.cylinder([.5,.5,0],[.5,.5,-.2],.27,0x966c6c)
  p.ring([.5,.5,-.21],'z',.23,.026,0x9babb2)
  const group=p.finish()
  checkBuffers(group)
  assert.deepEqual(Array.from(group.colors.slice(0,4)),[143,248,226,255])
  assert.deepEqual(Array.from(group.normals.slice(0,3)),[0,0,-1])
  assert.throws(()=>p.dot([0,0,Infinity],.05,0))
  assert.throws(()=>p.line([0,0,0],[0,1,0],0,0))
})

test('authored stroke signs distinguish languages, unsupported glyphs fail with sign context', () => {
  function sign(text:string) {
    const p=new Paint('awning','grocery')
    p.sign(text,0,2.5,4,4,.35,0xfbb954)
    return p.finish()
  }
  const spanish=sign('CAFÉ SOL')
  checkBuffers(spanish)
  assert.notEqual(digest([spanish]),digest([sign('SUN CAFE')]))
  assert.throws(()=>sign('CAFÉ ☆'),/☆/)
})

import {compileBlock} from '../src/sectors.ts'
import {queens} from '../src/block.ts'
import {generate} from '../src/scenery/index.ts'

function part(parts:Assembly[],id:string) {
  const item=parts.find(p=>p.id===id)
  assert.ok(item,id)
  return item
}
function limits(group:Assembly,axis:number) {
  let lo=Infinity,hi=-Infinity
  for(let i=axis;i<group.positions.length;i+=3) {
    lo=Math.min(lo,group.positions[i])
    hi=Math.max(hi,group.positions[i])
  }
  return [lo,hi]
}

test('the full perimeter and stacked interiors have independently addressable, repeatable splat buffers', () => {
  const source=queens(), block=compileBlock(source)
  const groups=generate(block)
  const regions=new Set(block.regions.map(r=>r.id))
  for(const g of groups) {
    assert.ok(regions.has(g.region),g.id+' region '+g.region)
    checkBuffers(g)
  }
  assert.deepEqual(new Set(groups.map(g=>g.region)),regions)
  assert.equal(new Set(groups.map(g=>g.id)).size,groups.length)
  for(const piece of block.pieces.filter(p=>['door','support','canopy','panel','partition'].includes(p.kind))) {
    const g=part(groups,piece.id)
    assert.equal(g.region,piece.region)
    for(let k=0;k<3;k++) {
      const [min,max]=limits(g,k)
      assert.ok(min>=piece.bounds[k]-.07 && max<=piece.bounds[k+3]+.07, g.id+' axis '+k)
    }
  }
  const train=part(groups,'train')
  assert.ok(limits(train,1)[0]>5.5)
  assert.ok(limits(train,0)[1]-limits(train,0)[0]>15)
  const rail=part(groups,'rail')
  assert.ok(limits(rail,0)[0]<-16 && limits(rail,0)[1]>41)
  const apartment=part(groups,'floor-apartment')
  assert.ok(Math.abs(limits(apartment,1)[0]-3.2)<1e-5)
  source.sectors.reverse()
  source.pieces.reverse()
  source.portals.reverse()
  assert.equal(digest(groups),digest(generate(compileBlock(source))))
  const reseed=generate(compileBlock(queens({seed:242})))
  assert.notEqual(digest([part(groups,'face-grocery')]),digest([part(reseed,'face-grocery')]))
  assert.equal(digest([train]),digest([part(reseed,'train')]))
})

test('moving the front and raising the shop shifts glazing, floor and canopy, leaving unrelated groups intact', () => {
  const original=generate(compileBlock(queens()))
  const changed=generate(compileBlock(queens({front:4.25,groceryFloor:.18,awningDepth:1.8})))
  for(const id of ['panel','door-grocery','floor-grocery']) {
    assert.ok(Math.abs(limits(part(changed,id),1)[0]-limits(part(original,id),1)[0]-.06)<1e-5,id)
  }
  for(const id of ['door-grocery','support','canopy','grocery-produce']) {
    const shift=id==='support'||id==='canopy'?.05:.25
    assert.ok(Math.abs(limits(part(changed,id),2)[0]-limits(part(original,id),2)[0]-shift)<.02,id)
  }
  for(const id of ['rail','train','floor-courtyard','floor-rear']) {
    assert.equal(digest([part(original,id)]),digest([part(changed,id)]))
  }
})

test('intact shop facades leave room for window, door and partition groups to move away', () => {
  const block=compileBlock(queens())
  const parts=generate(block)
  for (const piece of block.pieces.filter(p=>['door','panel','partition'].includes(p.kind))) {
    const [x,y,z,X,Y,Z]=piece.bounds
    for (const g of parts) {
      if(g.id===piece.id) continue
      for(let k=0;k<g.positions.length;k+=3) {
        const [a,b,c]=[g.positions[k],g.positions[k+1],g.positions[k+2]]
        if(a>x+.16 && a<X-.16 && b>y+.16 && b<Y-.16 && c>z-.1 && c<Z+.1)
          assert.fail(g.id+' duplicates '+piece.id+' at '+[a,b,c])
      }
    }
  }
})

test('opening edits reshape the room envelope and preserve the other buildings', () => {
  const source=queens()
  const before=generate(compileBlock(source))
  const windows=source.portals.filter(p=>p.to==='apartment' && p.kind==='window')
  windows[0].a[0] -= .17
  const after=generate(compileBlock(source))
  assert.notEqual(digest([part(before,'apartment')]),digest([part(after,'apartment')]))
  assert.equal(digest([part(before,'face-laundry')]),digest([part(after,'face-laundry')]))
})

test('neighbouring silhouettes continue below the rail line and across both street ends', () => {
  const scene=generate(compileBlock(queens()))
  const buildings=part(scene,'neighbours')
  const [x,X]=limits(buildings,0),[z,Z]=limits(buildings,2)
  assert.equal(buildings.region,'horizon')
  assert.ok(x < -17 && X > 42 && z < -8 && Z > 36)
  assert.ok(limits(buildings,1)[1]>9)
})

test('street fixtures follow their collision footprints and keep branches above walk height', () => {
  const block=compileBlock(queens())
  const parts=generate(block)
  for(const piece of block.pieces.filter(p=>p.region==='sidewalk' || p.region==='street')) {
    const g=part(parts,piece.id)
    const [x,,z,X,,Z]=piece.bounds
    let trunk=false
    for (let k=0;k<g.positions.length;k+=3) {
      const [a,b,c]=[g.positions[k],g.positions[k+1],g.positions[k+2]]
      if(b<1.95 && a>=x-.01 && a<=X+.01 && c>=z-.01 && c<=Z+.01) trunk=true
      if (piece.id.startsWith('tree-') && b<1.95) {
        assert.ok(a>=x-.01 && a<=X+.01 && c>=z-.01 && c<=Z+.01)
      }
    }
    assert.ok(trunk,piece.id)
  }
})

test('courtyard lines span both rear walls without obstructing the passage or foot traffic', () => {
  const scene=generate(compileBlock(queens()))
  const service=part(scene,'courtyard-service')
  assert.equal(service.region,'courtyard')
  let suspended=0
  for(let i=0;i<service.radii.length;i++) {
    const [x,y,z]=service.positions.subarray(3*i,3*i+3)
    assert.ok(z>=12 && z<=20)
    assert.ok(x<12 || x>15)
    if(z>12.15 && z<19.85) {
      assert.ok(y-service.radii[i]>2.25)
      suspended++
    }
  }
  assert.ok(suspended>100)
})

test('the corner window responds to the side portal reveal and sill', () => {
  const source=queens()
  const before=part(generate(compileBlock(source)),'face-grocery')
  const side=source.portals.find(p=>p.to==='grocery' && p.from==='west')!
  side.b[1]-=.43
  side.sill=.87
  const after=part(generate(compileBlock(source)),'face-grocery')
  assert.notEqual(digest([before]),digest([after]))
})

test('oversized or missing shape parameters are rejected before allocating samples', () => {
  const p=new Paint('awning','grocery')
  assert.throws(()=>p.dot([0,0,0],1,0,[0,0,0]))
  assert.throws(()=>p.dot([0,0,0],1,0,[0,5,0]))
  assert.throws(()=>p.sheet([0,0,0],[0,NaN,0],[0,0,1],0))
  assert.throws(()=>p.ring([0,0,0],'x',0,.1,0))
  assert.throws(()=>p.line([0,0,0],[NaN,1,1],.1,0))
})

test('wide characters fit the laundromat sign without crossing its upper trim', () => {
  const p=new Paint('sign','laundry')
  p.sign('洗衣',0,0,0,1.72,.58,0xffffff)
  const g=p.finish()
  for(let i=0;i<g.radii.length;i++) assert.ok(Math.abs(g.positions[3*i+1])+g.radii[i]<=.29)
})

test('drawn paving follows the physical grade around a courtyard opening', () => {
  const source=queens()
  const yard=source.sectors.find(s=>s.id==='courtyard')!
  yard.slope=[0,.01]
  yard.holes=[[[3,15],[3,17],[5,17],[5,15]]]
  const floor=part(generate(compileBlock(source)),'floor-courtyard')
  for(let i=0;i<floor.positions.length;i+=3) {
    const [x,y,z]=floor.positions.subarray(i,i+3)
    assert.ok(Math.abs(y-(z-12)*.01)<1e-6)
    assert.ok(Math.abs(floor.normals[i+2]+.01/Math.hypot(1,.01))<1e-6)
    assert.ok(x<=3 || x>=5 || z<=15 || z>=17)
  }
})

test('interior paving samples long joins more densely than the centers of tiles and boards', () => {
  const scene=generate(compileBlock(queens()))
  for(const id of ['grocery','laundry','apartment']) {
    const floor=part(scene,'floor-'+id)
    assert.ok(floor.radii.every(r=>r<.13))
    const counts=new Map<number,number>()
    for(let i=0;i<floor.radii.length;i++) {
      const x=floor.positions[3*i]
      counts.set(x,(counts.get(x)??0)+1)
    }
    assert.ok(Math.max(...counts.values())>=120)
    assert.ok(floor.radii.length<8000)
  }
})

test('interior details follow each room, preserve openings, and keep a bounded footprint', () => {
  const scene=generate(compileBlock(queens()))
  for(const id of ['grocery','laundry','apartment']) {
    const details=part(scene,'trim-'+id)
    assert.equal(details.region,id)
    assert.ok(details.radii.length>200 && details.radii.length<5500)
    assert.ok(limits(details,2)[0]>4)
    assert.ok(limits(details,1)[0]>(id==='apartment'?3.2:.12))
  }
})

test('sidewalk contact shading follows permanent street fixtures without baking in breakable supports',()=>{
  const source=queens()
  const floor=()=>digest([part(generate(compileBlock(source)),'floor-sidewalk')])
  const original=floor()
  const support=source.pieces.find(p=>p.id==='support')!
  support.bounds[0]+=.22
  support.bounds[3]+=.22
  assert.equal(original,floor())
  const hydrant=source.pieces.find(p=>p.id==='hydrant')!
  hydrant.bounds[0]+=1
  hydrant.bounds[3]+=1
  assert.notEqual(original,floor())
})
