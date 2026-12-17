import type { WorldBlock } from '@portable-scene/player'
import type { Sector } from './sectors.ts'

type SceneSector = WorldBlock['sectors'][number]
export type ScenePreset = 'orchard' | 'sectors'

// Previously exported Orchard worlds predate the preset field. New plans
// always carry an explicit preset, including plans that reuse an example ID.
export function usesOrchard(block: { id: string; preset?: ScenePreset }): boolean {
  return block.preset === 'orchard' || (block.preset === undefined && block.id === 'orchard-block')
}

export function isRoom(kind: string): boolean {
  return kind === 'interior' || kind === 'step'
}

export function sectorLayer(s: SceneSector, orchard: boolean): number {
  const layer = (s as Sector).layer
  if (layer !== undefined) return layer
  if (!orchard) return 0
  if (s.kind === 'rail') return 2
  return s.floor >= 3 || s.id === 'apartment' || s.id === 'landing' ? 1 : 0
}

export function sectorHeight(s: SceneSector, x: number, z: number, top = false): number {
  const slope = top ? (s as Sector).ceilingSlope : s.slope
  return (top ? s.ceiling : s.floor) + (slope ? slope[0] * (x - s.loop[0][0]) + slope[1] * (z - s.loop[0][1]) : 0)
}

function pointInLoop(loop: readonly (readonly [number, number])[], x: number, z: number): boolean {
  let odd = false
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]!
    const b = loop[j]!
    if ((a[1] > z) !== (b[1] > z) && x < a[0] + ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1])) {
      odd = !odd
    }
  }
  return odd
}

export function pointInSector(s: SceneSector, x: number, z: number): boolean {
  if (!pointInLoop(s.loop, x, z)) return false
  if (s.holes) {
    for (let i = 0; i < s.holes.length; i++) {
      if (pointInLoop(s.holes[i]!, x, z)) return false
    }
  }
  return true
}

// Find an interior span without assuming the polygon centroid lies in the
// room. Horizontal cuts between vertex heights avoid grazing a corner.
export function sectorAnchor(s: SceneSector) {
  const loops = [s.loop, ...s.holes ?? []]
  const levels = [...new Set(loops.flat().map(p => p[1]))].sort((a, b) => a - b)
  let x = 0, z = 0, width = 0, depth = 0, best = -1
  for (let i = 1; i < levels.length; i++) {
    const dz = levels[i] - levels[i - 1]
    const mid = levels[i - 1] + dz / 2
    const cuts: number[] = []
    for (const loop of loops) {
      for (let j = 0; j < loop.length; j++) {
        const a = loop[j], b = loop[(j + 1) % loop.length]
        if ((a[1] > mid) !== (b[1] > mid)) cuts.push(a[0] + (b[0] - a[0]) * (mid - a[1]) / (b[1] - a[1]))
      }
    }
    cuts.sort((a, b) => a - b)
    for (let k = 1; k < cuts.length; k += 2) {
      const span = cuts[k] - cuts[k - 1]
      if (span * dz <= best) continue
      best = span * dz
      x = cuts[k - 1] + span / 2
      z = mid
      width = span
      depth = dz
    }
  }
  if (best <= 0) throw Error('No interior span for sector ' + s.id)
  return { x, z, width, depth, floor: sectorHeight(s, x, z), ceiling: sectorHeight(s, x, z, true) }
}

export function startSector(block: WorldBlock) {
  const routes = (block as WorldBlock & { routes?: Record<string, string[]> }).routes
  const start = routes && Object.values(routes).find(path => path.length === 1)?.[0]
  return block.sectors.find(s => s.id === start) ?? block.sectors.find(s => s.walkable) ?? block.sectors[0]
}

export type SceneBounds = [number, number, number, number, number, number]
export function sceneBounds(block: WorldBlock): SceneBounds {
  const b: SceneBounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (const s of block.sectors) {
    for (const [x, z] of s.loop) {
      b[0] = Math.min(b[0], x)
      b[1] = Math.min(b[1], sectorHeight(s, x, z))
      b[2] = Math.min(b[2], z)
      b[3] = Math.max(b[3], x)
      b[4] = Math.max(b[4], sectorHeight(s, x, z, true))
      b[5] = Math.max(b[5], z)
    }
  }
  for (const p of block.pieces) {
    for (let i = 0; i < 3; i++) {
      b[i] = Math.min(b[i], p.bounds[i])
      b[i + 3] = Math.max(b[i + 3], p.bounds[i + 3])
    }
  }
  return b
}

/** Pieces that need a live transform, and the continuously moving subset. */
export function sceneMotion(block: WorldBlock) {
  const moving = new Set<string>()
  const changing = new Set<string>()
  if (usesOrchard(block)) moving.add('train')
  for (const p of block.pieces) {
    if (p.kind === 'solid') continue
    if (p.kind === 'door') {
      moving.add(p.id)
      moving.add(p.id + '-l')
      moving.add(p.id + '-r')
    } else if (p.kind === 'washer') moving.add(p.id)
    else changing.add(p.id)
  }
  return { moving, dynamic: new Set([...moving, ...changing]) }
}
