import type { Sector } from '../sectors.ts'
import { Paint, type Vec3 } from './paint.ts'
import { c, extents } from './street.ts'

// Both rows face the avenue. The yard gets the loading shutters, duct runs,
// meters and bulkhead lights. Keep all low surfaces tight to their walls.
function serviceWall(p:Paint,s:Sector,rear:boolean) {
  const [x,z,X,Z]=extents(s)
  const depth=(n:number)=>rear?Z+n:z-n
  const width=X-x, bays=Math.max(1,Math.round(width/5.6)), pitch=width/bays
  const face=(a:number,y:number,w:number,h:number,d:number,color:number,step=.155)=>
    p.sheet([a,y,depth(d)],[w,0,0],[0,h,0],color,step)
  const bar=(a:number,y:number,w:number,d:number,r:number,color:number)=>
    p.line([a,y,depth(d)],[a+w,y,depth(d)],r,color)
  bar(x+.14,2.88,width-.28,.085,.107,c.steel)
  bar(x+.14,.15,width-.28,.05,.135,c.slate)
  for(let i=0;i<bays;i++) {
    const a=x+i*pitch+.28, y=2.61
    const finish=p.random()<.5?c.dark:c.blue
    const w=pitch*.42
    face(a,0,w,2.46,.061,c.ink)
    face(a+.09,0,w-.18,2.31,.1,finish)
    if(i%2===0) {
      for(let k=0;k<12;k++) bar(a+.14,.17+k*.183,w-.28,.118,.048,c.slate)
      bar(a,.11,w,.136,.081,c.iron)
    } else {
      for(let k=0;k<2;k++) {
        const edge=a+.16+k*w*.5
        face(edge,1.35,w*.5-.34,.68,.125,c.silver,.1)
        bar(edge,.88,w*.5-.34,.139,.04,c.amber)
      }
      p.line([a+w/2,.02,depth(.128)],[a+w/2,2.3,depth(.128)],.045,c.ink)
    }
    bar(a+w/2-.41,y,.82,.22,.125,c.iron)
    bar(a+w/2-.3,y-.07,.6,.28,.082,c.butter)
    const u=a+pitch-.8
    p.line([u,0,depth(.1)],[u,6.1,depth(.1)],.111,c.dark)
    for(const h of [.53,1.89,3.25,4.62]) p.dot([u,h,depth(.109)],.134,c.rust)
    const b=a+w+.29
    face(b,1.46,1.13,.77,.065,c.slate)
    for(let j=0;j<5;j++) bar(b+.12,1.57+j*.128,.88,.134,.05,c.steel)
    p.line([b+.18,.66,depth(.105)],[b+.18,1.52,depth(.105)],.031,c.iron)
    p.dot([b+.18,.89,depth(.132)],.132,c.silver)
    bar(b+.18,.66,u-b-.18,.096,.032,c.iron)
  }
}

function laundryLine(p:Paint,x:number,z:number,Z:number,height:number) {
  // A slack line, with each garment clamped to the same curve at two pegs.
  const span=Z-z
  const point=(t:number):Vec3=>[x+.36*t,height-2.6*t*(1-t),z+span*t]
  for(let i=0;i<12;i++) p.line(point(i/12),point((i+1)/12),.022,c.iron)
  const cloth=[c.cream,c.cobalt,c.pink,c.chalk,c.teal,c.copper]
  for(let i=0;i<6;i++) {
    const t=.12+i*.128
    const w=.45+p.random()*.38, h=.61+p.random()*.46
    const a=point(t), b=point(t+w/span)
    const top:Vec3=[b[0]-a[0],b[1]-a[1],w]
    const wind=.14*p.random()-.04
    p.sheet(a,top,[wind,-h,0],cloth[(i+2)%6],.1)
    if(i%2===0) {
      p.line([a[0]+wind,a[1]-h+.11,a[2]],[b[0]+wind,b[1]-h+.11,b[2]],.057,c.butter)
    }
    for(const [u,v,d] of [a,b]) p.line([u,v-.081,d],[u,v+.064,d],.032,c.sand)
  }
}

export function courtyard(p:Paint,yard:Sector,sectors:Sector[]) {
  const [,z,,Z]=extents(yard)
  for(const s of sectors) {
    if (s.kind!=='facade' && s.id!=='laundry' && s.id!=='grocery') continue
    const [x,a,X,b]=extents(s)
    if (a===Z || b===z) serviceWall(p,s,b===z)
    if (b===z) laundryLine(p,x+.55*(X-x),z,Z,4.26+p.random()*.56)
  }
}
