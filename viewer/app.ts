import { damageEffects } from './damage.ts'
import { weather } from '../src/weather.ts'
import { advanceInspector, eyeHeight, walkActor } from './walk.ts'
import { loadScene } from '@automataframework/splat'
import { render3d, type Draw3d } from '@automataframework/splat/browser'
import { palette } from './palette.ts'
import { World, solvePose, skinCloud, type Rig, type Cloud, type Vec3, type WorldBlock } from '@portable-scene/player'

declare const REFERENCE: {manifest:unknown,rig:Rig} | null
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
  const actor = el<HTMLInputElement>('actor')
  const reference = REFERENCE && await loadScene(REFERENCE.manifest,read)
  const model = reference?.clouds.get('scale')
  let posed: Cloud | undefined
  if (model && REFERENCE) {
    el('actor-control').hidden=false
    el('actor-size').textContent=REFERENCE.rig.height.toFixed(2)+' m'
  }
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
  actor.onchange = ()=>{dirty=true}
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
  const restore = el<HTMLButtonElement>('restore')
  let completed: {state:ReturnType<World['snapshot']>, opened:boolean} | undefined
  restore.onclick = ()=>{
    if (!completed || proof>=0) return
    world=new World(block)
    world.restore(completed.state)
    opened=completed.opened
    doors.textContent=opened?'Close doors':'Open doors'
    damage.textContent='Replay damage test'
    choose({...canopy,label:'Fallen canopy',eye:[-5.8,1.32,-.4],target:[-6,.2,2.8],fov:.8})
    pause(true)
    el('report').textContent='Damage restored · Canopy marked · Direct passage open'
  }
  const reset = ()=>{
    world=new World(block)
    world.apply({id:'wash',part:'washer',seed:3})
    opened=false
    doors.textContent='Open doors'
    damage.disabled=false
    damage.textContent='Run damage test'
    restore.hidden=!completed
    proof=-1
    el('report').textContent = 'Intact block'
    choose(cameras[0])
    pause(false)
  }
  el('reset').onclick = reset
  damage.onclick = ()=>{
    reset()
    choose(canopy)
    world.apply({id:'ink',part:'canopy',kind:'mark',local:[2,.08,.05],seed:35})
    el('report').textContent='Market canopy marked'
    restore.hidden=true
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
        }
      }
      advanceInspector(world,camera.label==='Walk' ? camera.eye : undefined)
      if (proof===330) {
        damage.disabled=false
        damage.textContent='Replay damage test'
        proof=-1
        completed={state:world.snapshot(),opened}
        restore.hidden=false
      }
    }
  }
  function render() {
    const {eye,target,fov} = camera
    const [u,v] = projection(eye), [tx,ty] = projection(target)
    marker.setAttribute('transform','translate('+u+' '+v+') rotate('+Math.atan2(tx-u,v-ty)*180/Math.PI+')')
    const groups: Draw3d[] = []
    const sky = weather(block,world,light.value)
    const floor = model && actor.checked ? world.query([-.45,.5,1.35]) : undefined
    const origin = floor?.status==='hit' && floor.surface==='sidewalk' ? floor.point : undefined
    for (const instance of instances) {
      const transform = world.transform(instance.id)
      if (!transform) continue
      if (instance.id==='train') transform[12] = sky.trainX
      const cloud = scene.clouds.get(instance.resource)!
      const lit = sky.shade(instance.id,{...cloud,transform})
      if (origin && instance.id==='floor-sidewalk') {
        // Darken the receiving splats in this frame. A second layer at the
        // same height would disappear behind the paving's larger spheres.
        const colors = lit.colors.slice()
        for (let i=0;i<lit.radii.length;i++) {
          const x=(lit.positions[3*i]-origin[0])/.52, z=(lit.positions[3*i+2]-origin[2])/.34
          const d=x*x+z*z
          if (d<1) for (let k=0;k<3;k++) colors[4*i+k]*=.38+.62*d
        }
        groups.push({...lit,colors})
      } else groups.push(lit)
    }
    if (model && REFERENCE && origin) {
      const time=world.tick/60
      const pose=solvePose(REFERENCE.rig,{position:origin,ground:world.ground(.5),
        yaw:-2.5,time,idle:1,breath:Math.sin(time*1.7),shift:.12*Math.sin(time),
        lookAt:[-5+1.6*Math.sin(time*.72),1.56,-5],face:{blink:Math.max(0,1-Math.abs(time%4-2)*9)}})
      posed=skinCloud(model,pose,posed)
      groups.push(posed)
    }
    groups.push(...sky.effects)
    groups.push(...damageEffects(block,world))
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
