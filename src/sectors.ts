import type { ScenePreset } from './scene.ts'
import { createHash } from 'node:crypto'

export type Point = [number, number] // X, Z, metres
export type Bounds = [number, number, number, number, number, number]
export interface SurfaceStyle {
  material: string
  tint?: number
  scale?: number
  panU?: number
  panV?: number
  peg?: 'top' | 'bottom'
  condition?: 'pristine' | 'weathered' | 'worn'
  atlas?: 'residual' | 'rgb'
  signKey?: string
  emissive?: number
  masked?: boolean
  opacity?: number
}
export interface SectorEffector {
  kind: 'train_track' | 'wash_cycle' | 'door_slide' | 'light_spill' | 'lamp_flicker' | 'shelter_roof' | 'breakable_bay'
  target?: string
  params?: Record<string, number | string>
}
export interface SectorLight {
  /** X/Z from loop[0], Y above the local floor, in metres. */
  offset: [number, number, number]
  color: number
  radius: number
  intensity: number
  coneDown?: number
}
export interface Sector {
  lights?: SectorLight[]
  id: string
  region: string
  kind: string
  loop: Point[]
  holes?: Point[][]
  floor: number
  slope?: Point
  ceiling: number
  ceilingSlope?: Point
  material: string
  walkable: boolean
  layer?: number
  floorSurface?: SurfaceStyle
  ceilingSurface?: SurfaceStyle
  wallSurface?: SurfaceStyle
  effectors?: SectorEffector[]
}
interface Span { id: string, a: Point, b: Point }
interface Opening extends Span {
  from: string
  to: string
  kind: 'open' | 'step' | 'door' | 'window' | 'partition'
  sill?: number
  height?: number
  piece?: string
  upperSurface?: SurfaceStyle
  lowerSurface?: SurfaceStyle
  midSurface?: SurfaceStyle
  masked?: boolean
}
export interface Portal extends Opening { bottom: number, top: number }
export interface Wall extends Span {
  sector: string
  portal?: string
  above?: string[]
  surface?: SurfaceStyle
  upperSurface?: SurfaceStyle
  lowerSurface?: SurfaceStyle
  midSurface?: SurfaceStyle
  segmentIndex?: number
  layer?: number
}
export interface Piece {
  id: string
  region: string
  bounds: Bounds
  kind: 'solid' | 'door' | 'panel' | 'partition' | 'support' | 'canopy' | 'washer'
  material: string
  support?: string
  pivot?: [number, number, number]
  cells?: Bounds[]
}
export interface Plan {
  preset?: ScenePreset
  version: '1.0'
  id: string
  seed: number
  start: string
  required: string[]
  backdrops?: Region[]
  sectors: Sector[]
  portals: Opening[]
  pieces: Piece[]
}
export interface Region { id: string, bounds: Bounds, dependencies: string[] }
export interface Block {
  preset?: ScenePreset
  id: string
  version: '1.0'
  seed: number
  revision: string
  sectors: Sector[]
  portals: Portal[]
  pieces: Piece[]
  walls: Wall[]
  regions: Region[]
  routes: Record<string, string[]>
}

const eps = 1e-7
const valid = (id: string) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)
const dist = (p: Point, q: Point) => Math.hypot(q[0] - p[0], q[1] - p[1])
const cross = (p: Point,q: Point,r: Point) => (q[0]-p[0])*(r[1]-p[1]) - (q[1]-p[1])*(r[0]-p[0])
const on = (p: Point, a: Point, b: Point) =>
  Math.abs(cross(a,b,p)) <= eps && dist(a,p) + dist(p,b) <= dist(a,b) + eps
const spans = (loop: Point[]) => loop.map((a,i) => ({ a, b: loop[(i+1)%loop.length] }))
function intersects(a: Point,b: Point,c: Point,d: Point) {
  return on(a,c,d) || on(b,c,d) || on(c,a,b) || on(d,a,b) ||
    (cross(a,b,c)*cross(a,b,d)<0 && cross(c,d,a)*cross(c,d,b)<0)
}
function inside(loop: Point[], p: Point) {
  let odd = false
  for (const {a,b} of spans(loop)) {
    if (on(p,a,b)) return false
    if ((a[1]>p[1]) !== (b[1]>p[1]) && p[0] < a[0]+(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])) odd = !odd
  }
  return odd
}
function floor(s: Sector, [x,z]: Point) {
  return s.floor + (s.slope ? s.slope[0]*(x-s.loop[0][0]) + s.slope[1]*(z-s.loop[0][1]) : 0)
}
const VALID_MATERIALS = new Set([
  'brick', 'concrete', 'asphalt', 'stucco', 'tile', 'wood', 'timber', 'plaster', 'steel', 'shutter', 'canvas', 'glass', 'fabric',
])
const VALID_SIGN_KEYS = new Set(['sign-grocery', 'sign-laundry', 'sign-shops', 'sign-posters'])
const VALID_EFFECTORS = new Set([
  'train_track', 'wash_cycle', 'door_slide', 'light_spill', 'lamp_flicker', 'shelter_roof', 'breakable_bay',
])

