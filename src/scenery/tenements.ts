import {Paint} from './paint.ts'
import {c} from './street.ts'

/** Sashes, sills, partly drawn curtains and window AC in a recessed reveal. */
function windowBay(p:Paint,x:number,y:number,z:number,size:number,dir:number) {
  const a=x-size/2, d=(n:number)=>z+dir*n
  const lit=p.random()<.26
  p.sheet([a,y,z],[0,1.59,0],[size,0,0],c.ink,.2)
  p.sheet([a+.105,y+.18,d(.075)],[0,1.27,0],[size-.21,0,0],lit?c.amber:c.blue,.155)
  for(const i of [a,a+size]) p.line([i,y,d(.075)],[i,y+1.56,d(.075)],.067,c.plum)
  p.line([a,y+.88,d(.11)],[a+size,y+.88,d(.11)],.042,c.sand)
  p.line([a-.08,y+.02,d(.146)],[a+size+.08,y+.02,d(.146)],.108,c.sand)
  p.line([a-.03,y+1.6,d(.09)],[a+size+.03,y+1.6,d(.09)],.105,c.plum)
  if (p.random()<.42) {
    const y0=y+.93+.33*p.random()
    p.sheet([a+.08,y0,d(.13)],[0,y+1.51-y0,0],[size-.16,0,0],lit?c.butter:c.silver,.12)
  }
  if (p.random()<.21) {
    const edge=dir>0?d(.18):d(.49)
    p.box(x-.38,y+.08,edge,x+.38,y+.54,edge+.31,c.silver,.127)
    for(let i=0;i<4;i++) p.line([x-.24,y+.22+i*.073,d(.516)],[x+.26,y+.22+i*.073,d(.516)],.022,c.slate)
  } else if(p.random()<.16) {
    p.line([x-.26,y+.18,d(.24)],[x+.26,y+.18,d(.24)],.116,c.clay)
    for(let j=0;j<11;j++) p.dot([x-.24+p.random()*.46,y+.33+.3*p.random(),d(.23)],.117,j%2?c.leaf:c.lime)
  }
}

function fireEscape(p:Paint,x:number,y:number,z:number,levels:number) {
  for(let k=0;k<levels;k++) {
    const h=y+3*k
    p.sheet([x-1.9,h,z-.94],[0,0,.94],[3.8,0,0],c.iron,.17)
    for(const a of [x-1.83,x+1.83]) {
      p.line([a,h-.57,z],[a,h,z-.86],.051,c.steel)
      p.line([a,h+.84,z-.94],[a,h+.84,z],.053,c.iron)
    }
    for(const a of [h,h+.84]) p.line([x-1.94,a,z-.94],[x+1.94,a,z-.94],.058,c.iron)
    for(let i=0;i<=19;i++) {
      const a=x-1.9+i*.2
      p.line([a,h,z-.94],[a,h+.85,z-.94],.031,c.iron)
    }
    if(k+1===levels) break
    const dir=k%2?-1:1
    for(const a of [z-.91,z-.43]) {
      p.line([x+1.33*dir,h,a],[x-1.33*dir,h+3,a],.055,c.iron)
      p.line([x+1.33*dir,h+.8,a],[x-1.33*dir,h+3.8,a],.042,c.iron)
    }
    for(let j=0;j<12;j++) {
      const at = x+(1.33-j*.22)*dir
      p.line([at,h+j*.25,z-.91],[at,h+j*.25,z-.43],.073,c.iron)
    }
  }
}

