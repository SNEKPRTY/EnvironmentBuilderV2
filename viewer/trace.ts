import { startSector, usesOrchard } from '../src/scene.ts'
import { createHash } from 'node:crypto'
import { World, type WorldBlock } from '@portable-scene/player'

/** Preloaded reference for host replays across a region boundary. */
export function trace(data: WorldBlock, fingerprint: string) {
  const world = new World(data)
  if (!usesOrchard(data)) {
    const start = startSector(data)
    const state = world.snapshot()
    const frame = {
      tick: state.tick, revision: state.revision, region: start.region, changes: [], contacts: state.contacts,
      route: [start.id], stateHash: createHash('sha256').update(JSON.stringify(state)).digest('hex'),
    }
    return { world: data.revision, fingerprint, actions: [], actors: [], actorFromTick: 0, actorUntilTick: 0,
      interrupted: state, frames: [frame], final: state }
  }
  const frames = []
  const actors = [{id:'visitor',position:[-6,0,3] as [number,number,number],height:1.75,radius:0.3}]
  const parts = data.pieces.filter(p => ['support','canopy','panel','partition','door'].includes(p.kind))
  function record(region: string) {
    const state = world.snapshot()
    const changes = parts.map(p => {
      const transform = world.transform(p.id)
      const bounds = transform && p.bounds.map((v,i)=>v+transform[12+i%3])
      return {id:p.id,region:p.region,transform,bounds}
    })
    return { tick:state.tick, revision:state.revision, region, changes, contacts:state.contacts,
      route:world.route('sidewalk','passage'),
      stateHash:createHash('sha256').update(JSON.stringify(state)).digest('hex') }
  }
  frames.push(record('sidewalk'))
  world.apply({ id:'ink', part:'canopy', kind:'mark', local:[2,0.08,0.05], seed:35 })
  world.apply({ id:'crack', part:'panel', seed:5 })
  frames.push(record('grocery'))
  world.advance(18)
  world.apply({ id:'drop', part:'support', seed:19 })
  world.advance(12,actors)
  frames.push(record('sidewalk'))
  const interrupted = world.snapshot()
  world.advance(24,actors)
  frames.push(record('passage'))
  world.apply({ id:'access', part:'partition', seed:23 })
  world.apply({ id:'shop', part:'door-grocery', kind:'open', seed:24 })
  world.advance(12)
  frames.push(record('courtyard'))
  world.advance(90)
  frames.push(record('grocery'))
  const final = world.snapshot()
  return { world:data.revision, fingerprint, actions:final.events, actors, actorFromTick:18, actorUntilTick:54, interrupted, frames, final }
}
