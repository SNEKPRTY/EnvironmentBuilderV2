import type { Vec3, World, WorldBlock } from '@portable-scene/player'
import { Paint, type Assembly } from '../src/scenery/paint.ts'
import { c } from '../src/scenery/street.ts'

type Piece = WorldBlock['pieces'][number]
type Event = ReturnType<World['snapshot']>['events'][number]
type Fragment = ReturnType<World['fragments']>[number]
type Effect = Assembly & {transform?:number[]}
const front:Vec3 = [0,0,-1]
const clamp = (x:number) => Math.max(0,Math.min(1,x))

function fade(p:Paint,alpha:number,transform?:number[]):Effect {
  const cloud = p.finish()
  for (let i=3;i<cloud.colors.length;i+=4) cloud.colors[i]=Math.round(255*clamp(alpha))
  return {...cloud,transform}
}

/** Offset the scratch slightly out of the closest face to clear the host splats. */
function mark(e:Event,b:Piece['bounds'],hit:Vec3,transform:number[],canopy=false) {
  const p = new Paint('mark:'+e.id,e.region,e.seed)
  let axis=2, side=-1, distance=Infinity
  for (const k of [2,0,1]) for (const s of [-1,1]) {
    const d=Math.abs(hit[k]-b[s<0?k:k+3])
    if (d<distance) { distance=d; axis=k; side=s }
  }
  const u=(axis+1)%3, v=(axis+2)%3
  const normal:Vec3=[0,0,0]
  normal[axis]=side
  for (let i=0;i<54;i++) {
    const point:Vec3=[...hit]
    const t=p.random()-.5
    point[axis]=b[side<0?axis:axis+3]+.045*side
    point[u]+=.43*t
    point[v]+=.07*t+(p.random()-.5)*.05-(i%5===0?.034:0)
    if (point[u]<b[u] || point[u]>b[u+3] || point[v]<b[v] || point[v]>b[v+3]) continue
    p.dot(point,.011+.023*(1-2*Math.abs(t)),i%5===0?c.chalk:c.ink,normal)
  }
  // The canvas folds over the valance. Continue the torn seam on the sloped
  // sheet so a viewer looking down on the dropped canopy can still read it.
  if (canopy && axis===2 && side<0) {
    for (let i=0;i<52;i++) {
      const t=i/51
      const x=hit[0]-.08+.31*t+.02*Math.sin(t*18)
      const z=b[2]+.44*t
      if (x<b[0] || x>b[3] || z>b[5]) continue
      const y=b[1]+.08+(z-b[2])*(b[4]-b[1]-.08)/(b[5]-b[2])
      p.dot([x,y+.055,z],.018+.042*(1-t)*p.random(),c.ink)
      if (p.random()<.6) p.dot([x+.045,y+.065,z],.018,c.chalk)
    }
  }
  return {...p.finish(),transform}
}

/** Keep the player's fracture trajectory and tip each shard down as it lands. */
function shard(e:Event,piece:Piece,cell:Fragment,b:Piece['bounds'],age:number) {
  const p=new Paint('cell:'+e.id+':'+cell.id,e.region,e.seed)
  const [x,y,z,X,Y,Z]=b
  const glass=cell.material==='glass'
  const cx=(x+X)/2, cy=(y+Y)/2, cz=(z+Z)/2
  const t=age/60
  const tip=clamp(t*(1.2+p.random())/Math.sqrt(.4+cy))*(p.random()<.5?-1:1)*Math.PI/2
  const co=Math.cos(tip), si=Math.sin(tip)
  const drift=(p.random()-.65)*clamp(t*1.7)
  const lift=Math.max(0,cell.bounds[1])+(co*(Y-y)+Math.abs(si)*(Z-z))/2
  const yaw=(p.random()-.5)*clamp(t*1.4)*(glass?2.3:1.2)
  const ca=Math.cos(yaw), sa=Math.sin(yaw)
  // Tip around X, spin around Y, then move the original centre to the fragment.
  const transform=[ca,0,-sa,0, sa*si,co,ca*si,0, sa*co,-si,ca*co,0,
    cx+cell.bounds[0]-x-ca*cx-sa*(si*cy+co*cz), lift-co*cy+si*cz,
    cz+drift+sa*cx-ca*(si*cy+co*cz), 1]
  const flip=p.random()<.5
  const up=p.random()<.5
  const point=.07+.86*p.random()
  const span=.52+.42*p.random()
  const [left,base,,right,top]=piece.bounds
  const radius=Math.max((X-x)/12,(Y-y)/13)*.74
  for (let i=0;i<12;i++) {
    const u=(i+.5)/12
    const board=Math.floor(i/4)
    const worldX=x+u*(X-x)
    const grain=(worldX-left)/(right-left)
    const wood=Math.floor(grain*12)%3 ? c.rust : c.sand
    const start=(board===1?.07:.01)+p.random()*.14
    const end=(board===0?.85:1)-p.random()*.15
    for (let j=0;j<13;j++) {
      const v=(j+.5)/13
      const worldY=y+v*(Y-y)
      const h=worldY-base
      if (glass) {
        // Taper each shard to a different point and leave the middle translucent.
        const a=flip?1-u:u, b=up?1-v:v
        const edge=span*Math.min(a/point,(1-a)/(1-point))
        if (b>edge || (b<edge-.12 && b>.09 && p.random()>.18)) continue
        p.dot([worldX,worldY,cz],radius*(.6+p.random()*.42),b>edge-.07?c.white:c.sky,front)
      } else {
        if (v<start || v>end) continue
        const endGrain=v<start+.06 || v>end-.06
        const color=i%4===0?c.plum:endGrain && p.random()<.44?c.copper:wood
        p.dot([worldX,worldY,z],radius,color,front)
        const brace=.32+Math.min(grain,1-grain)*(top-base-.66)
        if (Math.abs(Math.min(h,top-worldY)-brace)<.05) p.dot([worldX,worldY,z-.06],radius,c.clay,front)
        if (Math.abs(Math.min(h,top-worldY)-.33)<.05) p.dot([worldX,worldY,z-.03],radius,c.wine,front)
      }
    }
  }
  return fade(p,clamp((120-age)/32)*(glass?.59:1),transform)
}

