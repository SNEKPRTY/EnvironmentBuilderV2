import type { Piece, Point, Sector } from '../sectors.ts'
import { Paint, type Vec3 } from './paint.ts'
import { buildHydrant, buildStreetLamp, buildTree } from '../anatomy/street.ts'
import { buildElevatedRail, buildRailColumn, buildSubwayTrain } from '../anatomy/transit.ts'
import { c, extents } from './colors.ts'

export { c, extents }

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

// Only permanent objects leave baked contact shade. In particular, moving
// panes, the support and the breakaway canopy must not leave a silhouette.
function walkShade(u:number,v:number,front:number,fixtures:Piece[]) {
  for(const piece of fixtures) {
    const [x,,z,X,Y,Z]=piece.bounds
    if(u<x-1.7 || u>X+3) continue
    if(u>x-.15 && u<X+.15 && v>z-.14 && v<Z+.14) return c.slate
    const dx=u-(x+X)/2,dz=v-(z+Z)/2
    if(piece.id.startsWith('tree-')){
      // Openings in overlapping crowns let flecks of light through.
      const d=((dx-1.04)/2.17)**2+((dz-1.39)/1.64)**2
      if(d<.81+.2*Math.sin(dx*6+dz*3)) {
        return Math.sin(dx*9+dz*5)+Math.cos(dz*9-dx*7)>1.22?c.silver:c.grey
      }
    } else if(dz>0 && dz<Y*.78 && Math.abs(dx-.53*dz)<(X-x)/2+.07) return c.grey
  }
  if(v>front-.3) return c.grey
  return c.silver
}

function pavementDetail(p:Paint,s:Sector,fixtures:Piece[],step:number) {
  const [x,z,X,Z]=extents(s),y=s.floor
  // Saw cuts and patched joints stay much narrower than the floor samples.
  // Leave the sunlit area in front of each shop clear for the actors.
  for(let a=x+.7;a<X;a+=2.34) {
    p.line([a,y+.133,z+.12],[a,y+.133,Z-.09],.048,c.grey)
    if(p.random()>.42) {
      const b=z+.29+p.random()*.72
      p.line([a,y+.133,b],[a+.29,y+.133,b+.24],.024,c.grey)
      p.line([a+.29,y+.133,b+.24],[a+.3,y+.133,b+.46],.024,c.grey)
    }
  }
  // Center the long seams on a row of floor splats, preventing a sawtooth
  // edge where the seams cross the discs at an oblique viewing angle.
  const pitch=(Z-z)/Math.ceil((Z-z)/step)
  for(const b of [z+2.5*pitch,Z-9.5*pitch]) {
    p.line([x,y+.136,b],[X,y+.136,b],.041,c.grey)
  }
  for(const piece of fixtures.filter(f=>f.id.startsWith('tree-'))){
    const [a,,b,A,,B]=piece.bounds
    for(let j=0;j<28;j++){
      const u=(a+A)*.5+3.3*(p.random()-.5),v=(b+B)*.5+1.62*p.random()
      if(v>Z-.21 || (u>a && u<A && v<B)) continue
      p.dot([u,y+.107,v],.039+p.random()*.029,[c.copper,c.moss,c.sand,c.amber][j%4])
    }
  }
}

export function paving(p:Paint,s:Sector,pieces:Piece[]=[]) {
  const [x,z,X,Z]=extents(s), y=s.floor
  const road=s.id==='street'||s.id==='rear'
  const tile=s.material==='tile',wood=s.material==='wood'
  const edge=s.id==='sidewalk'
  const fixtures=edge?pieces.filter(f=>f.region===s.region && f.kind==='solid')
    .sort((a,b)=>a.id<b.id?-1:1):[]
  const shade=(u:number,_y:number,v:number)=>{
    if(!inside(s.loop,u,v) || s.holes?.some(loop=>inside(loop,u,v))) return null
    if(road) {
      if (s.id==='street' && v<-2.25 && v>-6.38)
        return Math.abs(u%1.28)<.255 ? c.iron : c.steel
      return c.slate
    }
    if(tile) return (Math.floor(u-x)+Math.floor(v-z))%2 ? c.chalk : c.silver
    if(wood) return Math.floor((u-x)/.5)%3===1?c.rust:c.sand
    if(edge) return walkShade(u,v,Z,fixtures)
    return Math.floor(u/3.1+v/5)%4===0?c.grey:c.silver
  }
  const step=s.kind==='step'?.14:edge?.215:road?.28:.23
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
    if(!s.slope && !s.holes?.length) pavementDetail(p,s,fixtures,step)
    for (let i=x;i<X-1;i+=1.25) {
      if (i<x+4.8 || i>X-5) continue
      p.line([i,y+.131,z+.02],[i+1.21,y+.131,z+.02],.101,p.random()<.16?c.amber:c.chalk)
    }
    // Cast-iron storm grates inset parallel to the kerb.
    for(let a=x+5;a<X-4;a+=9.6) {
      p.sheet([a,y+.103,z+.1],[0,0,.31],[.89,0,0],c.iron,.09)
      for(let j=0;j<9;j++) p.line([a+.05+j*.1,y+.133,z+.11],[a+.05+j*.1,y+.133,z+.39],.022,c.slate)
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

export function streetPart(p:Paint,piece:Piece) {
  const b=piece.bounds
  if(piece.id.startsWith('tree-')) buildTree(p,piece)
  if(piece.id==='lamp-central') buildStreetLamp(p,piece)
  if(piece.id==='hydrant') buildHydrant(p,piece)
  if(piece.id==='grocery-produce') produce(p,b)
  if(piece.id==='bus-stop') bus(p,b)
  if(piece.id.startsWith('column-')) buildRailColumn(p,piece)
}

export function rail(p:Paint,sector:Sector) {
  buildElevatedRail(p,sector)
}

export function train(p:Paint,sector:Sector) {
  buildSubwayTrain(p,sector)
}
