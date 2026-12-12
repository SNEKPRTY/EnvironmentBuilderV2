import {mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {queens} from '../src/block.ts'
import {compileBlock} from '../src/sectors.ts'
import {generate} from '../src/scenery/index.ts'
import {interiors} from '../src/interiors.ts'
import {pack} from '../src/pack.ts'
const [out,file]=process.argv.slice(2)
if(!out)throw Error('Use node tools/build.ts new-output-dir [source.json]')
const source=file?JSON.parse(readFileSync(file,'utf8')):queens()
const block=compileBlock(source)
const {manifest,buffers}=pack(block,[...generate(block),...interiors(block)])
mkdirSync(out)
for(const [file,bytes] of buffers)writeFileSync(join(out,file),bytes,{flag:'wx'})
writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest))
writeFileSync(join(out,'world.json'),JSON.stringify(block))
console.log(block.revision,block.sectors.length,'sectors',manifest.instances.length,'assemblies',
 manifest.resources.reduce((n,v)=>n+v.count,0),'splats',manifest.resources.reduce((n,v)=>n+v.bytes,0),'bytes')
