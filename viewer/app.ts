import { weather } from '../src/weather.ts'
import { advanceInspector, eyeHeight, walkActor } from './walk.ts'
import { loadScene } from '@automataframework/splat'
import { render3d, type Draw3d } from '@automataframework/splat/browser'
import { World, type Vec3, type WorldBlock } from '@portable-scene/player'

declare const PACKAGE_HASH: string
declare const WORLD_HASH: string

interface Camera { label:string, id:string, eye:Vec3, target:Vec3, fov:number }
const cameras: Camera[] = [
  {label:'Street',id:'street',eye:[-7.5,1.8,-6],target:[-1.8,2.35,4],fov:0.88},
  {label:'Grocery',id:'grocery',eye:[-3,1.8,4.9],target:[-5.1,1.33,9.24],fov:1.2},
  {label:'Laundry',id:'laundry',eye:[5.5,1.55,5.3],target:[6.2,1.03,10.5],fov:0.99},
  {label:'Apartment',id:'apartment',eye:[-1.2,4.85,10],target:[-5.5,4.1,7.7],fov:1.05},
  {label:'Rail',id:'rail',eye:[11,9.8,1],target:[-3,6.1,-4.5],fov:0.96},
  {label:'Passage',id:'passage',eye:[12,1.75,0.4],target:[13.5,1.32,4],fov:1.07},
  {label:'Aerial',id:'courtyard',eye:[-9,22,-8],target:[5,1,9],fov:0.95},
  {label:'Walk',id:'sidewalk',eye:[-3.4,eyeHeight,0.7],target:[-3.4,1.52,4],fov:1.1},
]
const canopy: Camera = {label:'Market frontage',id:'sidewalk',eye:[-5.5,1.7,-2],target:[-6,1.85,4],fov:0.86}

// Kerrie Lake's Resurrect 64, applied after lighting on the native art grid.
const palette = '2e222f 3e3546 625565 966c6c ab947a 694f62 7f708a 9babb2 c7dcd0 ffffff 6e2727 b33831 ea4f36 f57d4a ae2334 e83b3b fb6b1d f79617 f9c22b 7a3045 9e4539 cd683d e6904e fbb954 4c3e24 676633 a2a947 d5e04b fbff86 165a4c 239063 1ebc73 91db69 cddf6c 313638 374e4a 547e64 92a984 b2ba90 0b5e65 0b8a8f 0eaf9b 30e1b9 8ff8e2 323353 484a77 4d65b4 4d9be6 8fd3ff 45293f 6b3e75 905ea9 a884f3 eaaded 753c54 a24b6f cf657f ed8099 831c5d c32454 f04f78 f68181 fca790 fdcbb0'.split(' ').map(x=>parseInt(x,16))

function el<T extends HTMLElement = HTMLElement>(id:string) {
  return document.getElementById(id) as T
}
const view = el<HTMLCanvasElement>('view')
const ctx = view.getContext('2d',{alpha:false})!
const label = (id:string) => id[0].toUpperCase()+id.slice(1).replaceAll('-',' ')
const format = (n:number) => n.toLocaleString('en-US')
const status = el('status')
const light = el<HTMLSelectElement>('light')
const damage = el<HTMLButtonElement>('damage')
const svg = document.querySelector<SVGSVGElement>('#map')!
const xy = ([x,z]:number[]) => [42-x,36-z]
const projection = (p:Vec3) => xy([p[0],p[2]])

function shape(name:string, values:Record<string,string|number>) {
  const node = document.createElementNS(svg.namespaceURI,name)
  for (const [key,value] of Object.entries(values)) node.setAttribute(key,String(value))
  svg.append(node)
  return node
}

async function read(file:string) {
  const response = await fetch('./scene/'+file)
  if (!response.ok) throw new Error('Missing scene resource '+file)
  return new Uint8Array(await response.arrayBuffer())
}

