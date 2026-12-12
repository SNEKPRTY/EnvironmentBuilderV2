import type { Piece, Point, Sector } from '../sectors.ts'
import { Paint, type Vec3 } from './paint.ts'

// Selected colours from Kerrie Lake's Resurrect 64.
export const c = {
  ink:0x2e222f, steel:0x3e3546, slate:0x625565, rust:0x966c6c, sand:0xab947a, plum:0x694f62,
  grey:0x7f708a, silver:0x9babb2, chalk:0xc7dcd0, white:0xffffff,
  wine:0x6e2727, garnet:0xb33831, red:0xea4f36, orange:0xf57d4a, lemon:0xf9c22b, amber:0xfbb954,
  brick:0x9e4539, clay:0xcd683d, copper:0xe6904e, butter:0xfbff86,
  pine:0x165a4c, leaf:0x239063, lime:0x91db69, iron:0x313638, dark:0x374e4a, moss:0x547e64,
  lake:0x0b5e65, teal:0x0b8a8f, mint:0x30e1b9, sea:0x8ff8e2,
  blue:0x323353, dusk:0x484a77, cobalt:0x4d65b4, water:0x4d9be6, sky:0x8fd3ff,
  rose:0xa24b6f, pink:0xed8099, cream:0xfdcbb0,
}

export function extents(s:Sector) {
  const xs=s.loop.map(p=>p[0]), zs=s.loop.map(p=>p[1])
  return [Math.min(...xs),Math.min(...zs),Math.max(...xs),Math.max(...zs)]
}

function inside(loop:Point[],x:number,z:number) {
  let odd=false
  for (let i=0,j=loop.length-1;i<loop.length;j=i++) {
    const a=loop[i],b=loop[j]
    if ((a[1]>z)!==(b[1]>z) && x<a[0]+(b[0]-a[0])*(z-a[1])/(b[1]-a[1])) odd=!odd
  }
  return odd
}

// Disc splats on a shallow floor leave scallops where one colour ends.
// Spend extra samples along the last row on each side of a material join.
// Both rows retain the field radius, avoiding a sunken or broken edge.
function fittedFloor(p:Paint,s:Sector,shade:(x:number,y:number,z:number)=>number|null) {
  const [x,z,X,Z]=extents(s)
  const nx=Math.ceil(6*(X-x)),nz=Math.ceil(6*(Z-z))
  const dx=(X-x)/nx,dz=(Z-z)/nz
  const radius=.528*Math.hypot(dx,dz),y=s.floor
  for(let i=0;i<nx;i++) for(let j=0;j<nz;j++) {
    const u=x+(i+.5)*dx,v=z+(j+.5)*dz
    const rgb=shade(u,y,v)
    if(rgb===null) continue
    p.dot([u,y,v],radius,rgb)
    const cross=shade(u+dx,y,v)!==rgb || shade(u-dx,y,v)!==rgb
    const along=shade(u,y,v+dz)!==rgb || shade(u,y,v-dz)!==rgb
    for(const t of [1/3,2/3]) {
      if(cross && j+1<nz && shade(u,y,v+dz)===rgb) p.dot([u,y,v+t*dz],radius,rgb)
      if(along && i+1<nx && shade(u+dx,y,v)===rgb) p.dot([u+t*dx,y,v],radius,rgb)
    }
  }
}

