import { pointInSector, sceneBounds, sectorHeight, usesOrchard, type SceneBounds } from './scene.ts'
import type { Draw3d } from '@automataframework/splat/browser'
import type { Vec3, World, WorldBlock } from '@portable-scene/player'

type Clock = Pick<World, 'tick' | 'transform' | 'machine'>
type Effect = Draw3d & { id: string }
type Roof = [number, number, number, number, number] // Min X,Z, max X,Z, top Y.
const clamp = (x: number) => Math.min(1, Math.max(0, x))

const sky = {
  Day: { background: 0x8fd3ff, haze: 0.009, ambient: 0.58, light: [-0.4, 0.65, -0.63] },
  Dusk: { background: 0xeaaded, haze: 0.014, ambient: 0.47, light: [0.6, 0.29, -0.74] },
  Night: { background: 0x16192c, haze: 0.013, ambient: 0.24, light: [0.35, 0.35, -0.87] },
  Rain: { background: 0x9babb2, haze: 0.022, ambient: 0.54, light: [-0.36, 0.68, -0.63] },
  Fog: { background: 0xc7dcd0, haze: 0.049, ambient: 0.62, light: [-0.46, 0.51, -0.69] },
}

export interface WeatherOptions {
  spillEnabled?: boolean
  sunOverride?: { azimuth?: number; elevation?: number; key?: number; fill?: number }
}

/** Short-lived dots drawn with normal world depth and fog. */
function dots(id: string, limit: number) {
  const positions = new Float32Array(limit * 3), normals = new Float32Array(limit * 3)
  const radii = new Float32Array(limit), colors = new Uint8Array(limit * 4)
  let n = 0
  function add(x: number, y: number, z: number, r: number, rgb: number, a = 255) {
    if (n >= limit) throw new Error('Exceeded ' + id + ' effect limit')
    positions[3 * n] = x
    positions[3 * n + 1] = y
    positions[3 * n + 2] = z
    normals[3 * n + 1] = 1
    radii[n] = r
    colors[4 * n] = rgb >>> 16
    colors[4 * n + 1] = (rgb >>> 8) & 255
    colors[4 * n + 2] = rgb & 255
    colors[4 * n + 3] = a
    n++
  }
  function finish(): Effect {
    return {
      id,
      unlit: true,
      positions: positions.subarray(0, 3 * n),
      normals: normals.subarray(0, 3 * n),
      radii: radii.subarray(0, n),
      colors: colors.subarray(0, 4 * n),
    }
  }
  return { add, finish }
}

function shelters(block: WorldBlock, world: Clock): Roof[] {
  const roofs: Roof[] = []
  for (const s of block.sectors) {
    if (s.kind === 'outside') continue
    const xs = s.loop.map(p => p[0]), zs = s.loop.map(p => p[1])
    const x = Math.min(...xs), X = Math.max(...xs), z = Math.min(...zs), Z = Math.max(...zs)
    if (s.kind === 'facade') {
      roofs.push([x, z, (x + X) / 2, Z, 9.27], [(x + X) / 2, z, X, Z, 6.27])
    } else if (s.kind === 'rail') roofs.push([x, z, X, Z, s.floor])
    else if (s.id === 'apartment' || s.id === 'laundry' || s.id === 'vestibule') {
      const top = s.id === 'laundry' ? 9.6 : s.ceiling + 3
      roofs.push([x, z, X, s.id === 'vestibule' ? 12 : Z, top])
    }
  }
  for (const p of block.pieces) {
    if (p.kind !== 'canopy' && p.id !== 'bus-stop') continue
    const t = world.transform(p.id)
    if (!t) continue
    const [x, , z, X, Y, Z] = p.bounds
    roofs.push([x + t[12], z + t[14], X + t[12], Z + t[14], Y + t[13]])
  }
  return roofs
}

