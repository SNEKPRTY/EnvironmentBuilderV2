import assert from 'node:assert/strict'
import test from 'node:test'
import { compileBlock, type Plan } from '../src/sectors.ts'
import { queens } from '../src/block.ts'

test('intact routes walk the perimeter and all three interiors, including every riser', () => {
  const block = compileBlock(queens())
  for (const id of ['street', 'west', 'east', 'rear', 'courtyard', 'passage', 'laundry', 'grocery', 'apartment']) {
    assert.equal(block.routes[id][0], 'street')
    assert.equal(block.routes[id].at(-1), id)
  }
  assert.deepEqual(block.routes.apartment.slice(-18), [
    ...Array.from({ length: 16 }, (_, i) => 'stair' + String(i + 1).padStart(2, '0')), 'landing', 'apartment',
  ])
  assert.ok(block.routes.passage.includes('courtyard'), 'partition is initially closed')
  for (const portal of block.portals) {
    for (const sector of [portal.from, portal.to]) {
      assert.ok(block.walls.some(w => w.sector === sector && w.portal === portal.id), portal.id + ' ' + sector)
    }
  }
  for (const piece of block.pieces) {
    const region = block.regions.find(r => r.id === piece.region)!
    assert.ok(piece.bounds.every((n,k) => k < 3 ? n >= region.bounds[k] : n <= region.bounds[k]))
  }
})

test('invalid edits report source IDs, preserving the previous revision', () => {
  const good = compileBlock(queens())
  for (const change of [
    (p: Plan) => { p.sectors.find(s => s.id === 'grocery')!.loop.reverse() },
    (p: Plan) => { p.sectors.find(s => s.id === 'grocery')!.loop = [[0,0],[8,0],[1,5],[1,-3]] },
    (p: Plan) => { p.sectors.find(s => s.id === 'grocery')!.floor = 0.38 },
    (p: Plan) => { p.sectors.find(s => s.id === 'grocery')!.ceiling = 1.8 },
    (p: Plan) => { p.sectors.find(s => s.id === 'grocery')!.loop[1] = [NaN,0] },
    (p: Plan) => { p.portals.find(a => a.to === 'grocery')!.b[1]++ },
    (p: Plan) => { p.portals = p.portals.filter(a => a.to !== 'grocery') },
    (p: Plan) => { p.sectors.push(p.sectors.find(s => s.id === 'grocery')!) },
    (p: Plan) => { p.pieces.find(v => v.id === 'canopy')!.support = 'missing-grocery' },
  ]) {
    const plan = queens()
    change(plan)
    assert.throws(() => compileBlock(plan), /grocery/)
  }
  assert.deepEqual(compileBlock(queens()), good)
})

test('stable ids and digest survive reordering. Edits move the portal, support, display and lining together', () => {
  const plan = queens()
  const block = compileBlock(plan)
  plan.sectors.reverse()
  plan.portals.reverse()
  plan.pieces.reverse()
  assert.deepEqual(compileBlock(JSON.parse(JSON.stringify(plan))), block)
  const edit = compileBlock(queens({ front: 4.25, groceryFloor: 0.18, awningDepth: 1.8 }))
  assert.notEqual(edit.revision, block.revision)
  const door = edit.portals.find(p => p.to === 'grocery' && p.kind === 'door')!
  assert.equal(door.a[1], 4.25)
  assert.equal(door.bottom, 0.18)
  const canopy = edit.pieces.find(p => p.id === 'canopy')!
  assert.equal(canopy.bounds[2], 2.45)
  assert.equal(canopy.bounds[5], 4.25)
  assert.equal(edit.pieces.find(p => p.id === 'grocery-produce')!.bounds[5], 4.05)
  assert.deepEqual(edit.sectors.find(s => s.id === 'courtyard'), block.sectors.find(s => s.id === 'courtyard'))
})

test('stacked floors share a footprint, intersecting room volumes do not', () => {
  const plan = queens()
  const apartment = plan.sectors.find(s => s.id === 'apartment')!
  apartment.floor = 2.99
  assert.throws(() => compileBlock(plan), /apartment.*grocery|grocery.*apartment/)
})

