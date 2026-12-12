import type {Block} from './sectors.ts'
import {Paint} from './scenery/paint.ts'
import {soft} from './ink.ts'

const bone=0xc7dcd0, white=0xffffff, plum=0x45293f, steel=0x7f708a, ink=0x2e222f,
 dark=0x323353, turquoise=0x0b8a8f, teal=0x0b5e65, blush=0xf68181, gold=0xf9c22b,
 red=0xea4f36, peach=0xfdcbb0, blue=0x4d65b4, mint=0x8ff8e2, wood=0x9e4539
const labels=[red,gold,blue,0x1ebc73,0xe83b3b,white,turquoise]
export function interiors(block:Block) {
 const floor=(id:string)=>block.sectors.find(s=>s.id===id)!.floor
 const g=new Paint('stock','grocery',block.seed),h=floor('grocery')
 const l=new Paint('washroom','laundry',block.seed)
 const drum=new Paint('washer','laundry',block.seed)
 const a=new Paint('living','apartment',block.seed)
 for(const [p,x0,y] of [[g,-8,2.81],[l,4,2.81],[a,-8,5.96]] as const){
  for(let k=0;k<3;k++){
   const x=x0+3*k
   p.line([x,y+.19,8.8],[x,y-.25,8.8],.021,ink)
   soft(p,[x,y-.3,8.8],[.22,.095,.22],p===a?gold:teal)
   p.dot([x,y-.41,8.8],.115,0xfbff86)
  }
 }
 // Refrigerated goods, backlit lettering and open produce crates.
 g.box(-9.7,h,11,-.3,h+2.18,11.7,teal,.18)
 for(let c=0;c<8;c++){
  const x=-9.65+c*1.16
  g.sheet([x,h+.19,10.9],[0,1.69,0],[1.09,0,0],dark,.11)
  for(let row=0;row<4;row++){
   const y=h+.27+.39*row
   g.line([x,y,10.75],[x+1.07,y,10.75],.041,bone)
   for(let j=0;j<6;j++){
    if(g.random()<.11)continue
    const X=x+.12+j*.16
    g.line([X,y+.08,10.78],[X,y+.24,10.78],.069,labels[(c*3+row+(j>>2))%7]!)
    g.dot([X,y+.32,10.78],.041,white)
   }
  }
  g.line([x+.01,h+.19,10.69],[x+.01,h+1.82,10.69],.032,bone)
  g.line([x+.12,h+.71,10.65],[x+.12,h+1.16,10.65],.024,white)
 }
 g.sign('COLD    DRINKS',-5,h+2.03,10.74,5.8,.22,white)
 for(let i=0;i<6;i++){
  const z=5+i
  g.box(-9.7,h,z,-8.84,h+.88,z+.94,wood,.15)
  for(let j=0;j<45;j++)g.dot([-9.57+g.random()*.65,h+.91+g.random()*.16,z+.08+g.random()*.77],.103,[red,gold,0x91db69][i%3]!)
 }
 for(let y=0;y<5;y++){
  g.box(-7,h+.06+y*.34,6,-5.9,h+.12+y*.34,10,wood)
  for(let i=0;i<19;i++)for(const x of [-6.9,-6.05]){
   const b=h+.22+y*.34
   g.line([x,b,6.14+.2*i],[x,b+.095,6.14+.2*i],.085,labels[(y+(i>>2))%7]!)
  }
 }
 g.box(-2,h,5.5,-.5,h+.96,8.4,wood)
 g.box(-2,h+.96,5.5,-.5,h+1.05,8.4,bone,.1)
 g.box(-1.68,h+1.05,6.6,-1.07,h+1.42,7.05,ink,.09)
 g.line([-1.6,h+1.35,6.49],[-1.16,h+1.35,6.49],.04,mint)
 // A separate drum rotates about its bearing. The inspection glass and hinge stay on the casing.
 for(let i=0;i<9;i++){
  const x=i+3, y=.78
  l.box(x-.48,.12,10.48,x+.48,1.5,11.7,i%3===0?bone:white,.115)
  l.box(x-.46,1.25,10.37,x+.46,1.46,10.44,teal,.069)
  l.line([x-.28,1.35,10.31],[x-.08,1.35,10.31],.048,mint)
  l.dot([x+.27,1.35,10.32],.078,gold)
  l.ring([x,y,10.33],'z',.37,.048,steel)
  l.ring([x,y,10.315],'z',.326,.027,ink)
  l.line([x-.366,y-.073,10.28],[x-.366,y+.073,10.28],.029,bone)
  const rotor=i===2?drum:l
  rotor.cylinder([x,y,10.404],[x,y,10.445],.305,dark,.055)
  for(let j=0;j<3;j++){
   const angle=2.095*j
   rotor.line([x+Math.cos(angle)*.12,y+Math.sin(angle)*.12,10.346],
     [x+Math.cos(angle)*.255,y+Math.sin(angle)*.255,10.347],.042,steel)
  }
  if(i===2)soft(drum,[x+.073,y-.074,10.34],[.135,.077,.046],red)
 }
 l.box(2.55,1.81,11.48,11.45,2.57,11.66,teal)
 l.sign('WASH   AND   FOLD',7,2.17,11.28,7.5,.4,white)
 l.box(3.5,.53,5.5,4.3,.65,8,red)
 l.box(3.5,.65,5.5,3.62,1.12,8,red)
 for(const z of [5.75,7.7])l.box(3.6,.12,z,4.1,.53,z+.1,ink)
 l.box(8,.94,6.2,9.5,1.05,8.6,bone)
 for(const x of [8.14,9.34])for(const z of [6.34,8.46])l.line([x,.13,z],[x,.96,z],.054,steel)
 for(let i=0;i<4;i++)l.box(8.18,1.12+i*.1,6.57,8.93,1.19+i*.1,7.14,i%2?blush:blue,.075)
 // Warm apartment, pieced rug, a family photograph, books and a windowsill planter.
 a.sheet([-8.5,3.22,6.26],[0,0,2.08],[3.9,0,0],(x,_y,z)=>
  [plum,wood,0xe6904e,wood][Math.floor((Math.abs(x+6.55)+Math.abs(z-7.3))*5)%4]!, .105)
 a.box(-8,3.36,8.4,-5,3.66,9.5,teal)
 a.box(-8,3.55,9.2,-5,4.14,9.5,turquoise)
 for(const x of [-7.8,-5.2])a.box(x-.16,3.49,8.4,x+.16,3.91,9.38,teal)
 for(const x of [-7.22,-6.51,-5.8])soft(a,[x,3.97,9.01],[.36,.276,.168],x===-6.51?gold:0x1ebc73)
 a.box(-7,3.68,6.8,-5.8,3.79,7.6,wood,.08)
 for(const x of [-6.86,-5.94])for(const z of [6.94,7.46])a.line([x,3.22,z],[x,3.71,z],.051,plum)
 a.box(-6.61,3.84,7,-6.07,3.9,7.3,blue,.053)
 a.cylinder([-6.82,3.83,7.29],[-6.82,4,7.29],.077,bone,.035)
 a.box(-3,3.38,4.5,-.5,3.73,6.5,peach)
 a.box(-2.29,3.77,4.48,-.49,3.83,6.54,(x,_y,z)=>Math.sin(x*24)+Math.sin(z*22)>1?gold:wood,.09)
 for(const z of [5.04,5.96])soft(a,[-2.64,3.83,z],[.24,.114,.32],white)
 a.box(-9.7,3.2,11,-4,4.15,11.7,wood)
 a.box(-9.7,4.15,10.96,-4,4.22,11.7,bone)
 a.box(-7.86,4.54,11.82,-5.21,5.74,11.92,plum)
 a.sheet([-7.72,4.68,11.66],[0,.92,0],[2.36,0,0],(_x,y)=>y>5.1?blush:blue,.08)
 soft(a,[-6.87,5.21,11.56],[.23,.23,.03],gold)
 for(const x of [-8.93,-4.68]){
  a.cylinder([x,4.26,11.28],[x,4.56,11.28],.163,red)
  for(let i=0;i<9;i++)a.line([x,4.56,11.28],[x+.23*Math.cos(i),4.76+.18*a.random(),11.28+.22*Math.sin(i)],.066,i%2?0x91db69:teal)
 }
 return [g.finish(),l.finish(),drum.finish(),a.finish()]
}
