// Original sign painter's centre lines, in a 4 x 6 em. Pairs encode X,Y
// knots from the lower left. Spaces lift the pen between strokes.
const strokes: Record<string,string> = {
  A:'00163640 0242', B:'000636454433 033342413000', C:'45160601003041',
  D:'00062645412000', E:'46060040 0333', F:'460600 0333', G:'451606010030414323',
  H:'0600 0343 4640', I:'0646 2620 0040', J:'0646413001', K:'0600 0146 1340',
  L:'060040', M:'0006234640', N:'00064046', O:'010516364541301001',
  P:'00063645433303', Q:'0106364541301001 2240', R:'00063645433303 2340',
  S:'453616050413334241301001', T:'0646 2620', U:'060110304146',
  V:'062046', W:'0610233046', X:'0640 0046', Y:'062346 2320', Z:'06460040',
  0:'010516364541301001 0145',1:'052620 1030',2:'0516364544030040',
  3:'061636454333 133342413000',4:'260242 3630',5:'460603334241301001',
  6:'453616050110304142331302',7:'064610',8:'130405163645443313024130100113',
  9:'4010230506163645413010', '-':'0343', '+':'0343 2521', '.':'2120',
  '&':'4014152635340201102042', '/':'0046', "'":'2624', ' ':'',
  // A wider stroke grid for 洗衣 (laundry).
  洗:'0716 0413 0022 4835 4787 6864 3494 54524130 7471809091',
  衣:'4857 1696 563413 343051 566390 8563',
}
strokes['É'] = strokes.E + ' 1728'
strokes['Í'] = '1636 2620 1030 1728'
strokes['Á'] = strokes.A + ' 1728'
strokes['Ú'] = strokes.U + ' 1728'
strokes['Ñ'] = strokes.N + ' 07183748'

type Segment = (x0:number,y0:number,x1:number,y1:number,r:number)=>void
export function lettering(text:string, width:number, height:number, stroke:Segment) {
  const chars = Array.from(text.normalize('NFC').toUpperCase())
  const wide = (char:string) => char.charCodeAt(0)>255
  const advance = (char:string) => char === ' ' ? 3.6 : wide(char) ? 11.4 : 6.4
  const length = chars.reduce((n,c)=>n+advance(c),-2.4)
  const unit = Math.min(width/(length+1.2),height/(chars.some(wide)?9.1:7.2))
  let offset = -.5*length
  for (const c of chars) {
    const glyph = strokes[c]
    if (glyph === undefined) throw new Error('Unknown glyph '+c+' in '+text)
    for (const path of glyph.split(' ')) {
      for (let i=0; i+3<path.length; i+=2) {
        const x=(i:number)=>(offset+Number(path[i]))*unit
        const y=(i:number)=>(Number(path[i])-(wide(c)?4:3))*unit
        stroke(x(i),y(i+1),x(i+2),y(i+3),unit*(wide(c)?.47:.56))
      }
    }
    offset+=advance(c)
  }
}
