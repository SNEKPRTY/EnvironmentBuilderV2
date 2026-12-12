import type { Draw3d } from '@automataframework/splat/browser'
import type { Vec3, World, WorldBlock } from '@portable-scene/player'

type Clock=Pick<World,'tick'|'transform'|'machine'>
type Effect=Draw3d & {id:string}
type Roof=[number,number,number,number,number] // Min X,Z, max X,Z, top Y.
const clamp=(x:number)=>Math.min(1,Math.max(0,x))
const sky={
  Day:{background:0x8fd3ff,haze:.009,ambient:.81,light:[-.4,.65,-.63]},
  Dusk:{background:0xeaaded,haze:.014,ambient:.47,light:[.6,.29,-.74]},
  Rain:{background:0x9babb2,haze:.022,ambient:.61,light:[-.36,.68,-.63]},
  Fog:{background:0xc7dcd0,haze:.049,ambient:.72,light:[-.46,.51,-.69]},
}

/** Short-lived dots drawn with normal world depth and fog. */
function dots(id:string,limit:number) {
  const positions=new Float32Array(limit*3), normals=new Float32Array(limit*3)
  const radii=new Float32Array(limit), colors=new Uint8Array(limit*4)
  let n=0
  function add(x:number,y:number,z:number,r:number,rgb:number,a=255) {
    if(n>=limit) throw new Error('Exceeded '+id+' effect limit')
    positions[3*n]=x
    positions[3*n+1]=y
    positions[3*n+2]=z
    normals[3*n+1]=1
    radii[n]=r
    colors[4*n]=rgb>>>16
    colors[4*n+1]=rgb>>>8 & 255
    colors[4*n+2]=rgb & 255
    colors[4*n+3]=a
    n++
  }
  function finish():Effect {
    return {id,unlit:true,positions:positions.subarray(0,3*n),normals:normals.subarray(0,3*n),
      radii:radii.subarray(0,n),colors:colors.subarray(0,4*n)}
  }
  return {add,finish}
}

// Roof profiles for the upper terraces of this block, which sit beyond the
// last walkable floors. The hanging roof moves with the physical assembly.
function shelters(block:WorldBlock,world:Clock):Roof[] {
  const roofs:Roof[]=[]
  for(const s of block.sectors) {
    if (s.kind==='outside') continue
    const xs=s.loop.map(p=>p[0]),zs=s.loop.map(p=>p[1])
    const x=Math.min(...xs),X=Math.max(...xs),z=Math.min(...zs),Z=Math.max(...zs)
    if(s.kind==='facade') {
      roofs.push([x,z,(x+X)/2,Z,9.27],[(x+X)/2,z,X,Z,6.27])
    } else if(s.kind==='rail') roofs.push([x,z,X,Z,s.floor])
    else if(s.id==='apartment' || s.id==='laundry' || s.id==='vestibule') {
      const top=s.id==='laundry'?9.6:s.ceiling+3
      roofs.push([x,z,X,s.id==='vestibule'?12:Z,top])
    }
  }
  for(const p of block.pieces) {
    if(p.kind!=='canopy' && p.id!=='bus-stop') continue
    const t=world.transform(p.id)
    if(!t) continue
    const [x,,z,X,Y,Z]=p.bounds
    roofs.push([x+t[12],z+t[14],X+t[12],Z+t[14],Y+t[13]])
  }
  return roofs
}

function rain(tick:number,cover:(x:number,z:number)=>number) {
  // Independently phased columns. The clock fixes positions even on a seek.
  const count=3100, drops=dots('rain',count*3)
  let state=12851
  function unit() {
    state=(Math.imul(state,1664525)+1013904223)>>>0
    return state/4294967296
  }
  for(let i=0;i<count;i++) {
    const x=-17+59*unit(), z=-8+(i<1550?12:44)*unit()
    const y=13-((unit()*13+tick*(.143+unit()*.035))%13)
    const surface=cover(x,z)
    if(y<=surface+.012) continue
    for(let j=0;j<3;j++) {
      drops.add(x,y+j*.044,z,.018,0x8fd3ff,163-33*j)
    }
  }
  return drops.finish()
}