/** Cosmetic splinters and a short-lived dust plume. Only the player supplies collisions. */
function burst(e:Event,piece:Piece,hit:Vec3,age:number):Effect[] {
  const result:Effect[]=[]
  const glass=piece.material==='glass', steel=piece.material==='steel'
  const t=age/60
  if (age<85) {
    const p=new Paint('chips:'+e.id,e.region,e.seed)
    for (let i=0;i<(steel?26:64);i++) {
      const angle=p.random()*Math.PI*2
      const speed=1+p.random()*2.8
      const x=hit[0]+Math.cos(angle)*(.11+speed*Math.min(.65,t))
      const z=hit[2]-.05-p.random()*Math.min(1.1,2*t)
      const vy=Math.sin(angle)*speed+.6
      const speedAtGround=Math.sqrt(vy*vy+19.62*hit[1])
      const landing=t-(vy+speedAtGround)/9.81
      const y=landing<0 ? hit[1]+vy*t-4.905*t*t : .23*speedAtGround*landing-4.905*landing*landing
      const color=glass?i%3?c.white:c.sky:steel?c.silver:i%2?c.copper:c.sand
      const r=.012+p.random()*.024
      p.dot([x,Math.max(r,y),z],r,color,front)
      p.dot([x+r*Math.cos(angle),Math.max(r,y+r*Math.sin(angle)),z],r*.68,color,front)
    }
    result.push(fade(p,clamp((85-age)/30)))
  }
  if (age<54) {
    const p=new Paint('dust:'+e.id,e.region,e.seed)
    for (let i=0;i<48;i++) {
      const s=.14+Math.sqrt(t)
      p.dot([hit[0]+(p.random()-.5)*s*2,Math.max(.08,hit[1]+(p.random()-.5)*s+.2*t),
        hit[2]-.09-p.random()*s],(.06+.15*p.random())*s,glass?c.chalk:steel?c.silver:c.sand,front)
    }
    result.push(fade(p,(glass?.25:.46)*(1-age/54)**2))
  }
  if (!steel && age>=18 && age<75) {
    const p=new Paint('settling:'+e.id,e.region,e.seed)
    const [x,,,X]=piece.bounds
    const phase=(age-18)/57
    for (let i=0;i<72;i++) {
      const u=p.random(), spread=(p.random()-.5)*phase
      p.dot([x+(X-x)*u+spread,.07+p.random()*.33*phase,hit[2]-.42+spread],
        (.05+.14*p.random())*Math.sqrt(phase+.05),glass?c.chalk:c.sand,front)
    }
    result.push(fade(p,(glass?.16:.32)*Math.sin(Math.PI*phase)))
  }
  return result
}

/** Derive every visual from the authoritative journal, including after a restore or seek. */
export function damageEffects(block:WorldBlock,world:World):Effect[] {
  const {events,tick}=world.snapshot()
  const result:Effect[]=[]
  const broken=new Map<string,Effect[]>()
  for (const e of events) {
    const age=tick-e.tick
    if (e.kind!=='break' || age>=120) continue
    const piece=block.pieces.find(p=>p.id===e.part)!
    const hit=e.local.map((v,i)=>piece.bounds[i]+v) as Vec3
    const shards=world.fragments(e.part).map((cell,i)=>shard(e,piece,cell,piece.cells![i],age))
    broken.set(e.part,shards)
    result.push(...shards,...burst(e,piece,hit,age))
  }
  for (const e of events) {
    if (e.kind!=='mark') continue
    const piece=block.pieces.find(p=>p.id===e.part)!
    const hit=e.local.map((v,i)=>piece.bounds[i]+v) as Vec3
    const transform=world.transform(e.part)
    if (transform) result.push(mark(e,piece.bounds,hit,transform,piece.kind==='canopy'))
    else {
      // A removed host takes its marks with it. A marked shard can still be in flight.
      const index=piece.cells?.findIndex(b=>hit.every((v,i)=>v>=b[i] && v<=b[i+3])) ?? -1
      const shard=broken.get(e.part)?.[index]
      if (shard?.transform) {
        const ink=mark(e,piece.cells![index],hit,shard.transform)
        for (let i=3;i<ink.colors.length;i+=4) ink.colors[i]=shard.colors[3]
        result.push(ink)
      }
    }
  }
  return result
}
