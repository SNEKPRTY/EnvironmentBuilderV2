import type { Vec3, World } from '@portable-scene/player'

export const eyeHeight = 1.62

export function walkActor([x,y,z]:Vec3) {
  return {id:'visitor',position:[x,y-eyeHeight,z] as Vec3,radius:0.27,height:1.8}
}

export function advanceInspector(world:World, eye?:Vec3) {
  return world.advance(1,eye ? [walkActor(eye)] : [])
}
