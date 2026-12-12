import type { Piece,Sector,Portal } from '../sectors.ts'
import {Paint} from './paint.ts'
import {c,extents} from './street.ts'

function frame(p:Paint,x:number,y:number,z:number,X:number,Y:number,r:number,color:number) {
  for(const a of [x,X]) p.line([a,y,z],[a,Y,z],r,color)
  for(const b of [y,Y]) p.line([x,b,z],[X,b,z],r,color)
}

export function moving(p:Paint,piece:Piece) {
  const [x,y,z,X,Y,Z]=piece.bounds, d=(z+Z)/2
  switch(piece.kind) {
    case 'panel':
    case 'door': {
      const door=piece.kind==='door'
      frame(p,x,y,d,X,Y,door?.055:.024,door?c.dark:c.silver)
      // Clear glazing with narrow diagonal reflected highlights.
      for(const a of [.14,.23,.69]) {
        const i=x+(X-x)*a
        p.line([i,y+.44,z],[i+.33,Y-.21,z],.014,c.sky)
      }
      if(door) {
        p.box(x,y,z,X,y+.32,Z,c.moss,.09)
        p.line([x+.19,y+.78,z-.035],[x+.19,y+1.32,z-.035],.032,c.amber)
        p.box(X-.73,y+1.4,z,X-.19,y+1.74,Z,c.pine,.08)
        p.sign('OPEN',X-.46,y+1.57,z-.04,.48,.18,c.butter)
        p.line([x,y+.4,z],[X,y+.4,z],.025,c.mint)
      } else {
        for(const i of [x+.47,X-.36]) p.line([i,Y-.1,d],[i,Y-.37,d],.009,c.ink)
        p.box(x+.19,Y-.65,d,x+.82,Y-.31,Z,c.amber,.088)
        p.sign('2.99',x+.51,Y-.46,z-.011,.54,.22,c.wine)
      }
      break
    }
    case 'partition':
      for(let i=0;i<12;i++) {
        const a=x+i*(X-x)/12
        p.box(a,y,z,a+(X-x)/12-.014,Y,Z,i%3?c.rust:c.sand,.12)
        p.line([a,y,z-.016],[a,Y,z-.016],.017,c.plum)
      }
      for(const h of [y+.32,Y-.34]) p.line([x,h,z],[X,h,z],.063,c.wine)
      p.line([x,y+.32,z-.06],[X,Y-.34,z-.06],.063,c.clay)
      p.line([X,y+.32,z-.06],[x,Y-.34,z-.06],.063,c.clay)
      break
    case 'support':
      p.cylinder([(x+X)/2,y,d],[(x+X)/2,Y,d],(X-x)/2,c.pine,.056)
      for(const h of [y+.13,Y-.16]) p.ring([(x+X)/2,h,d],'y',.063,.026,c.amber)
      break
    case 'canopy':
      for(let i=0;i<16;i++) {
        const a=x+(X-x)*i/16,w=(X-x)/16
        const stripe=i%2?c.cream:c.red
        p.sheet([a,y+.08,z],[0,Y-y-.08,Z-z],[w,0,0],stripe,.105)
        p.sheet([a,y,z],[0,.11,0],[w,0,0],stripe,.065)
        p.dot([a+w/2,y+.051,z],.11,stripe,[0,0,-1])
      }
      // Lower rails and diagonal struts belong to the detaching section.
      for(const a of [x+.12,X-.12]) {
        p.line([a,y,z],[a,y,Z],.037,c.dark)
        p.line([a,y,z],[a,Y,Z],.041,c.pine)
      }
      break
  }
}

// Leave openings in the shell, including in reverse views. Moving panes and
// doors own their frames, so there is no static glazing behind them.
type Opening=[number,number,number,number]
function frontage(p:Paint,x:number,X:number,z:number,y:number,Y:number,holes:Opening[],body:number) {
  function fill(a:number,A:number,b:number,B:number) {
    if(A<=a || B<=b) return
    // The courses share an origin on both sides of an opening.
    const highlight=body===c.silver?c.chalk:body===c.brick?c.clay:c.sand
    p.sheet([a,b,z],[0,B-b,0],[A-a,0,0],body,.14)
    for(let row=0;row*.168<Y-y;row++) {
      const h=y+row*.168+.083
      if(h<b+.07 || h>B-.07) continue
      for(let u=x+(row%2)*.18;u<X;u+=.36) {
        if(u<a+.04 || u+.33>A || p.random()>.085) continue
        p.line([u+.05,h,z-.047],[u+.29,h,z-.047],.067,p.random()<.59?highlight:c.plum)
      }
    }
  }
  let edge=x
  for(const [a,A,b,B] of holes.sort((u,v)=>u[0]-v[0])) {
    fill(edge,a,y,Y)
    fill(a,A,y,b)
    fill(a,A,B,Y)
    frame(p,a,b,z-.045,A,B,.055,c.dark)
    if (b>y+.2) p.box(a-.08,b-.12,z-.14,A+.08,b,z+.04,c.plum,.115)
    edge=A
  }
  fill(edge,X,y,Y)
}

