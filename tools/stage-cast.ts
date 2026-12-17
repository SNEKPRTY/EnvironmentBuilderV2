import { stageStudioCast } from '../viewer/reference.ts'

const [folder] = process.argv.slice(2)
if (!folder) throw Error('Use node tools/stage-cast.ts <review-dir>')
const resources = new Map<string, Buffer>()
const staged = await stageStudioCast(folder, resources)
console.log('Verified Studio Cast:', staged.actors.map(a => `${a.id} (${a.rig.height.toFixed(2)}m, ${a.rig.joints.length} joints)`).join(', '))
console.log('Buffers:', [...resources.entries()].map(([f, b]) => `${f} (${b.length} B)`).join(', '))