export function paving(p:Paint,s:Sector) {
  const [x,z,X,Z]=extents(s), y=s.floor
  const road=s.id==='street'||s.id==='rear'
  const tile=s.material==='tile',wood=s.material==='wood'
  const edge=s.id==='sidewalk'
  const shade=(u:number,_y:number,v:number)=>{
    if(!inside(s.loop,u,v) || s.holes?.some(loop=>inside(loop,u,v))) return null
    if(road) {
      if (s.id==='street' && v<-2.25 && v>-6.38)
        return Math.abs(u%1.28)<.255 ? c.iron : c.steel
      return c.slate
    }
    if(tile) return (Math.floor(u-x)+Math.floor(v-z))%2 ? c.chalk : c.silver
    if(wood) return Math.floor((u-x)/.5)%3===1?c.rust:c.sand
    if(edge) {
      const join=(u-x)/1.64
      const slab=(v-z)/1.64
      if (v>Z-.28) return c.grey
      if (Math.abs(join-Math.round(join))<.046||Math.abs(slab-Math.round(slab))<.046) return c.grey
      return c.silver
    }
    return Math.floor(u/3.1+v/5)%4===0?c.grey:c.silver
  }
  const step=s.kind==='step'?.14:edge?.165:road?.28:.23
  const [dx,dz]=s.slope??[0,0]
  const start=y+(x-s.loop[0][0])*dx+(z-s.loop[0][1])*dz
  if(s.kind==='interior' && !s.slope && !s.holes?.length) fittedFloor(p,s,shade)
  else p.sheet([x,start,z],[0,(Z-z)*dz,Z-z],[X-x,(X-x)*dx,0],shade,step)
  if(s.kind==='step') {
    p.sheet([x,y-.2,z],[0,.2,0],[X-x,0,0],c.plum,.095)
    p.line([x,y+.009,z],[X,y+.009,z],.023,c.amber)
  }
  if (road) {
    if(s.id==='street') {
      const pitch=(Z-z)/Math.ceil((Z-z)/step)
      for(let i=x+.05;i<X;i+=.068) p.dot([i,y,Z-.5*pitch],.212,c.slate)
    }
    for(let i=x+.8;i<X-2;i+=3.6) p.line([i,y+.02,z+3.5],[i+1.85,y+.02,z+3.5],.071,c.amber)
    for (const curb of [x+.5,X-5]) for(let i=0;i<6;i++) {
      p.sheet([curb,y+.018,z+.75+i],[0,0,.42],[4.2,0,0],c.chalk,.19)
    }
    for(let i=x+5;i<X;i+=12) {
      p.cylinder([i,y,z+2],[i,y+.012,z+2],.46,c.iron,.12)
      p.ring([i,y+.035,z+2],'y',.36,.03,c.grey)
      for(let k=-2;k<=2;k++) p.line([i-.23,y+.034,z+2+k*.08],[i+.23,y+.034,z+2+k*.08],.018,c.slate)
    }
  }
  if(edge) {
    for (let i=x;i<X-1;i+=1.25) {
      if (i<x+4.8 || i>X-5) continue
      p.line([i,y+.042,z],[i+1.21,y+.042,z],.108,p.random()<.16?c.amber:c.chalk)
    }
    for (const ramp of [x+.65,X-4.75]) {
      p.sheet([ramp,y+.027,z+.05],[0,0,.56],[3.9,0,0],c.copper,.14)
      for(let i=0;i<18;i++) for (let j=0;j<3;j++)
        p.dot([ramp+i*.21+.15,y+.05,z+.14+j*.16],.036,c.amber)
    }
  }
}

export function woodCrate(p:Paint,x:number,y:number,z:number,width:number,fruit:number) {
  for(const i of [0,width]) for(const j of [0,width]) p.line([x+i,y,z+j],[x+i,y+.32,z+j],.04,c.rust)
  for(let j=0;j<3;j++) {
    const h=y+j*.106+.043
    for(const a of [0,width]) {
      p.line([x+a,h,z],[x+a,h,z+width],.044,c.copper)
      p.line([x,h,z+a],[x+width,h,z+a],.044,c.copper)
    }
  }
  for(let i=.06;i<width;i+=.106) for(let j=.06;j<width;j+=.105) {
    p.dot([x+i,y+.30+.07*p.random(),z+j],.07,p.random()<.19?c.leaf:fruit)
  }
}

function produce(p:Paint,b:Piece['bounds']) {
  const [x,y,z,X,,Z]=b
  p.box(x,y,z,X,y+.46,Z,c.plum)
  for(let i=0;i<2;i++) for(let j=0;j<2;j++) {
    woodCrate(p,x+.05+i*.48,y+.46+j*.26,z+.04+j*.45,.4,[c.lime,c.orange,c.red,c.lemon][2*i+j])
  }
  p.box(x+.25,y+.64,z-.03,x+.77,y+.85,z,c.butter,.06)
  p.sign('2 / 1',x+.51,y+.75,z-.052,.43,.16,c.wine)
}

function bus(p:Paint,b:Piece['bounds']) {
  const [x,y,z,X,Y,Z]=b
  for(const i of [x+.08,X-.08]) for(const j of [z+.09,Z-.09])
    p.line([i,y,j],[i,Y-.06,j],.057,c.iron)
  p.box(x,Y-.12,z,X,Y,Z,c.lake,.145)
  p.box(x+.03,y+.1,z,X-.03,y+.25,z+.05,c.moss)
  p.box(x+.16,y+.46,z+.17,X-.24,y+.56,z+.57,c.copper,.1)
  for (const i of [x+.26,X-.34]) p.box(i-.04,y,z+.32,i+.04,y+.5,z+.46,c.dark,.08)
  p.box(x+.12,y+.78,z,x+.92,y+2.25,z+.08,c.chalk,.1)
  for(let i=0;i<6;i++) {
    const at=y+.92+.2*i
    p.line([x+.24,at,z+.1],[x+.76,at,z+.1],.026,i%2?c.cobalt:c.teal)
    p.dot([x+.25,at,z+.11],.047,c.orange)
  }
  p.sign('Q 58',x+.52,y+2.1,z+.12,.72,.16,c.blue,true)
  p.box(x,Y-.38,Z-.1,X,Y-.11,Z,c.blue,.12)
  p.sign('ORCHARD AV',x+1.5,Y-.245,Z+.03,2.8,.22,c.white,true)
}