function checkSurfaceStyle(owner: string, style?: SurfaceStyle) {
  if (!style) return
  if (!VALID_MATERIALS.has(style.material)) throw new Error(owner + ' unknown surface material ' + style.material)
  if (style.scale !== undefined && (!Number.isFinite(style.scale) || style.scale < 0.1 || style.scale > 4)) {
    throw new Error(owner + ' surface scale must be between 0.1 and 4')
  }
  if (style.opacity !== undefined && (!Number.isFinite(style.opacity) || style.opacity <= 0 || style.opacity > 1)) {
    throw new Error(owner + ' surface opacity must be in (0, 1]')
  }
  for (const [k, v] of [['panU', style.panU], ['panV', style.panV], ['emissive', style.emissive], ['tint', style.tint]] as const) {
    if (v !== undefined && !Number.isFinite(v)) throw new Error(owner + ' invalid surface ' + k)
  }
  if (style.peg !== undefined && style.peg !== 'top' && style.peg !== 'bottom') {
    throw new Error(owner + ' invalid surface peg ' + String(style.peg))
  }
  if (style.condition !== undefined && !['pristine', 'weathered', 'worn'].includes(style.condition)) {
    throw new Error(owner + ' invalid surface condition ' + String(style.condition))
  }
  if (style.atlas !== undefined && style.atlas !== 'residual' && style.atlas !== 'rgb') {
    throw new Error(owner + ' invalid surface atlas ' + String(style.atlas))
  }
  if (style.signKey !== undefined && !VALID_SIGN_KEYS.has(style.signKey)) {
    throw new Error(owner + ' unknown signKey ' + style.signKey)
  }
}

function checkGeometry(s: Sector) {
  if (!VALID_MATERIALS.has(s.material)) throw new Error(s.id + ' unknown sector material ' + s.material)
  checkSurfaceStyle(s.id, s.floorSurface)
  checkSurfaceStyle(s.id, s.ceilingSurface)
  checkSurfaceStyle(s.id, s.wallSurface)
  if (s.lights !== undefined) {
    if (!Array.isArray(s.lights)) throw new Error(s.id + ' lights must be an array')
    for (const light of s.lights) {
      if (!light || !Array.isArray(light.offset) || light.offset.length !== 3 || !light.offset.every(Number.isFinite) ||
          !Number.isInteger(light.color) || light.color < 0 || light.color > 0xffffff ||
          !Number.isFinite(light.radius) || light.radius <= 0 || !Number.isFinite(light.intensity) || light.intensity < 0 ||
          (light.coneDown !== undefined && (!Number.isFinite(light.coneDown) || light.coneDown < 0 || light.coneDown > 1))) {
        throw new Error(s.id + ' invalid light offset, color, radius, intensity or coneDown')
      }
    }
  }
  if (s.effectors) {
    for (const eff of s.effectors) {
      if (!VALID_EFFECTORS.has(eff.kind)) throw new Error(s.id + ' unknown effector ' + eff.kind)
    }
  }
  const loops = [s.loop, ...s.holes ?? []]
  const segments = loops.flatMap((loop, j) => {
    if (loop.length < 3 || loop.some(p => p.length !== 2 || !p.every(Number.isFinite))) {
      throw new Error(s.id + ' needs at least three finite XZ vertices')
    }
    const edges = spans(loop)
    const area = edges.reduce((sum,{a,b}) => sum + cross([0,0],a,b),0)
    if ((j ? -area : area) <= eps || edges.some(({a,b}) => dist(a,b)<eps)) {
      throw new Error(s.id + ' check winding, repeated vertices or zero area')
    }
    if (j && (!inside(s.loop, loop[0]) || loops.slice(1,j).some(h => inside(h,loop[0]) || inside(loop,h[0])))) {
      throw new Error(s.id + ' move holes inside the outer loop without overlap')
    }
    for (const p of loop) {
      const y = floor(s,p)
      if (!Number.isFinite(y) || !Number.isFinite(s.ceiling) || s.ceiling-y < 2) {
        throw new Error(s.id + ' raise ceiling above floor ' + y + ' by at least 2 m')
      }
    }
    return edges
  })
  segments.forEach(({a,b},i) => {
    for (const {a:c,b:d} of segments.slice(i+1)) {
      if (b === c || a === d) continue
      if (intersects(a,b,c,d)) throw new Error(s.id + ' remove self-intersection at edge ' + i)
    }
  })
}

