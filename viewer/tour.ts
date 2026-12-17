import type { Vec3 } from '@portable-scene/player'

export type CastMode = 'off' | 'sidewalk' | 'tour'

export interface TourSample {
  position: Vec3
  yaw: number
  speed: number
  phase: number
  lookAt: Vec3
  sectorHint: string
}

// Deterministic Queens block walk waypoints:
// Elevated rail sidewalk -> corner grocery doorway & interior -> stairwell up -> apartment window -> laundromat.
const TOUR_WAYPOINTS: { pos: [number, number]; sector: string; pause?: number }[] = [
  { pos: [-7.2, 1.4], sector: 'sidewalk' },
  { pos: [-4.6, 2.3], sector: 'sidewalk' },
  { pos: [-3.0, 3.1], sector: 'sidewalk' },
  { pos: [-3.0, 5.4], sector: 'grocery' },
  { pos: [-4.8, 7.6], sector: 'grocery', pause: 45 },
  { pos: [-3.0, 5.4], sector: 'grocery' },
  { pos: [-3.0, 2.8], sector: 'sidewalk' },
  { pos: [1.0, 3.1], sector: 'sidewalk' },
  { pos: [1.0, 4.3], sector: 'vestibule' },
  { pos: [1.0, 10.6], sector: 'landing' },
  { pos: [-4.2, 8.2], sector: 'apartment', pause: 55 },
  { pos: [1.0, 10.6], sector: 'landing' },
  { pos: [1.0, 3.0], sector: 'sidewalk' },
  { pos: [6.0, 3.0], sector: 'sidewalk' },
  { pos: [6.0, 6.2], sector: 'laundry', pause: 45 },
  { pos: [6.0, 2.6], sector: 'sidewalk' },
  { pos: [13.5, 2.5], sector: 'sidewalk' },
  { pos: [-7.2, 1.4], sector: 'sidewalk' },
]

interface Segment {
  from: [number, number]
  to: [number, number]
  t0: number
  t1: number
  sector: string
  walking: boolean
}

function buildSegments() {
  const segs: Segment[] = []
  let tick = 0
  const walkSpeed = 1.45 / 60 // metres per 60 Hz tick
  for (let i = 0; i < TOUR_WAYPOINTS.length - 1; i++) {
    const a = TOUR_WAYPOINTS[i]!
    const b = TOUR_WAYPOINTS[i + 1]!
    const dist = Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1])
    const dur = Math.max(12, Math.round(dist / walkSpeed))
    segs.push({ from: a.pos, to: b.pos, t0: tick, t1: tick + dur, sector: b.sector, walking: true })
    tick += dur
    if (b.pause) {
      segs.push({ from: b.pos, to: b.pos, t0: tick, t1: tick + b.pause, sector: b.sector, walking: false })
      tick += b.pause
    }
  }
  return { segs, totalTicks: tick }
}

const TOUR = buildSegments()
export const TOUR_CYCLE_TICKS = TOUR.totalTicks

export function sampleWalkTour(
  tick: number,
  groundAt: (x: number, yHint: number, z: number) => number,
): TourSample {
  const cyc = ((tick % TOUR.totalTicks) + TOUR.totalTicks) % TOUR.totalTicks
  const seg = TOUR.segs.find(s => cyc >= s.t0 && cyc < s.t1) ?? TOUR.segs[0]!
  const u = seg.t1 > seg.t0 ? (cyc - seg.t0) / (seg.t1 - seg.t0) : 0
  const x = seg.from[0] + (seg.to[0] - seg.from[0]) * u
  const z = seg.from[1] + (seg.to[1] - seg.from[1]) * u
  const yHint = seg.sector === 'apartment' || seg.sector === 'landing' ? 4.2 : 1.4
  const y = groundAt(x, yHint, z)
  const dx = seg.to[0] - seg.from[0]
  const dz = seg.to[1] - seg.from[1]
  const yaw = Math.hypot(dx, dz) > 1e-4 ? Math.atan2(dx, dz) : -2.6
  const phase = (cyc / 60) * 1.45
  return {
    position: [x, y, z],
    yaw,
    speed: seg.walking ? 1.45 : 0,
    phase,
    lookAt: [x + Math.sin(yaw) * 2.5, y + 1.54, z + Math.cos(yaw) * 2.5],
    sectorHint: seg.sector,
  }
}