async function start() {
  const raw = await read('world.json')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',raw))
  if (Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('')!==WORLD_HASH) throw new Error('World hash mismatch')
  const block: WorldBlock = JSON.parse(new TextDecoder().decode(raw))
  const scene = await loadScene(await read('manifest.json'),read)
  if (scene.packageHash!==PACKAGE_HASH) throw new Error('Package hash mismatch')
  const {instances,resources} = scene.manifest
  const total = resources.reduce((n,r)=>n+r.count,0)
  el('totals').textContent = block.sectors.length+' sectors  ·  '+format(total)+' splats'
  el('revision').textContent = 'Block '+block.revision.slice(0,8)+'  ·  '+instances.length+' assemblies  ·  Resurrect 64'
  let world = new World(block)
  let camera = cameras[0], home = camera
  let upper = false, paused = false, opened = false, proof = -1, dirty = true
  let dragging: [number,number] | null = null
  let marker: Element
  const sector = () => block.sectors.find(s=>s.id===camera.id)!
  const select = (id:string) => {
    const s = block.sectors.find(s=>s.id===id)!
    const x = s.loop.reduce((sum,p)=>sum+p[0],0)/s.loop.length
    const z = s.loop.reduce((sum,p)=>sum+p[1],0)/s.loop.length
    choose(cameras.find(c=>c.id===id) ?? { label:label(id),id,eye:[x-4,s.floor+4,z-5],target:[x,s.floor+1,z],fov:1 })
  }
  function map() {
    svg.replaceChildren()
    el('level').textContent = upper ? 'Upper ↕' : 'Ground ↕'
    for (const s of block.sectors) {
      if (!upper && ['apartment','rail','landing'].includes(s.id)) continue
      if (upper && ['street','grocery','laundry'].includes(s.id)) continue
      const polygon = shape('polygon',{points:s.loop.map(p=>xy(p).join(',')).join(' '),
        'data-kind':s.kind, 'data-selected':String(camera.id===s.id), 'aria-label':label(s.id)})
      polygon.addEventListener('click',()=>select(s.id))
      if (['grocery','laundry','apartment','courtyard','rail','rear','street','shops','backshops'].includes(s.id)) {
        const pts = s.loop.map(xy)
        const [x,y] = [0,1].map(k=>pts.reduce((sum,p)=>sum+p[k],0)/pts.length)
        shape('text',{x,y:y+0.6}).textContent = s.id==='backshops'?'Shops':label(s.id)
      }
    }
    for (const p of block.portals) {
      if (p.kind==='open'||p.kind==='step'||p.kind==='window'||(p.bottom>3)!==upper) continue
      const [x1,y1] = xy(p.a), [x2,y2] = xy(p.b)
      const blocked = p.kind==='partition' && world.transform('partition')
      shape('line',{x1,x2,y1,y2,stroke:blocked?'#e67b63':'#79d9c3','stroke-width':0.8})
    }
    marker = shape('path',{d:'M0 -1.6 1.05 1.2 0 .75 -1.05 1.2 Z',fill:'#fff',stroke:'#152536','stroke-width':0.22})
    const s = sector()
    const names = new Set(instances.filter(i=>i.region===s.region).map(i=>i.resource))
    const rows = resources.filter(r=>names.has(r.id))
    el('sector-name').textContent = label(s.id)
    el('state').textContent = s.walkable?'Walkable':'Scenery'
    el('floor').textContent = s.floor.toFixed(2)+' m'
    el('material').textContent = s.material
    el('samples').textContent = format(rows.reduce((n,r)=>n+r.count,0))
    el('memory').textContent = format(Math.round(rows.reduce((n,r)=>n+r.bytes,0)/1024))+' KiB'
    el('groups').textContent = String(rows.length)
    const links = block.portals.filter(p=>p.from===s.id || p.to===s.id)
    el('links').textContent = String(links.length)
    const adjacent = new Set(links.filter(p=>p.kind!=='window').map(p=>label(p.from===s.id?p.to:p.from)))
    el('connections').textContent = adjacent.size ? 'Links to '+[...adjacent].join(', ') : 'No walking links'
    el('route').textContent = world.route('sidewalk','passage').map(label).join('  →  ')
  }
  function choose(next:Camera) {
    home = next
    camera = structuredClone(next)
    upper = ['apartment','landing','rail'].includes(next.id)
    el('view-name').textContent = next.label
    el('hint').textContent = next.label==='Walk' ? 'WASD to step · Drag to look' : 'Drag to orbit · Scroll to zoom'
    if (next.label==='Walk') view.focus({preventScroll:true})
    for (const button of el('cameras').querySelectorAll('button')) {
      button.setAttribute('aria-pressed',String(button.textContent===next.label))
    }
    map()
    dirty = true
  }
  for (const preset of cameras) {
    const button = document.createElement('button')
    button.textContent = preset.label
    button.onclick = ()=>choose(preset)
    el('cameras').append(button)
  }

  function orbit(yaw:number,pitch:number) {
    const walk = camera.label==='Walk'
    const eye = walk ? camera.target : camera.eye
    const target = walk ? camera.eye : camera.target
    const [x,y,z] = eye.map((n,k)=>n-target[k])
    const r = Math.hypot(x,y,z)
    const tilt = Math.max(-0.8,Math.min(1.54,Math.asin(y/r)+pitch))
    const turn = Math.atan2(x,z)+yaw
    eye[0] = target[0]+r*Math.cos(tilt)*Math.sin(turn)
    eye[1] = target[1]+r*Math.sin(tilt)
    eye[2] = target[2]+r*Math.cos(tilt)*Math.cos(turn)
    dirty = true
  }
  function move(key:string) {
    const {eye,target} = camera
    const forward = key==='w'?1:key==='s'?-1:0
    const right = key==='d'?1:key==='a'?-1:0
    const angle = Math.atan2(target[0]-eye[0],target[2]-eye[2])
    const dx = (Math.sin(angle)*forward-Math.cos(angle)*right)*0.16
    const dz = (Math.cos(angle)*forward+Math.sin(angle)*right)*0.16
    const [x,y,z] = eye
    const visitor = walkActor(eye)
    const ground = world.query([x+dx,visitor.position[1]+0.22,z+dz])
    if (ground.status!=='hit' || Math.abs(ground.height-visitor.position[1])>0.221) return
    const end: Vec3 = [x+dx,ground.height,z+dz]
    if (world.sweep(visitor.position,end,visitor.radius,visitor.height).status!=='clear') return
    const prior = camera.id
    if (block.sectors.some(s=>s.id===ground.surface)) camera.id = ground.surface
    const dy = ground.height+eyeHeight-y
    for (const v of [eye,target]) { v[0]+=dx; v[1]+=dy; v[2]+=dz }
    if (prior!==camera.id) { upper = ground.height>=3.2; map() }
    dirty = true
  }
  view.onpointerdown = e=>{view.setPointerCapture(e.pointerId); dragging=[e.clientX,e.clientY]}
  view.onpointermove = e=>{
    if (!dragging) return
    orbit((dragging[0]-e.clientX)*0.006,(e.clientY-dragging[1])*0.005)
    dragging=[e.clientX,e.clientY]
  }
  view.onlostpointercapture = ()=>{dragging=null}
  view.onwheel = e=>{
    e.preventDefault()
    camera.fov = Math.max(0.33,Math.min(1.5,camera.fov+e.deltaY*0.001))
    dirty=true
  }
  view.onkeydown = e=>{
    if (camera.label==='Walk' && /^[wasd]$/i.test(e.key)) {
      e.preventDefault()
      move(e.key.toLowerCase())
      return
    }
    if (!e.key.startsWith('Arrow')) return
    e.preventDefault()
    orbit(e.key==='ArrowLeft'?0.08:e.key==='ArrowRight'?-0.08:0,e.key==='ArrowUp'?0.07:e.key==='ArrowDown'?-0.07:0)
  }
  function pause(value:boolean) {
    paused=value
    status.textContent = value?'Paused':'Live preview'
    el('pause').textContent = value?'Play':'Pause'
  }
  el('pause').onclick = ()=>pause(!paused)
  el('reframe').onclick = ()=>choose(home)
  el('level').onclick = ()=>{upper=!upper; map();dirty=true}
  light.onchange = ()=>{dirty=true}
  const doors = el('doors')
  doors.onclick = ()=>{
    opened=!opened
    for (const part of ['door-grocery','door-laundry']) {
      world.apply({id:'door-'+world.revision,part,seed:0,kind:opened?'open':'close'})
    }
    doors.textContent = opened?'Close doors':'Open doors'
    pause(false)
  }
  const reset = ()=>{
    world=new World(block)
    world.apply({id:'wash',part:'washer',seed:3})
    opened=false
    doors.textContent='Open doors'
    damage.disabled=false
    damage.textContent='Run damage test'
    proof=-1
    el('report').textContent = 'Intact block'
    choose(cameras[0])
    pause(false)
  }
  el('reset').onclick = reset
  damage.onclick = ()=>{
    reset()
    choose(canopy)
    damage.disabled=true
    damage.textContent='Testing…'
    proof=0
  }

  function advance(ticks:number) {
    for (let i=0; i<ticks; i++) {
      if (proof>=0) {
        proof++
        if (proof===36) {
          world.apply({id:'crack',part:'panel',seed:5})
          el('report').textContent = 'Storefront panel released'
        } else if (proof===96) {
          world.apply({id:'drop',part:'support',seed:19})
          el('report').textContent = 'Support lost · Canopy descending'
        } else if (proof===190) {
          choose(cameras[5])
          el('report').textContent = 'Canopy settled · Partition intact'
        } else if (proof===245) {
          world.apply({id:'access',part:'partition',seed:23})
          el('report').textContent = 'Direct passage open'
          map()
        } else if (proof===330) {
          damage.disabled=false
          damage.textContent='Replay damage test'
          proof=-1
        }
      }
      advanceInspector(world,camera.label==='Walk' ? camera.eye : undefined)
    }
  }
  function render() {
    const {eye,target,fov} = camera
    const [u,v] = projection(eye), [tx,ty] = projection(target)
    marker.setAttribute('transform','translate('+u+' '+v+') rotate('+Math.atan2(tx-u,v-ty)*180/Math.PI+')')
    const groups: Draw3d[] = []
    const sky = weather(block,world,light.value)
    for (const instance of instances) {
      const transform = world.transform(instance.id)
      if (!transform) continue
      if (instance.id==='train') transform[12] = sky.trainX
      const cloud = scene.clouds.get(instance.resource)!
      groups.push(sky.shade(instance.id,{...cloud,transform}))
    }
    groups.push(...sky.effects)
    for (const id of ['panel','partition']) {
      for (const cell of world.fragments(id)) {
        const [x,y,z,X,Y,Z] = cell.bounds
        const positions = new Float32Array(3*6*8), normals = new Float32Array(positions.length)
        const colors = new Uint8Array(4*6*8), radii = new Float32Array(6*8)
        for (let i=0; i<48; i++) {
          positions.set([x+(i%6+0.5)*(X-x)/6,y+(Math.floor(i/6)+0.5)*(Y-y)/8,(z+Z)/2],3*i)
          normals[3*i+2]=-1
          radii[i]=0.075
          colors.set(id==='panel'?[143,216,240,170]:[151,98,73,255],4*i)
        }
        groups.push({positions,normals,colors,radii})
      }
    }
    const result = render3d({eye,target,fov,width:view.width,height:view.height,palette,
      ...sky.view},groups)
    ctx.putImageData(new ImageData(result.data,view.width,view.height),0,0)
    const seconds = Math.floor(world.tick/60)
    el('time').textContent = [Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':')
    dirty=false
  }
  reset()
  let prior=performance.now(), remainder=0
  function frame(now:number) {
    if (!paused) {
      remainder += Math.max(0,Math.min(250,now-prior))*0.06
      const ticks = Math.floor(remainder)
      remainder -= ticks
      advance(ticks)
    }
    prior=now
    if (!paused || dirty) render()
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
start().catch(error=>{
  status.textContent='Load failed'
  el('report').textContent = String(error)
  console.error(error)
})