function checkOverlaps(sectors: Sector[]) {
  const footprints = sectors.map(s => {
    const xs = s.loop.map(p => p[0]), zs = s.loop.map(p => p[1])
    const edges = [s.loop,...s.holes ?? []].flatMap(spans)
    // Move inside by 0.01 mm to distinguish coincident floors from an
    // adjacent floor sharing the same undirected edge.
    const probes = edges.map(({a,b}): Point => {
      const k = 1e-5/dist(a,b)
      return [(a[0]+b[0])/2-(b[1]-a[1])*k,(a[1]+b[1])/2+(b[0]-a[0])*k]
    })
    return { edges, probes, sector:s, min:[Math.min(...xs),Math.min(...zs),Math.min(...s.loop.map(p => floor(s,p)))],
      max:[Math.max(...xs),Math.max(...zs),s.ceiling] }
  })
  const contains = (s: Sector, p: Point) => inside(s.loop,p) && !s.holes?.some(h => inside(h,p))
  for (const [i,a] of footprints.entries()) {
    for (const b of footprints.slice(i+1)) {
      if (a.max.some((max,k) => max <= b.min[k]+eps || b.max[k] <= a.min[k]+eps)) continue
      if (a.probes.some(p => contains(b.sector,p)) || b.probes.some(p => contains(a.sector,p)) ||
        a.edges.some(p => b.edges.some(q => cross(p.a,p.b,q.a)*cross(p.a,p.b,q.b)<-eps && cross(q.a,q.b,p.a)*cross(q.a,q.b,p.b)<-eps))) {
        throw new Error(a.sector.id + ' overlaps ' + b.sector.id + ', separate their footprints or elevations')
      }
    }
  }
}

function ordered<T extends { id:string }>(table: T[]) {
  const seen = new Set<string>()
  for (const item of table) {
    if (!valid(item.id) || seen.has(item.id)) throw new Error('Invalid or duplicate id ' + item.id)
    seen.add(item.id)
  }
  return table.sort((a,b) => a.id < b.id ? -1 : 1)
}

// The portable player moves an axis-aligned door 0.85 m along +X. Validate
// both the closed slab and its swept volume before publishing the route.
function checkPart(link: Portal, source: Sector, target: Sector, parts: Map<string,Piece>) {
  const { a, b, kind, piece, bottom, top } = link
  if (piece === undefined) {
    if (kind === 'door' || kind === 'partition') throw new Error(link.id + ' requires a linked ' + kind)
    return
  }
  const part = parts.get(piece)
  const name = link.id + ' part ' + piece
  if (!part) throw new Error(name + ' is missing')
  const expected = kind === 'window' ? 'panel' : kind
  if (part.kind !== expected || (part.region !== source.region && part.region !== target.region)) {
    throw new Error(name + ' needs a matching ' + expected + ' in an adjoining region')
  }
  const [x,y,z,X,Y,Z] = part.bounds
  const near = (u:number,v:number) => Math.abs(u-v)<=eps
  const alongX = near(a[1],b[1]) && near(z+Z,2*a[1]) && near(x,Math.min(a[0],b[0])) && near(X,Math.max(a[0],b[0]))
  const alongZ = near(a[0],b[0]) && near(x+X,2*a[0]) && near(z,Math.min(a[1],b[1])) && near(Z,Math.max(a[1],b[1]))
  if (!(alongX || alongZ) || !near(y,bottom) || !near(Y,top)) {
    throw new Error(name + ' must match the opening span, wall plane and height')
  }
  if (kind !== 'door') return
  const end = X+0.85
  if (!alongX || ![source,target].every(s => spans(s.loop).some(edge =>
    on(a,edge.a,edge.b) && on(b,edge.a,edge.b) && on([end,a[1]],edge.a,edge.b)))) {
    throw new Error(name + ' needs 0.85 m sliding clearance along the shared +X wall')
  }
  for (const other of parts.values()) {
    if (other===part) continue
    const [u,v,w,U,V,W] = other.bounds
    if (u<end-eps && U>x+eps && v<Y-eps && V>y+eps && w<Z-eps && W>z+eps) {
      throw new Error(name + ' slide is blocked by ' + other.id)
    }
  }
}