function hanging(p:Paint,x:number,y:number,z:number,w:number,h:number,text:string,color:number) {
  for(const a of [x-w*.38,x+w*.38]) p.line([a,y+h*.5,z],[a,y+h,z],.018,c.steel)
  p.box(x-w/2,y-h/2,z,x+w/2,y+h/2,z+.08,color,.1)
  p.sign(text,x,y,z-.05,w*.88,h*.71,c.white)
}

function windows(s:Sector,portals:Portal[]):Opening[] {
  return portals.filter(h=>h.kind==='window' && h.to===s.id && h.from==='sidewalk')
    .map(h=>[Math.min(h.a[0],h.b[0]),Math.max(h.a[0],h.b[0]),h.bottom,h.top])
}

export function storefront(p:Paint,sector:Sector,pieces:Piece[],portals:Portal[]) {
  const [x,z,X,Z]=extents(sector), {floor,ceiling}=sector
  const grocery=sector.id==='grocery'
  const [a,b,,A,B]=pieces.find(q=>q.id==='door-'+sector.id)!.bounds
  const holes:Opening[]=[[a,A,b,B],...windows(sector,portals)]
  const wall=grocery?c.rust:c.silver
  frontage(p,x,X,z,0,ceiling,holes,wall)
  p.sheet([x,0,Z],[X-x,0,0],[0,ceiling,0],wall,.22)
  p.sheet([x,ceiling,z],[X-x,0,0],[0,0,Z-z],c.sand,.245)
  p.sheet([X,0,z],[0,ceiling,0],[0,0,Z-z],wall,.21)
  p.sheet([a,0,z],[0,floor,0],[A-a,0,0],c.moss,.1)
  p.line([a,floor,z],[A,floor,z],.027,c.lemon)
  if(grocery) {
    const side=(from:number,to:number,y:number,Y:number)=>
      p.sheet([x,y,from],[0,0,to-from],[0,Y-y,0],c.rust,.175)
    const corner=portals.find(h=>h.kind==='window' && h.to===sector.id && h.from==='west')
    if (corner) {
      const {bottom,top}=corner
      const from=Math.min(corner.a[1],corner.b[1]), to=Math.max(corner.a[1],corner.b[1])
      side(z,from,0,ceiling)
      side(from,to,0,bottom)
      side(from,to,top,ceiling)
      side(to,Z,0,ceiling)
      for(const i of [from,(from+to)/2,to]) p.line([x,bottom,i],[x,top,i],.051,c.pine)
      p.line([x,bottom,from],[x,bottom,to],.076,c.dark)
    } else side(z,Z,0,ceiling)
    for(const a of [x+.18,x+.43,X-.24]) p.line([a,.04,z-.105],[a,2.65,z-.105],.047,c.pine)
    p.box(x-.03,2.84,z-.19,X,3.78,z+.04,c.pine,.135)
    frame(p,x+.1,2.88,z-.24,X-.1,3.72,.041,c.amber)
    p.sign('LUNA MARKET',-5,3.32,z-.29,8.6,.7,c.butter)
    p.box(-3.83,2.49,z-.17,-.42,2.83,z-.02,c.garnet,.11)
    p.sign('ABARROTES',-2.13,2.66,z-.225,3,.28,c.white)
    p.box(-5.3,.4,z-.05,-4.1,2.21,z+.02,c.cream,.12)
    for(let i=0;i<3;i++) {
      const h=.7+i*.59
      p.sign(['FRUTA','CAFÉ','PAN'][i],-4.7,h,z-.1,1,.27,c.wine)
      p.line([-5.11,h-.2,z-.11],[-4.26,h-.2,z-.11],.023,c.clay)
    }
    hanging(p,-1.21,1.93,z-.18,1.21,.52,'ATM',c.teal)
    // Neighbours' flyers tucked into a shared board below the cash sign.
    p.box(-1.84,.72,z-.07,-.57,1.51,z,c.plum,.12)
    p.sheet([-1.77,.83,z-.093],[0,.61,0],[.64,0,0],c.cream,.072)
    p.sign('MUSIC',-1.45,1.31,z-.124,.57,.14,c.wine)
    p.sign('5 PM',-1.45,.96,z-.124,.49,.15,c.wine)
    for(const h of [1.11,1.17]) p.line([-1.69,h,z-.118],[-1.22,h,z-.118],.015,c.clay)
    p.sheet([-1.03,.87,z-.1],[0,.55,0],[.37,0,0],c.butter,.064)
    p.sign('ROOM',-.845,1.3,z-.129,.34,.1,c.blue)
    for (let i=0;i<4;i++) {
      const a=-.999+i*.09
      p.line([a,.84,z-.128],[a,1.06,z-.128],.012,c.blue)
    }
  } else {
    p.sheet([x,0,z],[0,0,Z-z],[0,ceiling,0],c.silver,.21)
    for(const [u,U,b,B] of holes.filter(h=>h[2]>.5)) {
      p.line([(u+U)/2,b,z],[(u+U)/2,B,z],.031,c.steel)
      p.line([u+.12,b+.06,z],[u+.63,B-.23,z],.022,c.sky)
    }
    p.box(x,2.57,z-.22,X,3.62,z+.02,c.lake,.155)
    p.line([x,3.53,z-.26],[X,3.53,z-.26],.054,c.mint)
    p.sign('WASH & FOLD',x+4.05,3.08,z-.31,7.48,.72,c.chalk)
    p.box(X-1.98,2.64,z-.26,X-.1,3.46,z-.19,c.cobalt,.122)
    p.sign('洗衣',X-1.04,3,z-.32,1.72,.58,c.white)
    p.line([x,2.58,z-.23],[X,2.58,z-.23],.068,c.cobalt)
    p.sign('24 H',x+1.62,1.74,z-.02,1.64,.44,c.lemon)
    for (let i=0;i<3;i++) p.line([A+.47,.88+i*.091,z],[X-.5,.88+i*.091,z],.035,[c.cobalt,c.water,c.mint][i])
    hanging(p,X-1.09,1.78,z-.12,1.19,.44,'LIBRE',c.teal)
  }
}