// Low parapets, chimney pots and VHF aerials break up the flat tar roofs
// above the two hero shops. Kept in their parent buildings' regions.
export function roofline(p:Paint,x:number,X:number,z:number,Z:number,top:number,walkup:boolean) {
  for(const a of [x,X]) p.line([a,top+.18,z],[a,top+.18,Z],.17,c.plum)
  p.line([x,top+.22,Z],[X,top+.22,Z],.16,c.plum)
  p.line([x,top+.27,z-.19],[X,top+.27,z-.19],.082,c.sand)
  for(let a=x+.19;a<X;a+=.48) p.line([a,top-.37,z-.12],[a,top-.1,z-.19],.081,c.sand)
  const a=walkup?X-2.55:x+1.38,b=Z-2.68
  p.box(a,top,b,a+1.35,top+1.47,b+.88,c.brick,.23)
  p.box(a-.14,top+1.41,b-.12,a+1.49,top+1.59,b+1,c.sand,.21)
  for(const d of [.34,1.02]){
    p.line([a+d,top+1.64,b+.44],[a+d,top+1.99,b+.44],.166,c.clay)
    p.ring([a+d,top+2.04,b+.44],'y',.162,.05,c.plum)
  }
  const mast=walkup?X-1.02:X-2.16
  p.line([mast,top,z+2],[mast,top+2.5,z+2],.049,c.iron)
  p.line([mast-.89,top+2.37,z+2],[mast+.89,top+2.37,z+2],.035,c.steel)
  for(let i=0;i<5;i++) {
    const u=mast-.82+.41*i,d=.63-i*.08
    p.line([u,top+2.37,z+2-d],[u,top+2.37,z+2+d],.025,c.steel)
  }
  if(walkup) {
    p.box(X-3,top,z+2.6,X-1.1,top+.43,z+4.01,c.dark,.22)
    p.sheet([X-2.88,top+.53,z+2.73],[0,0,1.16],[1.68,0,0],c.water,.143)
    for(const i of [0,.56,1.12,1.68]) p.line([X-2.88+i,top+.55,z+2.73],[X-2.88+i,top+.55,z+3.89],.05,c.steel)
  }
}

export function terrace(p:Paint,x:number,X:number,z:number,Z:number,base:number,levels:number,brick:number,escape=false) {
  const top=base+3*levels,span=X-x,center=(x+X)/2
  const windows=Math.max(1,Math.round(span/3.2))
  p.sheet([x,base,z],[0,top-base,0],[span,0,0],brick,.244)
  p.sheet([x,base,Z],[span,0,0],[0,top-base,0],brick,.316)
  p.sheet([x,base,z],[0,0,Z-z],[0,top-base,0],brick,.328)
  p.sheet([X,base,z],[0,top-base,0],[0,0,Z-z],brick,.328)
  p.sheet([x,top,z],[0,0,Z-z],[span,0,0],c.slate,.35)
  p.line([x,top,z-.11],[X,top,z-.11],.21,c.plum)
  p.line([x,top+.17,z-.17],[X,top+.17,z-.17],.113,c.sand)
  p.line([x,top,Z],[X,top,Z],.15,c.plum)
  for(let k=0;k<levels;k++) {
    const y=base+k*3
    for(let i=0;i<windows;i++) {
      const a=x+(i+.5)*span/windows
      windowBay(p,a,y+.64,z-.088,1.16,-1)
      p.sheet([a-.53,y+.65,Z+.105],[1.06,0,0],[0,1.51,0],p.random()<.29?c.amber:c.blue,.24)
      p.line([a-.56,y+.6,Z+.14],[a+.56,y+.6,Z+.14],.079,c.sand)
    }
    p.line([x,y+.14,z-.03],[X,y+.14,z-.03],.081,c.plum)
    for(let i=0;i<span;i++) {
      const a=x+.2+p.random()*(span-.9),h=y+.24+Math.floor(p.random()*16)*.153
      p.line([a,h,z-.049],[a+.32,h,z-.049],.064,p.random()<.5?c.rust:c.plum)
    }
  }
  p.line([x+.21,base,z-.11],[x+.21,top,z-.11],.067,c.steel)
  if(escape) fireEscape(p,center,base+.52,z-.08,levels)
}