function makePortal(link: Opening, sectors: Map<string,Sector>, parts: Map<string,Piece>): Portal {
  const {a,b,from,to,kind} = link
  const fail = (message: string): never => { throw new Error(link.id + ' ' + from + ' to ' + to + ' ' + message) }
  const source = sectors.get(from) ?? fail('missing source')
  const target = sectors.get(to) ?? fail('missing target')
  if (from === to || !a || !b || !(dist(a,b) >= 0.8)) fail('provide distinct sectors and 0.8 m minimum width')
  for (const s of [source,target]) {
    if (!spans(s.loop).some(edge => on(a,edge.a,edge.b) && on(b,edge.a,edge.b))) fail('align endpoints to a shared wall')
  }
  const heights = [floor(source,a),floor(source,b),floor(target,a),floor(target,b)]
  const bottom = Math.max(...heights) + (link.sill ?? 0)
  const lintel = Math.min(source.ceiling,target.ceiling)
  const top = link.height === undefined ? lintel : bottom + link.height
  if (!(top > bottom && top <= lintel+eps)) fail('opening must fit below ceiling ' + lintel)
  if (kind !== 'window' && (top-bottom < 2-eps || bottom-Math.min(...heights) > 0.22+eps)) {
    fail('adjust step to 0.22 m or less and head clearance to at least 2 m')
  }
  checkSurfaceStyle(link.id, link.upperSurface)
  checkSurfaceStyle(link.id, link.lowerSurface)
  checkSurfaceStyle(link.id, link.midSurface)
  const portal = { ...link, bottom, top }
  checkPart(portal,source,target,parts)
  return portal
}

// Split at adjacent sectors and opening ends, retaining a directed wall in
// each owner. A portal is stored once and referenced from both directions.
function wallsFor(sectors: Sector[], portals: Portal[]) {
  const cuts = [...sectors.flatMap(s => s.loop), ...portals.flatMap(p => [p.a,p.b])]
  const walls: Wall[] = []
  for (const s of sectors) {
    const openings = portals.filter(p => p.from === s.id || p.to === s.id)
    const edges = [s.loop, ...s.holes ?? []].flatMap(spans)
    edges.forEach(({a,b},i) => {
      const points = [a,b,...cuts.filter(p => on(p,a,b))].sort((p,q) => dist(a,p)-dist(a,q))
      let part = 0
      for (let j=1; j<points.length; j++) {
        const p = points[j-1], q = points[j]
        if (dist(p,q) < eps) continue
        const links = openings.filter(l => on(p,l.a,l.b) && on(q,l.a,l.b)).sort((a,b) => a.bottom-b.bottom)
        if (links.some((link,i) => i>0 && link.bottom<links[i-1].top)) {
          throw new Error(s.id + ' separate overlapping openings near ' + links[0].id)
        }
        const wall: Wall = {id:s.id+'-w'+i+'-'+part++, sector:s.id, a:p, b:q}
        if (s.layer !== undefined) wall.layer = s.layer
        wall.segmentIndex = i
        if (s.wallSurface) wall.surface = s.wallSurface
        if (links.length) {
          wall.portal = links[0].id
          if (links[0].upperSurface) wall.upperSurface = links[0].upperSurface
          if (links[0].lowerSurface) wall.lowerSurface = links[0].lowerSurface
          if (links[0].midSurface) wall.midSurface = links[0].midSurface
        }
        if (links.length>1) wall.above = links.slice(1).map(link=>link.id)
        walls.push(wall)
      }
    })
  }
  return walls
}

function paths(plan: Plan, portals: Portal[]) {
  const walkable = new Set(plan.sectors.filter(s => s.walkable).map(s => s.id))
  if (!walkable.has(plan.start)) throw new Error('Choose a walkable start ' + plan.start)
  const routes = new Map([[plan.start,[plan.start]]])
  for (const [id,path] of routes) {
    for (const p of portals) {
      if (p.kind === 'partition' || p.kind === 'window') continue
      const next = p.from === id ? p.to : p.to === id ? p.from : ''
      if (walkable.has(next) && !routes.has(next)) routes.set(next,[...path,next])
    }
  }
  for (const id of plan.required) if (!routes.has(id)) throw new Error(id + ' unreachable, add a connected opening')
  return Object.fromEntries(routes)
}