function column(p:Paint,b:Piece['bounds']) {
  const [x,y,z,X,Y,Z]=b
  p.box(x,y,z,X,Y,Z,c.dark,.18)
  for (const i of [x,X]) for(const j of [z,Z]) {
    p.line([i,y,j],[i,Y,j],.053,c.moss)
    for(let h=.52;h<Y-.5;h+=.31) p.dot([i,h,j],.059,c.sand)
  }
  for(const h of [y+.1,y+.29,Y-.38,Y-.18]) p.box(x-.045,h,z-.045,X+.045,h+.13,Z+.045,c.iron,.125)
  for(let i=0;i<5;i++) {
    const sign=i%2?c.iron:c.amber
    p.line([x,.65+i*.17,z-.01],[X,.84+i*.17,z-.01],.071,sign)
    p.line([x,.65+i*.17,Z+.01],[X,.84+i*.17,Z+.01],.071,sign)
  }
  const mid=(x+X)/2, depth=(z+Z)/2
  for(const s of [-1,1]) p.line([mid,Y-1.25,depth],[mid+s*1.3,Y-.18,depth],.112,c.dark)
}

export function streetPart(p:Paint,piece:Piece) {
  const b=piece.bounds, [x,y,z,X,Y,Z]=b
  const mid=(x+X)/2, depth=(z+Z)/2
  if(piece.id.startsWith('tree-')) tree(p,piece)
  if(piece.id==='lamp-central') {
    p.line([mid,y,depth],[mid,Y,depth],.072,c.iron)
    p.line([mid,y,depth],[mid,.74,depth],.144,c.dark)
    p.line([mid,Y-.39,depth],[mid,Y+.17,depth-.53],.064,c.dark)
    p.line([mid,Y+.17,depth-.53],[mid,Y+.17,depth-1.2],.069,c.dark)
    p.box(mid-.16,Y,depth-1.49,mid+.16,Y+.19,depth-.86,c.moss,.126)
    p.line([mid,Y-.035,depth-1.41],[mid,Y-.035,depth-.99],.092,c.butter)
    p.box(mid-.77,2.68,depth-.09,mid+.77,3.09,depth+.09,c.pine,.108)
    p.sign('ORCHARD',mid,2.9,depth-.137,1.42,.24,c.chalk)
    p.sign('ORCHARD',mid,2.9,depth+.137,1.42,.24,c.chalk,true)
    p.box(x,1.4,z,X,1.86,Z,c.chalk,.11)
    for(let i=0;i<3;i++) p.line([x+.03,1.52+i*.094,z],[X-.03,1.52+i*.094,z],.022,i===2?c.garnet:c.rust)
  }
  if(piece.id==='hydrant') {
    p.cylinder([mid,y,depth],[mid,Y-.08,depth],.134,c.red,.057)
    p.dot([mid,Y-.12,depth],.135,c.garnet)
    p.cylinder([x,y+.46,depth],[X,y+.46,depth],.09,c.garnet,.045)
    for(const h of [.06,.22,.59]) p.ring([mid,h,depth],'y',.134,.032,c.wine)
    p.dot([mid,Y,depth],.052,c.amber)
  }
  if(piece.id==='grocery-produce') produce(p,b)
  if(piece.id==='bus-stop') bus(p,b)
  if(piece.id.startsWith('column-')) column(p,b)
}

export function rail(p:Paint,sector:Sector) {
  const [x,z,X,Z]=extents(sector),y=sector.floor
  p.sheet([x,y,z],[0,0,Z-z],[X-x,0,0],c.iron,.23)
  for (let i=x+.3;i<X;i+=.67) {
    p.line([i,y-.15,z],[i,y-.15,Z],.135,c.dark)
    p.line([i,y+.06,z+.38],[i,y+.06,Z-.38],.109,c.rust)
  }
  for (const depth of [z+.1,Z-.1]) {
    p.sheet([x,y-.65,depth],[X-x,0,0],[0,.77,0],c.dark,.24)
    for (const h of [y-.68,y+.09,y+.76]) p.line([x,h,depth],[X,h,depth],h>y+.1?.04:.084,c.moss)
    for (let i=x;i<X-1.2;i+=1.2) {
      p.line([i,y-.63,depth],[i,y+.76,depth],.052,c.iron)
      p.line([i,y-.62,depth],[i+1.18,y+.1,depth],.047,c.moss)
      p.dot([i,y-.55,depth],.066,c.rust)
    }
  }
  for (const depth of [z+1.28,Z-1.28])
    p.line([x,y+.19,depth],[X,y+.19,depth],.078,c.silver)
}