export function storefrontRow(p:Paint,x:number,X:number,z:number,Z:number,names:string[],reverse:boolean) {
  const inks=[c.garnet,c.blue,c.lake,c.plum,c.pine]
  const trim=[c.amber,c.cream,c.mint,c.pink,c.butter]
  const w=(X-x)/names.length,dir=reverse?1:-1
  const front=reverse?Z:z, d=(a:number)=>front+dir*a
  for(const [i,name] of names.entries()) {
    const a=x+w*i, A=a+w, mid=(a+A)/2
    const color=inks[i%inks.length]
    const depth=d(-.18-p.random()*.23)
    p.sheet([a,0,depth],[0,3.22,0],[w,0,0],c.dark,.205)
    p.sheet([a,0,d(-.49)],[0,3.25,0],[0,0,.55*dir],c.steel,.173)
    p.box(a,0,Math.min(front,depth),a+.26,3.24,Math.max(front,depth),c.rust,.168)
    p.box(a,2.39,front-.16,A,3.29,front+.16,color,.16)
    p.sign(name,mid,2.86,d(.23),w-.48,.62,trim[i%trim.length],reverse)
    p.line([a,3.26,d(.2)],[A,3.26,d(.2)],.085,trim[i%trim.length])
    p.sheet([a+.41,.07,d(-.08)],[0,2.15,0],[1,0,0],c.blue,.143)
    p.line([a+.53,.82,d(0)],[a+.53,1.36,d(0)],.043,c.silver)
    p.line([a+1.5,.03,d(0)],[a+1.5,2.36,d(0)],.075,c.ink)
    if (i%2===0) {
      const glass=i%4===0?c.amber:c.dusk
      p.sheet([a+1.64,.67,d(-.06)],[0,1.58,0],[w-1.92,0,0],glass,.159)
      for(let j=0;j<2;j++) {
        const h=1.03+j*.57
        p.line([a+1.63,h,d(.025)],[A-.31,h,d(.025)],.045,c.plum)
        for(let l=0;l<7;l++) {
          const at=a+1.84+l*(w-2.26)/7
          p.line([at,h+.1,d(.009)],[at,h+.17+.24*p.random(),d(.009)],.09,inks[(j+l)%5])
        }
      }
      p.line([a+1.59,.61,d(.064)],[A-.21,.61,d(.064)],.11,c.plum)
    } else {
      for(let h=.14;h<2.38;h+=.16) p.line([a+1.63,h,d(-.09)],[A-.26,h,d(-.09)],.097,c.grey)
      p.line([mid+.47,.12,d(.05)],[mid+.99,.12,d(.05)],.084,c.iron)
    }
  }
  const other=reverse?z:Z
  p.sheet([x,0,other],[0,3.25,0],[X-x,0,0],c.plum,.272)
  for(const a of [x,X]) p.sheet([a,0,z],[0,3.25,0],[0,0,Z-z],c.rust,.243)
}

export function rooftopTank(p:Paint,x:number,y:number,z:number) {
  for(const i of [-.68,.68]) for(const j of [-.68,.68]) {
    p.line([x+i,y,z+j],[x+i,y+1.17,z+j],.099,c.iron)
    p.line([x+i,y,z+j],[x-i,y+1.13,z+j],.072,c.dark)
  }
  p.cylinder([x,y+1.03,z],[x,y+3.2,z],1.23,c.sand,.22)
  for(let i=0;i<26;i++) {
    const t=Math.PI*i/13,a=x+1.229*Math.cos(t),d=z+1.229*Math.sin(t)
    p.line([a,y+1.12,d],[a,y+3.14,d],.085,i%3===0?c.rust:c.copper)
  }
  for(const h of [1.08,1.94,2.58,3.19]) p.ring([x,y+h,z],'y',1.316,.066,c.iron)
  for(const a of [x-.23,x+.23]) p.line([a,y,z-1.491],[a,y+3.47,z-1.491],.042,c.iron)
  for(let h=.18;h<3.52;h+=.25) p.line([x-.23,y+h,z-1.491],[x+.23,y+h,z-1.491],.033,c.steel)
  for(let i=0;i<36;i++) {
    const a=i*Math.PI/18
    p.line([x+1.39*Math.cos(a),y+3.27,z+1.39*Math.sin(a)],[x,y+4,z],.145,c.steel)
  }
}
