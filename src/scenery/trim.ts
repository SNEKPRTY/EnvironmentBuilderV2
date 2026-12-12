import type { Sector } from '../sectors.ts'
import { Paint } from './paint.ts'
import { c,extents } from './street.ts'

/** Original skyline print, wall clock and a shallow bookshelf beside the couch. */
function livingRoom(p:Paint,x:number,z:number,Z:number,h:number) {
  const b=x+.17
  for(const y of [h+.12,h+.76,h+2.85]) p.line([x+.08,y,z+.08],[x+.08,y,Z-.08],.076,c.plum)
  p.line([x+.1,h+.84,z+.08],[x+.1,h+.84,Z-.08],.036,c.sand)
  const center=z+3.02
  p.sheet([b,h+1.08,center-1.45],[0,1.53,0],[0,0,2.9],c.ink,.117)
  p.sheet([b+.04,h+1.16,center-1.36],[0,1.36,0],[0,0,2.72],c.cream,.093)
  p.sheet([b+.08,h+1.26,center-1.24],[0,1.16,0],[0,0,2.48],c.copper,.095)
  p.cylinder([b+.097,h+2.04,center+.59],[b+.109,h+2.04,center+.59],.24,c.butter,.059)
  for(let i=0;i<12;i++) {
    const d=center-1.22+i*.204,height=.24+p.random()*.4
    p.sheet([b+.135,h+1.29,d],[0,height,0],[0,0,.208],i%3?c.dusk:c.blue,.07)
    for(let j=0;j<height-.13;j+=.134)
      p.dot([b+.154,h+1.38+j,d+.075],.027,p.random()>.6?c.cream:c.cobalt)
    if(i===3) p.line([b+.14,h+1.42,d+.1],[b+.14,h+2.28,d+.1],.033,c.blue)
  }
  const d=Z-2.34
  p.line([b,h+1.22,d-1.08],[b,h+1.22,d+.98],.086,c.ink)
  for(let i=0;i<9;i++) {
    const u=d-.82+i*.108,y=h+1.55+p.random()*.17
    p.line([b+.06,h+1.34,u],[b+.06,y,u],.065,[c.garnet,c.lake,c.copper,c.plum,c.butter][i%5])
    p.dot([b+.12,y-.044,u],.027,c.cream)
  }
  p.box(b-.08,h+1.27,d+.36,b+.17,h+1.51,d+.72,c.brick,.068)
  for(let i=0;i<18;i++) {
    const u=d+.54+p.random()*.37-.18
    p.line([b+.03,h+1.48,d+.54],[b+.23*p.random(),h+1.56+.33*p.random(),u],.053,i%2?c.lime:c.pine)
  }
  p.cylinder([b,h+2.22,d],[b+.07,h+2.22,d],.374,c.wine,.077)
  p.cylinder([b+.08,h+2.22,d],[b+.093,h+2.22,d],.303,c.cream,.057)
  for(let k=0;k<12;k++) p.dot([b+.12,h+2.22+.25*Math.cos(k*Math.PI/6),d+.25*Math.sin(k*Math.PI/6)],.022,c.wine)
  p.line([b+.13,h+2.22,d],[b+.13,h+2.36,d-.099],.027,c.ink)
  p.line([b+.13,h+2.22,d],[b+.13,h+2.34,d+.179],.022,c.ink)
}

function placard(p:Paint,x:number,z:number,top:number,w:number,text:string,color:number) {
  const y=top-.52
  for(const u of [x-.4*w,x+.4*w]) p.line([u,y+.19,z],[u,top,z],.016,c.iron)
  p.box(x-w/2,y-.19,z,x+w/2,y+.19,z+.096,color,.09)
  p.sign(text,x,y,z-.039,w-.15,.23,c.cream)
  p.line([x-w/2,y-.17,z-.024],[x+w/2,y-.17,z-.024],.032,c.amber)
}

