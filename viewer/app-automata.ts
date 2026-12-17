import { initSceneViewer, type ViewerRuntimeConfig } from './shared.ts'
import { automataMaterials } from '../src/automata/materials.ts'
import { resurrect64 } from '../src/automata/palette.ts'

declare const WORLD_HASH: string
declare const MANIFEST_HASH: string
declare const SURFACES_HASH: string
declare const ANATOMY_HASH: string
declare const LIGHTING_HASH: string
declare const REFERENCE: ViewerRuntimeConfig['reference']

initSceneViewer({
  defaultProfile: 'automata',
  profiles: {
    automata: { materials: automataMaterials, palette: resurrect64 },
  },
  hashes: {
    world: WORLD_HASH,
    manifest: MANIFEST_HASH,
    surfaces: SURFACES_HASH,
    lighting: LIGHTING_HASH,
  },
  anatomyHash: ANATOMY_HASH,
  reference: REFERENCE,
}).catch(error => {
  const status = document.getElementById('status')
  const report = document.getElementById('report')
  if (status) status.textContent = 'Load failed'
  if (report) report.textContent = String(error)
  console.error(error)
})