function signals(world:Clock,head:number,trackY:number,trackZ:number,block:WorldBlock) {
  const signal=dots('track-signal',26), lamps=dots('train-lamps',6)
  for(const dz of [-.85,.85]) {
    lamps.add(head+.156,trackY+1.36,trackZ+dz,.122,0xfbff86)
    lamps.add(head+.165,trackY+1.36,trackZ+dz,.23,0xfbb954,94)
    lamps.add(head+.18,trackY+1.36,trackZ+dz,.38,0xfbb954,37)
  }
  // The mast clears both the carriage and its doors on the outer catwalk.
  const x=9.5, z=trackZ+1.83
  for(let i=0;i<20;i++) signal.add(x,trackY+.11*i,z,i>12?.183:.068,0x313638)
  const occupied=head>=x && head<=x+20
  const rgb=occupied?0xe83b3b:0x30e1b9
  for(const side of [-1,1]) {
    const y=trackY+(occupied?2.04:1.69)
    signal.add(x+.14*side,y,z,.118,rgb)
    signal.add(x+.16*side,y,z,.25,rgb,66)
  }
  const effects=[lamps.finish(),signal.finish()]
  const pivot=block.pieces.find(p=>p.kind==='washer')?.pivot
  if (pivot) {
    const lamp=dots('washer-light',2)
    const rgb=world.machine('washer').light?0x30e1b9:0xfbb954
    lamp.add(pivot[0]+.27,pivot[1]+.57,pivot[2]-.125,.076,rgb)
    lamp.add(pivot[0]+.27,pivot[1]+.57,pivot[2]-.14,.125,rgb,78)
    effects.push(lamp.finish())
  }
  return effects
}

/**
 * Read one committed host snapshot. No camera or streaming state enters
 * this calculation. All outputs except the unchanged input planes belong
 * to the frame, so an inspector can hold one while scrubbing another.
 */
