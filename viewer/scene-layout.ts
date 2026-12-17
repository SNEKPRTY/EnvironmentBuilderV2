import type { WorldBlock, Vec3 } from '@portable-scene/player'
import { pointInSector, sceneBounds, sectorAnchor, sectorHeight, startSector } from '../src/scene.ts'
import type { ViewerCamera } from './shared.ts'

export const displayName = (id: string) => id.replace(/[-_]/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase())

export function sectorCamera(block: WorldBlock, s: WorldBlock['sectors'][number]): ViewerCamera {
  const center = sectorAnchor(s)
  const links = block.portals.filter(p => p.from === s.id || p.to === s.id)
  const focus = links.find(p => p.kind === 'open' || p.kind === 'door') ?? links[0]
  const tx = focus ? (focus.a[0] + focus.b[0]) / 2 : center.x + center.width * 0.24
  const tz = focus ? (focus.a[1] + focus.b[1]) / 2 : center.z - center.depth * 0.45
  const len = Math.hypot(tx - center.x, tz - center.z) || 1
  let step = 0.28 * Math.min(center.depth, center.width)
  let x = center.x, z = center.z
  // The far edge of a diagonal or concave room may cut across this span.
  while (step > 1e-4) {
    x = center.x - step * (tx - center.x) / len
    z = center.z - step * (tz - center.z) / len
    if (pointInSector(s, x, z)) break
    step /= 2
    x = center.x
    z = center.z
  }
  const floor = sectorHeight(s, x, z)
  const height = Math.min(1.62, (sectorHeight(s, x, z, true) - floor) * 0.8)
  return {
    id: s.id, label: displayName(s.id),
    eye: [x, floor + height, z],
    target: [tx, center.floor + height * 0.71, tz],
    fov: 1.05,
  }
}

/** Scene-local framing and map projection. All coordinates remain in world metres. */
export function sectorLayout(block: WorldBlock) {
  const start = startSector(block)
  const anchor = sectorAnchor(start)
  const [x, y, z, X, Y, Z] = sceneBounds(block)
  const cx = (x + X) / 2, cz = (z + Z) / 2
  const scale = Math.min(55 / (X - x), 40 / (Z - z))
  const extent = Math.max(X - x, Z - z, Y - y)
  const project = ([u, v]: number[]): [number, number] => [29.5 + (cx - u) * scale, 22 + (cz - v) * scale]
  const main = sectorCamera(block, start)
  const walk: ViewerCamera = { ...main, label: 'Walk' }
  const overview: ViewerCamera = {
    id: start.id, label: 'Overview', eye: [cx - 0.42 * extent, Y + 0.66 * extent, cz - 0.65 * extent],
    target: [cx, y, cz], fov: 0.93,
  }
  const cameras = [
    main,
    ...block.sectors.filter(s => s.walkable && s !== start).slice(0, 8).map(s => sectorCamera(block, s)),
    overview, walk,
  ]
  const actorPosition = (i: number, count: number): Vec3 => {
    const spacing = Math.min(1.25, anchor.width / Math.max(1, count))
    const px = anchor.x + (i - (count - 1) / 2) * spacing
    return [px, sectorHeight(start, px, anchor.z), anchor.z]
  }
  return { cameras, project, start, actorPosition }
}