export function train(p:Paint,sector:Sector) {
  const [,,,Z]=extents(sector)
  const z=Z-2, y=sector.floor+.88, x=-8, X=12
  p.box(x,y,z-1.42,X,y+2.46,z+1.42,c.silver,.195)
  p.box(x+.1,y+2.42,z-1.24,X-.1,y+2.67,z+1.24,c.chalk,.28)
  p.box(x+.3,y-.25,z-1.18,X-.3,y,z+1.18,c.iron,.28)
  for (const i of [x+1,x+2.7,X-2.7,X-1]) {
    p.cylinder([i,y-.32,z-.87],[i,y-.32,z+.87],.31,c.ink,.13)
  }
  for(const end of [x,X]) {
    const dx=(end===x?-1:1)*.078
    for(const side of [-1,1]) {
      const a=z+side*.85
      p.sheet([end+dx,y+1.2,a-.3],[0,.91,0],[0,0,.6],c.blue,.095)
      p.dot([end+dx,y+.48,a],.12,end===x?c.red:c.butter)
    }
    p.box(end-.09,y+.4,z-.35,end+.09,y+2.24,z+.35,c.dark,.12)
  }
  for (const side of [-1,1]) {
    const depth=z+side*1.42
    for(const h of [.25,.4,.55]) p.line([x,y+h,depth],[X,y+h,depth],.048,c.grey)
    p.line([x,y+.78,depth],[X,y+.78,depth],.113,c.cobalt)
    p.line([x,y+2.3,depth],[X,y+2.3,depth],.087,c.dark)
    for (let i=0;i<12;i++) {
      const a=x+.27+i*1.63
      const pt=(dx:number,h:number,offset:number):Vec3=>[a+dx,y+h,depth+offset*side]
      const door=i%3===1
      if(door) {
        p.sheet(pt(0,.04,.06),[1.38,0,0],[0,2.14,0],c.grey,.122)
        p.line(pt(.69,.05,.1),pt(.69,2.17,.1),.031,c.ink)
      }
      for(const j of door?[0,.7]:[0]) {
        const w=door?.46:1.21
        p.sheet(pt(.1+j,1.07,.11),[w,0,0],[0,.92,0],c.blue,.108)
        p.sheet(pt(.15+j,1.2,.14),[w-.1,0,0],[0,.65,0],i%4===0?c.amber:c.dusk,.096)
        p.line(pt(.13+j,1.72,.18),pt(j+w,1.83,.18),.033,c.sky)
      }
    }
    p.dot([x+.29,y+1,depth+.1*side],.245,c.orange)
    p.sign('M',x+.29,y+1,depth+.18*side,.26,.31,c.white,side===1)
  }
}

function tree(p:Paint,piece:Piece) {
  const [x,y,z,X,Y,Z]=piece.bounds, a=(x+X)/2,b=(z+Z)/2
  p.box(x,y,z,X,y+.2,Z,c.dark,.12)
  p.box(x+.08,y+.2,z+.08,X-.08,y+.23,Z-.08,c.plum,.12)
  p.line([a,y+.22,b],[a+.065,Y,b],.148,c.plum)
  p.line([a-.078,y+.22,b-.065],[a-.024,Y,b-.067],.068,c.rust)
  for(let i=0;i<8;i++) {
    const t=Math.PI*i/4, r=1.06+p.random()*.42
    const end:Vec3=[a+Math.cos(t)*r*.68,Y+1.03+p.random()*.37,b+.49*Math.sin(t)*r]
    p.line([a+.065,Y-.33+p.random()*.41,b],end,.061,c.plum)
    const crown:Vec3=[a+Math.cos(t)*r,end[1]+.34,b+Math.sin(t)*r*.79]
    for(let j=0;j<63;j++) {
      const angle=p.random()*Math.PI*2
      const h=p.random()*2-1, radius=Math.sqrt(1-h*h)*(.48+p.random()*.49)
      const nx=Math.cos(angle),nz=Math.sin(angle)
      const light=h+.28*nx-.6*nz+.41*p.random()
      p.dot([crown[0]+nx*radius,crown[1]+h*.91,crown[2]+nz*radius],.19+p.random()*.19,
        light<-.28?c.dark:light<.61?c.pine:light<1.28?c.leaf:c.lime,
        [nx*Math.sqrt(1-h*h),h,nz*Math.sqrt(1-h*h)])
    }
  }
}