export function weather(block:WorldBlock,world:Clock,mode:string) {
  if (!Object.hasOwn(sky,mode)) throw new Error('Unknown weather '+mode)
  const view=sky[mode as keyof typeof sky]
  const wet=mode==='Rain', dusk=mode==='Dusk'
  const trainX=(world.tick/12+28)%84-28, head=trainX+12
  const rail=block.sectors.find(s=>s.kind==='rail')!
  const trackY=rail.floor, trackZ=rail.loop.reduce((n,p)=>n+p[1],0)/rail.loop.length
  const roofs=shelters(block,world)
  roofs.push([head-20,trackZ-1.42,head,trackZ+1.42,trackY+3.55])
  function cover(x:number,z:number) {
    let h=0
    for(const r of roofs) {
      if(x>=r[0] && z>=r[1] && x<=r[2] && z<=r[3]) h=Math.max(h,r[4])
    }
    return h
  }
  const effects=signals(world,head,trackY,trackZ,block)
  if(wet) effects.push(rain(world.tick,cover))

  const openings=block.portals.filter(p=>p.from==='sidewalk' && (p.kind==='door'||p.kind==='window'))
    .map(p=>{
      const offset=p.piece?world.transform(p.piece):undefined
      return {room:p.to,x:Math.min(p.a[0],p.b[0]),X:Math.max(p.a[0],p.b[0]),z:p.a[1],
        y:p.bottom,Y:p.top,door:p.kind==='door',slide:offset?.[12]??0,broken:offset===null}
    })
  const [sx,sy,sz]=view.light
  function trainShadow(x:number,y:number,z:number) {
    const d=(trackZ-z)/sz
    if(d<=0) return false
    const along=x+d*sx-head,h=y+d*sy-trackY
    return h>.54 && h<3.55 && along>=-20 && along<=0
  }
  function spill(x:number,z:number) {
    let amount=0
    for(const o of openings) {
      const d=o.z-z
      if(d<0 || d>2.8 || x<o.x-.6 || x>o.X+.6 || o.y>2) continue
      const open=o.broken || o.door && x>=o.x && x<o.x+o.slide
      const side=Math.max(0,o.x-x,x-o.X)
      amount+=clamp(1-d/2.8)*clamp(1-side/.6)*(open?1:.28)
    }
    return amount
  }

  /** Shade receiver surfaces by position. Static F2 colors stay immutable. */
  function shade(id:string,g:Draw3d):Draw3d {
    const track=id==='rail', walk=id==='floor-sidewalk', street=id==='floor-street'
    const outside=walk||street
    const room=id.startsWith('floor-')?id.slice(6):''
    const inside=room==='grocery' || room==='laundry' || room==='apartment'
    const shop=id==='face-laundry' || id==='face-grocery'
    if(!track && !outside && !inside && !shop) return g
    const windows=inside?openings.filter(o=>o.room===room):[]
    const colors=g.colors.slice(), p=g.positions
    for(let i=0;i<g.radii.length;i++) {
      const j=i*3,q=i*4,x=p[j],y=p[j+1],z=p[j+2]
      let strength=1,warm=0,cool=0
      if(track) {
        const d=x-head
        if(d>0 && d<8 && Math.abs(z-trackZ)<1+d*.17)
          warm=(1-d/8)*(dusk?144:62)
      } else if(outside) {
        const roof=cover(x,z)
        if(roof>y+.05) strength*=wet?.94:.82
        if(trainShadow(x,y,z)) strength*=wet?.92:.65
        if(walk && z>0) warm+=spill(x,z)*(dusk?108:wet?69:39)
        if((dusk || wet) && x>9 && x<16) {
          // Sodium street light and a longer reflection on wet paving.
          const falloff=(x-12.75)**2*.22+(z+1.9)**2*(wet?.081:.21)
          warm+=clamp(1-falloff)*(wet?93:136)
        }
        if(wet && roof<=y+.05) {
          strength*=.79
          const ripple=Math.sin(x*1.63+Math.sin(z*3.2))+.45*Math.sin(z*5.8)
          cool=clamp(ripple-.3)*57
        }
      } else if(inside) {
        // A sun ray must actually pass through a wall opening. A moving
        // carriage can then interrupt the same patch of light.
        for(const o of windows) {
          const d=(o.z-z)/sz
          const u=x+d*sx,h=y+d*sy
          if(d<0 || u<o.x || u>o.X || h<o.y || h>o.Y) continue
          if(!trainShadow(x,y,z)) warm+=(wet?15:82)*(o.broken?1:.77)
          else strength*=.81
          break
        }
        const lampX=room==='laundry'?4:-8
        const dx=x-(lampX+3*Math.round((x-lampX)/3))
        warm+=clamp(1-dx*dx*.22-(z-8.8)**2*.14)*(dusk?64:24)
      } else if(shop) {
        // Retain emissive lettering in the evening. The darker paint remains matte.
        if(colors[q]+colors[q+1]+colors[q+2]>544 && y>2.54) {
          warm=dusk?72:wet?35:0
          strength=dusk?1.45:1
        } else if(trainShadow(x,y,z)) strength*=.76
      }
      colors[q]=Math.min(255,colors[q]*strength+warm+cool*.58)
      colors[q+1]=Math.min(255,colors[q+1]*strength+warm*.7+cool*.86)
      colors[q+2]=Math.min(255,colors[q+2]*strength+warm*.23+cool)
    }
    return {...g,colors}
  }

  return {trainX,view,shade,effects,sheltered:([x,y,z]:Vec3)=>y<cover(x,z)}
}
