import {Paint, type Vec3} from './paint.ts'
import {c} from './street.ts'

// The next block forms the skyline across the tracks. This is a separate
// decorative region with no walkable floors or implied interior routes.
export function neighbours(p:Paint) {
  function row(origin:Vec3,alongX:boolean,side:number,count:number) {
    const at=(u:number,h:number,d=0):Vec3=>alongX?
      [origin[0]+u,h,origin[2]+side*d]:[origin[0]+side*d,h,origin[2]+u]
    const span=8
    for(let i=0;i<count;i++) {
      const a=i*span
      const floors=Math.floor(p.random()*3)+2
      const height=3*floors
      const start=p.random()*1.5
      const masonry=[c.rust,c.slate,c.sand,c.plum,c.brick][Math.floor(p.random()*5)]
      const panel=(x:number,y:number,w:number,h:number,d:number,color:number,step=.5)=>{
        p.sheet(at(a+x,y,start+d),alongX?[w,0,0]:[0,0,w],[0,h,0],color,step)
      }
      panel(0,0,span,height,0,masonry,.565)
      p.sheet(at(a,0,start),[0,height,0],alongX?[0,0,-2*side]:[-2*side,0,0],masonry,.59)
      p.sheet(at(a+span,0,start),[0,height,0],alongX?[0,0,-2*side]:[-2*side,0,0],masonry,.59)
      p.sheet(at(a,height,start),alongX?[span,0,0]:[0,0,span],alongX?[0,0,-2*side]:[-2*side,0,0],c.slate,.59)
      p.line(at(a,height,start),at(a+span,height,start),.23,c.steel)
      for(let k=1;k<floors;k++) {
        for(let j=0;j<3;j++) {
          const x=1+j*2.4, y=3*k+.68
          panel(x,y,1.12,1.56,.24,p.random()<.23?c.amber:c.blue,.44)
          p.line(at(a+x,y,start+.31),at(a+x+1.09,y,start+.31),.118,c.silver)
        }
      }
      panel(.24,2.38,7.52,.84,.24,[c.lake,c.wine,c.blue,c.pine][i%4],.36)
      panel(.55,.06,1.62,2.22,.17,c.iron)
      panel(2.55,.59,4.93,1.61,.18,c.dusk)
      for(let j=0;j<4;j++)
        panel(2.85+1.11*j,.75,.83,1.26,.29,p.random()<.37?c.copper:c.steel)
      p.line(at(a+.4,2.29,start+.24),at(a+7.6,2.29,start+.24),.115,c.cream)
      if(i%3===1) {
        p.line(at(a+2,height,start-.4),at(a+2,height+2.1,start-.4),.058,c.iron)
        p.line(at(a+1.14,height+1.51,start-.4),at(a+2.86,height+1.51,start-.4),.048,c.iron)
      }
    }
  }
  row([-27,0,-14],true,1,10)
  row([-27,0,42],true,-1,10)
  row([-28,0,-14],false,1,7)
  row([54,0,-14],false,-1,7)
  for(const [x,z,w,d] of [[-28,-14,82,6],[-28,36,82,6],[-28,-8,11,44],[42,-8,12,44]]) {
    p.sheet([x,-.02,z],[0,0,d],[w,0,0],c.silver,.594)
  }
  for(const [x,X] of [[-28,-17],[42,54]]) {
    for(const z of [-4.5,32]) p.sheet([x,.01,z-3.5],[0,0,7],[X-x,0,0],c.slate,.54)
    p.sheet([x,5.5,-7],[0,0,4],[X-x,0,0],c.iron,.36)
    for(const z of [-7,-3]) p.line([x,5.35,z],[X,5.35,z],.33,c.dark)
  }
  for(const x of [-19,-11,2,12,25,37,48]) {
    const paint=x%2===0?c.cobalt:c.garnet
    p.box(x,.22,-10.4,x+4.1,1.07,-8.6,paint,.235)
    p.box(x+.66,.98,-10.2,x+3.48,1.54,-8.77,c.blue,.197)
    p.box(x+.86,1.54,-10.15,x+3.26,1.62,-8.83,paint,.27)
    p.line([x+2.03,1.06,-8.75],[x+2.12,1.56,-8.75],.08,paint)
    for(const a of [x+.7,x+3.4]) {
      p.dot([a,.37,-8.54],.348,c.iron)
      p.dot([a,.37,-8.40],.183,c.silver)
    }
  }
}