export function stairs(p:Paint,sector:Sector) {
  const [x,z,X]=extents(sector)
  const landing=10
  for(const i of [x+.14,X-.14]) {
    p.line([i,.84,z+.36],[i,4.05,landing],.052,c.copper)
    for(let j=0;j<5;j++) {
      const t=j/4,y=t*3.2,d=z+.36+(landing-z-.36)*t
      p.line([i,y,d],[i,y+.87,d],.032,c.dark)
    }
  }
  p.sheet([x,0,12],[X-x,0,0],[0,6.2,0],c.plum,.21)
  p.sheet([x,2.6,z],[0,3.6,0],[X-x,0,0],c.plum,.17)
  p.box(x+.24,2.69,z-.14,X-.24,3.22,z,c.ink,.15)
  p.sign('38-04',x+1,2.94,z-.19,1.12,.36,c.amber)
  p.line([x+.4,2.56,z+.05],[X-.4,2.56,z+.05],.05,c.butter)
  p.sheet([x,6.2,z],[X-x,0,0],[0,0,12-z],c.sand,.21)
}

export function apartment(p:Paint,s:Sector,portals:Portal[]) {
  const [x,z,X,Z]=extents(s)
  const openings=windows(s,portals)
  frontage(p,x,X,z,3,6.2,openings,c.brick)
  for(const [a,A,b,B] of openings) {
    p.line([a,5.05,z],[A,5.05,z],.033,c.sand)
    p.line([a,5.66,z],[A,5.66,z],.09,c.rust)
    for(const i of [a+.08,A-.08]) p.line([i,b,z+.04],[i,B,z+.04],.087,c.cream)
    if(a<-6) {
      p.box(a+.21,b-.04,z-.34,A-.21,b+.22,z,c.clay,.117)
      for(let i=0;i<18;i++) p.dot([a+.23+p.random()*1.05,b+.22+.21*p.random(),z-.18],.099,i%3?c.moss:c.lime)
    }
  }
  p.sheet([x,3.06,z],[0,0,Z-z],[0,3.14,0],c.rust,.216)
  p.sheet([X,3.06,z],[0,3.14,0],[0,0,10.25-z],c.sand,.213)
  p.sheet([X,3.06,11.75],[0,3.14,0],[0,0,.25],c.sand,.13)
  p.sheet([X,5.5,10.25],[0,.7,0],[0,0,1.5],c.sand,.13)
  p.sheet([x,3,Z],[X-x,0,0],[0,3.2,0],c.rust,.24)
  p.sheet([x,6.2,z],[X-x,0,0],[0,0,Z-z],c.sand,.24)
}