function regionsFor(sectors: Sector[], pieces: Piece[]) {
  const regions = new Map<string,Region>()
  for (const s of sectors) {
    if (!valid(s.region)) throw new Error(s.id + ' needs a valid region')
    const r = regions.get(s.region) ?? {id:s.region, bounds:[Infinity,Infinity,Infinity,-Infinity,15,-Infinity] as Bounds, dependencies:[]}
    const b = r.bounds
    for (const [x,z] of s.loop) {
      b[0] = Math.min(b[0],x-1.5)
      b[1] = Math.min(b[1],floor(s,[x,z])-0.5)
      b[2] = Math.min(b[2],z-1.5)
      b[3] = Math.max(b[3],x+1.5)
      b[4] = Math.max(b[4],s.ceiling)
      b[5] = Math.max(b[5],z+1.5)
    }
    regions.set(r.id,r)
  }
  for (const p of pieces) {
    const r = regions.get(p.region)
    if (!r) throw new Error(p.id + ' has missing region ' + p.region)
    const b = p.bounds
    if (b.length!==6 || !b.every(Number.isFinite) || b.slice(0,3).some((n,k)=>n>=b[k+3])) throw new Error(p.id + ' requires positive bounds')
    for (let i=0; i<3; i++) {
      r.bounds[i] = Math.min(r.bounds[i],b[i])
      r.bounds[i+3] = Math.max(r.bounds[i+3],b[i+3])
    }
    if (p.support) {
      const support = pieces.find(v => v.id === p.support)
      if (support?.kind !== 'support') throw new Error(p.id + ' requires a valid support ' + p.support)
      if (r.id !== support.region && !r.dependencies.includes(support.region)) r.dependencies.push(support.region)
      r.bounds[1] = Math.min(0,r.bounds[1])
    }
  }
  return ordered([...regions.values()])
}

// A bounded jittered grid of closed boxes. Each part uses an independent
// keyed sequence, so another shop's insertion cannot reseed this pane.
function partition(piece: Piece, seed: number) {
  const [x,y,z,X,Y,Z] = piece.bounds
  const rand = (key: string) => createHash('sha256').update([seed,piece.id,key].join('/')).digest().readUInt32LE(0)/2**32
  const xs = [x, ...[1,2,3].map(k => x + (X-x)*(k+0.4*(rand('x'+k)-0.5))/4), X]
  const ys = [y, ...[1,2].map(k => y + (Y-y)*(k+0.3*(rand('y'+k)-0.5))/3), Y]
  const cells: Bounds[] = []
  for (let i=0; i<4; i++) for (let j=0; j<3; j++) cells.push([xs[i],ys[j],z,xs[i+1],ys[j+1],Z])
  return cells
}

export function compileBlock(source: Plan): Block {
  const plan = structuredClone(source)
  if (plan.version !== '1.0' || !valid(plan.id) || !Number.isSafeInteger(plan.seed)) throw new Error('Invalid plan id, version or seed')
  const sectors = ordered(plan.sectors)
  for (const s of sectors) checkGeometry(s)
  checkOverlaps(sectors)
  const pieces = ordered(plan.pieces)
  for (const r of plan.backdrops ?? []) {
    if (!r.bounds.every(Number.isFinite) || r.bounds.length !== 6 ||
        r.bounds.slice(0,3).some((n,k)=>n>=r.bounds[k+3]) || r.dependencies.length) {
      throw new Error(r.id + ' requires valid backdrop bounds and no support dependencies')
    }
  }
  const regions = ordered([...regionsFor(sectors,pieces),...plan.backdrops ?? []])
  for (const part of pieces) {
    if (part.kind === 'panel' || part.kind === 'partition') part.cells = partition(part,plan.seed)
  }
  const byId = new Map(sectors.map(s => [s.id,s]))
  const parts = new Map(pieces.map(p => [p.id,p]))
  const portals = ordered(plan.portals).map(link => makePortal(link,byId,parts))
  const walls = wallsFor(sectors,portals)
  const routes = paths(plan,portals)
  for (const part of pieces) {
    if (['door','panel','partition'].includes(part.kind) && portals.filter(p=>p.piece===part.id).length!==1) {
      throw new Error(part.id + ' in ' + part.region + ' must belong to exactly one opening')
    }
  }
  const preset = plan.preset ?? 'sectors'
  if (preset !== 'sectors' && preset !== 'orchard') throw new Error('Unknown scene preset ' + preset)
  const data = { version:plan.version, preset, id:plan.id, seed:plan.seed, sectors, pieces, portals, walls, routes, regions }
  return { ...data, revision:createHash('sha256').update(JSON.stringify(data)).digest('hex') }
}