test('supports sloped courtyards and enclosed holes, rejects an orphan opening and an inside-out hole', () => {
  const plan = queens()
  const yard = plan.sectors.find(s => s.id === 'courtyard')!
  yard.slope = [0,0.01]
  yard.holes = [[[3,15],[3,17],[5,17],[5,15]]]
  const block = compileBlock(plan)
  assert.equal(block.portals.find(p => p.id === 'courtyard-alley')!.bottom, 0.08)
  assert.equal(block.walls.filter(w => w.sector === 'courtyard' && w.a[0] === 3).length, 2)
  yard.holes[0].reverse()
  assert.throws(() => compileBlock(plan), /courtyard/)
  yard.holes[0].reverse()
  plan.pieces = plan.pieces.filter(p => p.id !== 'door-grocery')
  assert.throws(() => compileBlock(plan), /door-grocery/)
})

test('shared facade retains distinct ground and upper glazing at the same XZ', () => {
  const block = compileBlock(queens())
  const windows = block.portals.filter(p => p.kind==='window')
  assert.equal(windows.filter(p => p.to==='apartment').length,3)
  assert.equal(windows.filter(p => p.to==='laundry').length,2)
  const pane = windows.find(p=>p.to==='apartment' && p.a[0]===-8.8)!
  assert.equal(pane.bottom,4)
  assert.equal(pane.top,5.74)
  const overlap = block.walls.find(w => w.sector==='sidewalk' && w.portal==='display-grocery' && w.above?.includes(pane.id))
  assert.ok(overlap)
})

test('a visual backdrop has addressable bounds and contributes no physical sectors', () => {
  const block = compileBlock(queens())
  const region = block.regions.find(r => r.id === 'horizon')
  assert.deepEqual(region?.bounds,[-35,-0.5,-18,60,19,46])
  assert.ok(!block.sectors.some(s=>s.region==='horizon'))
})

test('street furniture stays outside the clear encounter space', () => {
  const block = compileBlock(queens())
  for (const id of ['tree-west','tree-east','tree-cafe','lamp-central']) {
    const prop = block.pieces.find(p => p.id===id)
    assert.ok(prop && prop.region==='sidewalk' && Math.abs(prop.bounds[0])>=3)
  }
})

test('a physical opening needs the correct part fitted to its actual span and height', () => {
  for (const [id,change] of [
    ['door-grocery', (p:Plan) => {
      const door=p.pieces.find(s=>s.id==='door-grocery')!
      door.bounds[0]=-4.8
      door.bounds[3]=-3.2
    }],
    ['panel', (p:Plan) => { p.pieces.find(s=>s.id==='panel')!.bounds[1]+=0.25 }],
    ['partition', (p:Plan) => { p.pieces.find(s=>s.id==='partition')!.bounds[4]-=0.5 }],
    ['panel', (p:Plan) => { p.pieces.find(s=>s.id==='panel')!.bounds[2]=4.02 }],
    ['panel', (p:Plan) => { delete p.portals.find(s=>s.piece==='panel')!.piece }],
    ['door-laundry', (p:Plan) => { p.pieces.find(s=>s.id==='door-laundry')!.kind='partition' }],
    ['sidewalk-passage', (p:Plan) => { delete p.portals.find(s=>s.piece==='partition')!.piece }],
    ['sidewalk-grocery', (p:Plan) => { delete p.portals.find(s=>s.piece==='door-grocery')!.piece }],
  ] as const) {
    const plan = queens()
    change(plan)
    assert.throws(()=>compileBlock(plan),new RegExp(id))
  }
})

test('the supported door slide needs an X-aligned opening and clearance for its full travel', () => {
  const side = queens()
  const door = side.portals.find(p=>p.piece==='door-grocery')!
  Object.assign(door,{from:'west',a:[-10,9],b:[-10,10.6]})
  side.pieces.find(p=>p.id==='door-grocery')!.bounds=[-10.04,0.12,9,-9.96,2.4,10.6]
  assert.throws(()=>compileBlock(side),/door-grocery/)
  const corner = queens()
  Object.assign(corner.portals.find(p=>p.piece==='door-grocery')!,{a:[-2,4],b:[-0.4,4]})
  corner.pieces.find(p=>p.id==='door-grocery')!.bounds=[-2,0.12,3.96,-0.4,2.4,4.04]
  assert.throws(()=>compileBlock(corner),/door-grocery.*clearance/)
  const blocked = queens()
  blocked.pieces.push({id:'post',kind:'solid',region:'grocery',material:'wood',bounds:[-1.6,0,3.9,-1.4,2,4.1]})
  assert.throws(()=>compileBlock(blocked),/door-grocery.*post/)
  const reversed = queens()
  const link = reversed.portals.find(p=>p.piece==='door-grocery')!
  const start=link.a
  link.a=link.b
  link.b=start
  assert.doesNotThrow(()=>compileBlock(reversed))
})