function grocery(p:Paint,x:number,X:number,Z:number,top:number,h:number) {
  placard(p,X-2.23,Z-3.69,top,1.36,'CAJA',c.garnet)
  placard(p,x+3.96,Z-4.25,top,1.91,'SNACKS',c.lake)
  // Edge labels, tickets and runners are attached to the shop's centre rack.
  for(let i=0;i<5;i++) {
    const y=h+.095+i*.34
    p.line([x+4.16,y,Z-6],[x+4.16,y,Z-2],.047,c.sand)
    p.line([x+3,y,Z-6.06],[x+4.13,y,Z-6.06],.048,c.sand)
    for(let j=0;j<5;j++) {
      const d=Z-5.75+j*.76
      p.line([x+4.185,y,d],[x+4.185,y,d+.19],.043,j===2?c.amber:c.cream)
      p.line([x+4.23,y,d+.02],[x+4.23,y,d+.12],.014,c.ink)
    }
    p.box(x+3.36,y-.049,Z-6.10,x+3.82,y+.056,Z-6.064,c.amber,.048)
    p.sign(i%2?'2.59':'1.99',x+3.59,y,Z-6.123,.32,.093,c.wine)
  }
  p.line([x+3.04,h+.12,Z-6.11],[x+3.04,h+1.49,Z-6.11],.04,c.iron)
  p.line([x+4.1,h+.12,Z-6.11],[x+4.1,h+1.49,Z-6.11],.04,c.iron)
  for(const a of [X-1.96,X-.96]) {
    p.line([a,top-.13,Z-2],[a,top-.13,Z-5],.058,c.cream)
    p.line([a,top-.18,Z-2],[a,top-.18,Z-5],.041,c.butter)
  }
}

function laundry(p:Paint,x:number,X:number,Z:number,top:number,h:number) {
  // Painted service pipe, wall trim, rate and hours on the washer wall.
  for(const y of [top-.25,top-.18]) {
    p.line([x+.07,y,Z-1.05],[X-.07,y,Z-1.05],.04,y<top-.2?c.lake:c.cobalt)
    for(const a of [x+.06,X-.06]) p.line([a,y,Z-1.05],[a,y,Z-7.52],.045,c.lake)
  }
  const d=Z-.89
  for(const a of [x+1.46,X-1.46]) {
    p.sheet([a-.78,h+1.82,d],[0,.45,0],[1.56,0,0],c.blue,.093)
    p.sign(a<X-2?'3.50':'24 HR',a,h+2.04,d-.083,1.18,.273,c.butter)
  }
  for(let i=0;i<9;i++) {
    const a=x+1+i
    p.line([a-.31,h+.11,Z-1.64],[a+.32,h+.11,Z-1.64],.054,c.grey)
    p.sign(String(i+1),a+.34,h+.994,Z-1.72,.115,.148,c.blue)
  }
  for(const a of [x+.08,X-.08]) {
    p.line([a,h+1.25,Z-7.5],[a,h+1.25,Z],.073,c.teal)
    p.line([a,h+1.36,Z-7.5],[a,h+1.36,Z],.041,c.cobalt)
  }
  // Care instructions on the end wall. Dye samples align with wash cycles.
  p.sheet([x+.16,h+1.53,Z-2.87],[0,.87,0],[0,0,.85],c.chalk,.084)
  for(let k=0;k<3;k++) {
    const y=h+1.72+k*.24
    p.line([x+.19,y,Z-2.78],[x+.19,y,Z-2.38],.032,c.slate)
    p.dot([x+.19,y,Z-2.21],.082,[c.cobalt,c.teal,c.red][k])
  }
  // Measured bottles on the far corner of the folding table.
  for (let k=0;k<3;k++) {
    const a=x+6.21+.29*k,y=h+.94,d=Z-3.79
    const paint=[c.teal,c.orange,c.cobalt][k]
    p.box(a-.102,y,d-.074,a+.102,y+.3,d+.074,paint,.063)
    p.line([a-.027,y+.3,d],[a-.027,y+.384,d],.066,paint)
    p.line([a-.027,y+.399,d],[a-.027,y+.426,d],.049,c.white)
    p.line([a-.062,y+.17,d-.081],[a+.062,y+.17,d-.081],.05,c.cream)
  }
}

export function trim(p:Paint,s:Sector) {
  const [x,z,X,Z]=extents(s)
  const h=s.floor,top=s.ceiling
  if(s.id==='apartment') livingRoom(p,x,z,Z,h)
  if(s.id==='grocery') grocery(p,x,X,Z,top,h)
  if(s.id==='laundry') laundry(p,x,X,Z,top,h)
}