function sectorCover(block: WorldBlock, world: Clock) {
  const roofs = block.sectors.filter(s => s.kind !== 'outside')
  const canopies = block.pieces.filter(p => p.kind === 'canopy' && world.transform(p.id))
  return (x: number, z: number) => {
    let h = -Infinity
    for (const s of roofs) {
      if (pointInSector(s, x, z)) h = Math.max(h, sectorHeight(s, x, z, s.kind !== 'rail'))
    }
    for (const p of canopies) {
      const b = p.bounds
      if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5]) h = Math.max(h, b[4])
    }
    return h
  }
}

function rain(tick: number, cover: (x: number, z: number) => number, bounds?: SceneBounds) {
  const [x0, y0, z0, x1, y1, z1] = bounds ?? [-17, 0, -8, 42, 13, 36]
  const height = y1 - y0
  const count = 3100, drops = dots('rain', count * 3)
  let state = 12851
  function unit() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  for (let i = 0; i < count; i++) {
    const x = x0 + (x1 - x0) * unit(), z = z0 + (!bounds && i < 1550 ? 12 : z1 - z0) * unit()
    const y = y1 - ((unit() * height + tick * (0.143 + unit() * 0.035)) % height)
    const surface = cover(x, z)
    if (y <= surface + 0.012) continue
    for (let j = 0; j < 3; j++) {
      drops.add(x, y + j * 0.044, z, 0.018, 0x8fd3ff, 163 - 33 * j)
    }
  }
  return drops.finish()
}

function signals(world: Clock, head: number, trackY: number, trackZ: number, block: WorldBlock) {
  const signal = dots('track-signal', 26), lamps = dots('train-lamps', 6)
  for (const dz of [-0.85, 0.85]) {
    lamps.add(head + 0.156, trackY + 1.36, trackZ + dz, 0.122, 0xfbff86)
    lamps.add(head + 0.165, trackY + 1.36, trackZ + dz, 0.23, 0xfbb954, 94)
    lamps.add(head + 0.18, trackY + 1.36, trackZ + dz, 0.38, 0xfbb954, 37)
  }
  const x = 9.5, z = trackZ + 1.83
  for (let i = 0; i < 20; i++) signal.add(x, trackY + 0.11 * i, z, i > 12 ? 0.183 : 0.068, 0x313638)
  const occupied = head >= x && head <= x + 20
  const rgb = occupied ? 0xe83b3b : 0x30e1b9
  for (const side of [-1, 1]) {
    const y = trackY + (occupied ? 2.04 : 1.69)
    signal.add(x + 0.14 * side, y, z, 0.118, rgb)
    signal.add(x + 0.16 * side, y, z, 0.25, rgb, 66)
  }
  const effects = [lamps.finish(), signal.finish()]
  const pivot = block.pieces.find(p => p.kind === 'washer')?.pivot
  if (pivot) {
    const lamp = dots('washer-light', 2)
    const rgb = world.machine('washer').light ? 0x30e1b9 : 0xfbb954
    lamp.add(pivot[0] + 0.25, pivot[1] + 0.575, pivot[2] - 0.115, 0.018, rgb)
    lamp.add(pivot[0] + 0.25, pivot[1] + 0.575, pivot[2] - 0.125, 0.038, rgb, 54)
    effects.push(lamp.finish())
  }
  return effects
}

/**
 * Read one committed host snapshot. No camera or streaming state enters
 * this calculation. Both textured BUILD surfaces and splat assemblies consume it.
 */
