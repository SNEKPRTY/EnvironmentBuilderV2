import type { Bounds, Piece, Plan, Point, Sector } from './sectors.ts'

interface Edits { front?: number, groceryFloor?: number, awningDepth?: number, seed?: number }

/** The editable source. X follows the tracks, Z points into the storefronts. */
export function queens({ front = 4, groceryFloor = 0.12, awningDepth = 1.6, seed = 73 }: Edits = {}): Plan {
  const sectors: Sector[] = [], portals: Plan['portals'] = [], pieces: Piece[] = []
  function room(id: string, x: number, z: number, X: number, Z: number, floor = 0, ceiling = 15,
    material = 'concrete', kind = 'outside', region = id) {
    sectors.push({ id, region, kind, floor, ceiling, material, walkable:kind !== 'facade' && kind !== 'rail',
      loop:[[x,z],[X,z],[X,Z],[x,Z]] })
  }
  function connect(from: string, to: string, a: Point, b: Point, options: Partial<Plan['portals'][number]> = {}) {
    portals.push({ id:from+'-'+to, from, to, a, b, kind:'open', ...options })
  }
  function solid(id: string, region: string, bounds: Bounds, material: string, kind: Piece['kind'] = 'solid') {
    const piece: Piece = { id, region, kind, material, bounds }
    pieces.push(piece)
    return piece
  }
  room('street',-17,-8,42,-1,0,5.5,'asphalt')
  room('rail',-17,-7,42,-3,5.5,15,'steel','rail')
  room('sidewalk',-17,-1,42,front)
  room('west',-17,front,-10,28)
  room('east',35,front,42,28)
  room('rear',-17,28,42,36)
  room('courtyard',-10,12,35,20)
  room('passage',12,front,15,12)
  room('alley',12,20,15,28,0,15,'concrete','outside','passage')
  room('shops',15,front,35,12,0,12,'brick','facade')
  room('backshops',-10,20,12,28,0,12,'brick','facade')
  room('backshops-east',15,20,35,28,0,12,'brick','facade','backshops')
  room('grocery',-10,front,0,12,groceryFloor,3,'tile','interior')
  room('laundry',2,front,12,12,0.12,3,'tile','interior')
  room('apartment',-10,front,0,12,3.2,6.2,'wood','interior')
  room('landing',0,10,2,12,3.2,6.2,'wood','interior')
  room('vestibule',0,front,2,front+0.4,0,6.2,'concrete','step','stairs')
  connect('street','sidewalk',[-17,-1],[42,-1])
  for (const [id,x,X] of [['west',-17,-10],['east',35,42]] as const) {
    connect('sidewalk',id,[x,front],[X,front])
    connect(id,'rear',[x,28],[X,28])
    const edge = id === 'west' ? X : x
    connect(id,'courtyard',[edge,12],[edge,20])
  }
  connect('courtyard','alley',[12,20],[15,20])
  connect('alley','rear',[12,28],[15,28])
  connect('passage','courtyard',[12,12],[15,12])
  connect('sidewalk','passage',[12,front],[15,front],{kind:'partition',height:2.6,piece:'partition'})
  connect('sidewalk','grocery',[-3.8,front],[-2.2,front],{kind:'door',height:2.28,piece:'door-grocery'})
  connect('sidewalk','laundry',[5.2,front],[6.8,front],{kind:'door',height:2.28,piece:'door-laundry'})
  connect('sidewalk','grocery',[-8,front],[-5.5,front],{id:'display-grocery',kind:'window',sill:0.63,height:1.65,piece:'panel'})
  connect('west','grocery',[-10,5],[-10,8],{kind:'window',sill:0.63,height:1.65})
  for (const [x,X] of [[2.45,4.86],[7.22,11.55]]) {
    connect('sidewalk','laundry',[x,front],[X,front],{id:'laundry-window-'+Math.round(x*100),kind:'window',sill:0.63,height:1.65})
  }
  for (const [x,X] of [[-8.8,-7.2],[-5.8,-4.2],[-2.8,-1.2]]) {
    connect('sidewalk','apartment',[x,front],[X,front],{id:'apartment-window-'+Math.round(-x*10),kind:'window',sill:0.8,height:1.74})
  }
  connect('sidewalk','vestibule',[0,front],[2,front],{height:2.6})
  let prior = 'vestibule'
  const rise = 3.2/16, tread = (10-front-0.4)/16
  for (let i=0; i<16; i++) {
    const id = 'stair' + String(i+1).padStart(2,'0')
    const z = front+0.4+tread*i
    room(id,0,z,2,z+tread,rise*(i+1),6.2,'wood','step','stairs')
    connect(prior,id,[0,z],[2,z],{kind:'step'})
    prior = id
  }
  connect(prior,'landing',[0,10],[2,10])
  connect('landing','apartment',[0,10.25],[0,11.75],{height:2.3})

  // Attach the storefront assemblies to the same control plane as their openings.
  const g = groceryFloor
  solid('door-grocery','grocery',[-3.8,g,front-0.04,-2.2,g+2.28,front+0.04],'glass','door')
  solid('door-laundry','laundry',[5.2,0.12,front-0.04,6.8,2.4,front+0.04],'glass','door')
  solid('panel','grocery',[-8,g+0.63,front-0.03,-5.5,g+2.28,front+0.03],'glass','panel')
  solid('partition','passage',[12,0,front-0.07,15,2.6,front+0.07],'timber','partition')
  solid('support','sidewalk',[-7.86,0,front-awningDepth,-7.74,2.65,front-awningDepth+0.12],'steel','support')
  solid('canopy','grocery',[-8,2.65,front-awningDepth,-4,2.85,front],'canvas','canopy').support = 'support'
  solid('grocery-produce','sidewalk',[-9.5,0,front-1.2,-8.5,1.23,front-0.2],'wood')
  solid('hydrant','sidewalk',[-3.5,0,-0.7,-3.14,0.76,-0.34],'steel')
  solid('bus-stop','sidewalk',[8,0,-0.84,11,2.5,0.21],'steel')
  solid('tree-west','sidewalk',[-10.4,0,-0.75,-9.6,2.3,0.05],'wood')
  solid('tree-east','sidewalk',[14.1,0,-0.75,14.9,2.3,0.05],'wood')
  solid('tree-cafe','sidewalk',[34.1,0,-0.75,34.9,2.3,0.05],'wood')
  solid('lamp-central','sidewalk',[12.6,0,-0.81,12.9,3.8,-0.51],'steel')
  for (const x of [-14,0,14,28,40]) for (const z of [-3.5,-6.5]) {
    solid('column-'+x+'-'+Math.abs(z*10),'street',[x-0.21,0,z-0.21,x+0.21,5.5,z+0.21],'steel')
  }
  solid('display','grocery',[-9.7,g,5,-8.8,g+1.55,11],'wood')
  solid('shelves','grocery',[-7,g,6,-5.9,g+1.7,10],'wood')
  solid('checkout','grocery',[-2,g,5.5,-0.5,g+1.05,8.4],'wood')
  solid('coolers','grocery',[-9.7,g,11,-0.3,g+2.2,11.7],'glass')
  solid('machines','laundry',[2.5,0.12,10.45,11.5,1.5,11.7],'steel')
  solid('washer','laundry',[4.65,0.43,10.35,5.35,1.13,10.45],'steel','washer').pivot = [5,0.78,10.4]
  solid('bench','laundry',[3.5,0.12,5.5,4.3,0.65,8],'wood')
  solid('folding','laundry',[8,0.12,6.2,9.5,1.05,8.6],'wood')
  solid('couch','apartment',[-8,3.2,8.4,-5,4.1,9.5],'fabric')
  solid('table','apartment',[-7,3.2,6.8,-5.8,3.8,7.6],'wood')
  solid('bed','apartment',[-3,3.2,4.5,-0.5,3.85,6.5],'fabric')
  solid('counter','apartment',[-9.7,3.2,11,-4,4.2,11.7],'wood')

  return { version:'1.0', id:'orchard-block', seed, sectors, portals, pieces, start:'street',
    backdrops:[{id:'horizon',bounds:[-35,-0.5,-18,60,19,46],dependencies:[]}],
    required:['grocery','laundry','apartment','west','east','rear','passage','courtyard'] }
}