export function weather(block: WorldBlock, world: Clock, mode: string, options: WeatherOptions = {}) {
  if (!Object.hasOwn(sky, mode)) throw new Error('Unknown weather ' + mode)
  const baseView = sky[mode as keyof typeof sky]
  let lightVec = [...baseView.light]
  let ambient = baseView.ambient
  let keyGain = 1.35
  if (options.sunOverride) {
    const { azimuth, elevation, key, fill } = options.sunOverride
    if (azimuth !== undefined && elevation !== undefined) {
      const a = (azimuth * Math.PI) / 180
      const e = (elevation * Math.PI) / 180
      lightVec = [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)]
    }
    if (fill !== undefined) ambient = clamp(fill / 100)
    if (key !== undefined) keyGain = Math.max(0, key / 100) * 1.4
  }
  const view = { ...baseView, ambient, light: lightVec }
  const wet = mode === 'Rain'
  const dusk = mode === 'Dusk'
  const night = mode === 'Night'
  const darkSky = dusk || night
  const spillOn = options.spillEnabled ?? true

  const orchard = usesOrchard(block)
  if (!orchard) {
    const cover = sectorCover(block, world)
    return {
      orchard, trainX: 0, view, keyGain, wet, dusk: darkSky, spillOn,
      effects: wet ? [rain(world.tick, cover, sceneBounds(block))] : [],
      sheltered: ([x, y, z]: Vec3) => y < cover(x, z),
      shade: (_id: string, g: Draw3d) => g,
      pointTerm: (_x: number, _y: number, _z: number, role: string, _room = '') =>
        ({ strength: wet && role === 'outside' ? 0.79 : 1, warm: 0, cool: 0 }),
    }
  }

  const trainX = (world.tick / 12 + 28) % 84 - 28, head = trainX + 12
  const rail = block.sectors.find(s => s.kind === 'rail')!
  const trackY = rail.floor, trackZ = rail.loop.reduce((n, p) => n + p[1], 0) / rail.loop.length
  const roofs = shelters(block, world)
  roofs.push([head - 20, trackZ - 1.42, head, trackZ + 1.42, trackY + 3.55])
  function cover(x: number, z: number) {
    let h = 0
    for (const r of roofs) {
      if (x >= r[0] && z >= r[1] && x <= r[2] && z <= r[3]) h = Math.max(h, r[4])
    }
    return h
  }
  const effects = signals(world, head, trackY, trackZ, block)
  if (wet) effects.push(rain(world.tick, cover))

  const openings = block.portals.filter(p => p.from === 'sidewalk' && (p.kind === 'door' || p.kind === 'window'))
    .map(p => {
      const offset = p.piece ? world.transform(p.piece) : undefined
      return {
        room: p.to,
        x: Math.min(p.a[0], p.b[0]),
        X: Math.max(p.a[0], p.b[0]),
        z: p.a[1],
        y: p.bottom,
        Y: p.top,
        door: p.kind === 'door',
        slide: offset?.[12] ?? 0,
        broken: offset === null,
      }
    })
  const [sx, sy, sz] = view.light
  function trainShadow(x: number, y: number, z: number) {
    if (sy <= 0.05) return false
    const d = (trackZ - z) / sz
    if (d <= 0) return false
    const along = x + d * sx - head, h = y + d * sy - trackY
    return h > 0.54 && h < 3.55 && along >= -20 && along <= 0
  }
  function spill(x: number, z: number) {
    if (!spillOn) return 0
    let amount = 0
    for (const o of openings) {
      const d = o.z - z
      if (d < 0 || d > 2.8 || x < o.x - 0.6 || x > o.X + 0.6 || o.y > 2) continue
      const open = o.broken || (o.door && x >= o.x && x < o.x + o.slide)
      const side = Math.max(0, o.x - x, x - o.X)
      amount += clamp(1 - d / 2.8) * clamp(1 - side / 0.6) * (open ? 1 : 0.28)
    }
    return amount
  }

  function pointTerm(x: number, y: number, z: number, role: 'track' | 'outside' | 'inside' | 'shop' | 'other', room = '') {
    let strength = 1, warm = 0, cool = 0
    if (role === 'track') {
      const d = x - head
      if (d > 0 && d < 8 && Math.abs(z - trackZ) < 1 + d * 0.17) {
        warm = (1 - d / 8) * (night ? 175 : dusk ? 144 : 62)
      }
    } else if (role === 'outside') {
      const roof = cover(x, z)
      if (roof > y + 0.05) strength *= wet ? 0.94 : 0.82
      if (trainShadow(x, y, z)) strength *= wet ? 0.92 : 0.65
      if (z > -1.2 && z < 4.5 && y < 0.3) {
        warm += spill(x, z) * (night ? 132 : dusk ? 108 : wet ? 69 : 39)
      }
      if ((darkSky || wet) && x > 9 && x < 16 && y < 3.5) {
        const falloff = (x - 12.75) ** 2 * 0.22 + (z + 1.9) ** 2 * (wet ? 0.081 : 0.21)
        warm += clamp(1 - falloff) * (night ? 160 : wet ? 93 : 136)
      }
      if (wet && roof <= y + 0.05) {
        strength *= 0.79
        const ripple = Math.sin(x * 1.63 + Math.sin(z * 3.2)) + 0.45 * Math.sin(z * 5.8)
        cool = clamp(ripple - 0.3) * 57
      }
    } else if (role === 'inside') {
      const windows = openings.filter(o => o.room === room)
      for (const o of windows) {
        if (Math.abs(sz) < 1e-4) continue
        const d = (o.z - z) / sz
        const u = x + d * sx, h = y + d * sy
        if (d < 0 || u < o.x || u > o.X || h < o.y || h > o.Y) continue
        const inset = 0.16
        const ex = clamp(Math.min(u - o.x, o.X - u) / inset)
        const ey = clamp(Math.min(h - o.y, o.Y - h) / inset)
        const edge = ex * ex * (3 - 2 * ex) * (ey * ey * (3 - 2 * ey))
        if (!trainShadow(x, y, z)) warm += (wet ? 12 : night ? 8 : 50) * (o.broken ? 1 : 0.77) * edge
        else strength *= 1 - 0.19 * edge
        break
      }
      if (spillOn) {
        const lampX = room === 'laundry' ? 4 : -8
        const dx = x - (lampX + 3 * Math.round((x - lampX) / 3))
        warm += clamp(1 - dx * dx * 0.22 - (z - 8.8) ** 2 * 0.14) * (night ? 84 : dusk ? 56 : 16)
      }
    } else if (role === 'shop') {
      if (trainShadow(x, y, z)) strength *= 0.76
    }
    return { strength, warm, cool }
  }

  function shade(id: string, g: Draw3d): Draw3d {
    const track = id === 'rail', walk = id === 'floor-sidewalk', street = id === 'floor-street'
    const outside = walk || street
    const room = id.startsWith('floor-') ? id.slice(6) : ''
    const inside = room === 'grocery' || room === 'laundry' || room === 'apartment'
    const shop = id === 'face-laundry' || id === 'face-grocery'
    if (!track && !outside && !inside && !shop) return g
    const role = track ? 'track' : outside ? 'outside' : inside ? 'inside' : 'shop'
    const colors = g.colors.slice(), p = g.positions
    for (let i = 0; i < g.radii.length; i++) {
      const j = i * 3, q = i * 4, x = p[j]!, y = p[j + 1]!, z = p[j + 2]!
      let { strength, warm, cool } = pointTerm(x, y, z, role, room)
      if (shop && colors[q]! + colors[q + 1]! + colors[q + 2]! > 544 && y > 2.54) {
        warm = night ? 92 : dusk ? 72 : wet ? 35 : 0
        strength = night ? 1.65 : dusk ? 1.45 : 1
      }
      colors[q] = Math.min(255, colors[q]! * strength + warm + cool * 0.58)
      colors[q + 1] = Math.min(255, colors[q + 1]! * strength + warm * 0.7 + cool * 0.86)
      colors[q + 2] = Math.min(255, colors[q + 2]! * strength + warm * 0.23 + cool)
    }
    return { ...g, colors }
  }

  return {
    orchard,
    trainX,
    view,
    keyGain,
    wet,
    dusk: darkSky,
    spillOn,
    shade,
    pointTerm,
    effects,
    sheltered: ([x, y, z]: Vec3) => y < cover(x, z),
  }
}
