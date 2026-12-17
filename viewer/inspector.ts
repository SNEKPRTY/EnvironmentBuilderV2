import type { ResolutionPreset, VisualProfile } from '../src/render/profile.ts'
import type { SurfaceDebugMode } from '../src/render/surfaces.ts'
import type { CastMode } from './tour.ts'

export interface InspectorState {
  profile: VisualProfile
  resolution: ResolutionPreset
  renderMode: SurfaceDebugMode
  vertexLighting: boolean
  outline: boolean
  bloomMode: 'duel' | 'optical' | 'off'
  textureScale: number
  reliefStrength: number
  rgbSigns: boolean
  weather: 'Day' | 'Dusk' | 'Night' | 'Rain' | 'Fog'
  spillEnabled: boolean
  sunAzimuth: number
  sunElevation: number
  sunKey: number
  sunFill: number
  useSunOverride: boolean
  cutawayLayer: number
  hideCeilings: boolean
  castMode: CastMode
}

export const defaultInspectorState = (): InspectorState => ({
  profile: 'snekprty',
  resolution: 'kof288',
  renderMode: 'hybrid',
  vertexLighting: true,
  outline: true,
  bloomMode: 'duel',
  textureScale: 0.5,
  reliefStrength: 1.0,
  rgbSigns: true,
  weather: 'Day',
  spillEnabled: true,
  sunAzimuth: -32,
  sunElevation: 42,
  sunKey: 100,
  sunFill: 75,
  useSunOverride: false,
  cutawayLayer: 99,
  hideCeilings: false,
  castMode: 'sidewalk',
})

export type InspectorInputState = Omit<InspectorState, 'bloomMode'> & {
  bloomMode?: InspectorState['bloomMode']
}

export function setupInspector(
  root: HTMLElement,
  initial: InspectorInputState,
  onChange: (next: InspectorState) => void,
  actions: { hasCast: boolean; hasWasher: boolean; hasTour: boolean; onStepTick: () => void; onWasherCycle: () => void; onPinFeedback: () => void },
) {
  let state: InspectorState = {
    ...structuredClone(initial),
    bloomMode: initial.bloomMode ?? 'duel',
  }

  root.innerHTML = `
  <div class="sec">
    <h3>Look &amp; Profile</h3>
    <div class="row"><label>Profile
      <select id="insp-profile">
        <option value="snekprty">SNEKPRTY (DUEL · 0.5 ImageGen)</option>
        <option value="automata">Automata (Resurrect 64 · Procedural)</option>
      </select>
    </label></div>
    <div class="row"><label>Grid
      <select id="insp-res">
        <option value="auto">Auto (128 close / 288 far)</option>
        <option value="pixel128">Pixel 128 (228×128)</option>
        <option value="kof288">KOF 288 (512×288)</option>
      </select>
    </label></div>
    <div class="row"><label>Pass
      <select id="insp-mode">
        <option value="hybrid">Hybrid (Surfaces + Splats)</option>
        <option value="splats">Splats Only</option>
        <option value="surfaces">Surfaces Only</option>
        <option value="material">Material ID</option>
        <option value="depth">Depth Buffer</option>
        <option value="normal">Surface Normals</option>
      </select>
    </label></div>
    <div class="row"><label>Vertex lighting <input id="insp-vertex" type="checkbox"></label></div>
    <div class="row"><label>Ink Outlines <input id="insp-outline" type="checkbox"></label></div>
    <div class="row"><label>Bloom
      <select id="insp-bloom">
        <option value="duel">DUEL Quantized</option>
        <option value="optical">Optical (Post-DUEL)</option>
        <option value="off">Off</option>
      </select>
    </label></div>
  </div>
  <div class="sec">
    <h3>0.5 Materials &amp; Signs</h3>
    <div class="row"><label>Tex Scale <input id="insp-scale" type="range" min="0.25" max="2" step="0.05"><span class="val" id="insp-scale-v"></span></label></div>
    <div class="row"><label>Relief <input id="insp-relief" type="range" min="0" max="1.5" step="0.05"><span class="val" id="insp-relief-v"></span></label></div>
    <div class="row"><label>RGB signs <input id="insp-signs" type="checkbox"></label></div>
    <div class="btn-row"><button id="insp-reset-tex" type="button">Reset 0.5</button></div>
  </div>
  <div class="sec">
    <h3>Atmosphere &amp; Sun</h3>
    <div class="row"><label>Weather
      <select id="insp-weather">
        <option value="Day">Day</option>
        <option value="Dusk">Dusk</option>
        <option value="Night">Night</option>
        <option value="Rain">Rain</option>
        <option value="Fog">Fog</option>
      </select>
    </label></div>
    <div class="row"><label>Light spill <input id="insp-spill" type="checkbox"></label></div>
    <div class="row"><label>Custom Sun <input id="insp-sun-on" type="checkbox"></label></div>
    <div class="row"><label>Azimuth <input id="insp-az" type="range" min="-180" max="180" step="2"><span class="val" id="insp-az-v"></span></label></div>
    <div class="row"><label>Elevation <input id="insp-el" type="range" min="5" max="85" step="1"><span class="val" id="insp-el-v"></span></label></div>
    <div class="row"><label>Key % <input id="insp-key" type="range" min="0" max="160" step="5"><span class="val" id="insp-key-v"></span></label></div>
    <div class="row"><label>Fill % <input id="insp-fill" type="range" min="10" max="110" step="5"><span class="val" id="insp-fill-v"></span></label></div>
  </div>
  <div class="sec">
    <h3>Sectors, Cast &amp; Tools</h3>
    <div class="row"><label>Layer Cutaway
      <select id="insp-layer">
        <option value="99">All Layers</option>
        <option value="0">Layer 0</option>
        <option value="1">Layers 0–1</option>
        <option value="2">Layers 0–2</option>
      </select>
    </label></div>
    <div class="row"><label>Hide Ceilings <input id="insp-ceil" type="checkbox"></label></div>
    <div class="row" id="insp-cast-row"><label>Cast Actors
      <select id="insp-cast">
        <option value="sidewalk">Sidewalk Pair</option>
        <option value="tour">Block Walk Tour</option>
        <option value="off">Off</option>
      </select>
    </label></div>
    <div class="btn-row">
      <button id="insp-step" type="button">Step +1 tick</button>
      <button id="insp-wash" type="button">Wash Cycle</button>
      <button id="insp-pin" type="button">Pin Feedback (N)</button>
    </div>
  </div>`

  const q = <T extends HTMLElement>(id: string) => root.querySelector<T>('#' + id)!
  const sel = <T extends string>(id: string) => q<HTMLSelectElement>(id)
  const rng = (id: string) => q<HTMLInputElement>(id)
  const chk = (id: string) => q<HTMLInputElement>(id)

  q('insp-wash').hidden = !actions.hasWasher
  if (!actions.hasTour) {
    const cast = sel('insp-cast')
    cast.querySelector('option[value="tour"]')?.remove()
    cast.options[0]!.textContent = 'Start sector'
  }

  function syncUi(s: InspectorState) {
    sel('insp-profile').value = s.profile
    sel('insp-res').value = s.resolution
    sel('insp-mode').value = s.renderMode
    chk('insp-vertex').checked = s.vertexLighting
    chk('insp-outline').checked = s.outline
    sel('insp-bloom').value = s.bloomMode
    rng('insp-scale').value = String(s.textureScale)
    q('insp-scale-v').textContent = s.textureScale.toFixed(2)
    rng('insp-relief').value = String(s.reliefStrength)
    q('insp-relief-v').textContent = s.reliefStrength.toFixed(2)
    chk('insp-signs').checked = s.rgbSigns
    sel('insp-weather').value = s.weather
    chk('insp-spill').checked = s.spillEnabled
    chk('insp-sun-on').checked = s.useSunOverride
    rng('insp-az').value = String(s.sunAzimuth)
    q('insp-az-v').textContent = s.sunAzimuth + '°'
    rng('insp-el').value = String(s.sunElevation)
    q('insp-el-v').textContent = s.sunElevation + '°'
    rng('insp-key').value = String(s.sunKey)
    q('insp-key-v').textContent = s.sunKey + '%'
    rng('insp-fill').value = String(s.sunFill)
    q('insp-fill-v').textContent = s.sunFill + '%'
    sel('insp-layer').value = String(s.cutawayLayer)
    chk('insp-ceil').checked = s.hideCeilings
    sel('insp-cast').value = s.castMode
    q('insp-cast-row').hidden = !actions.hasCast
  }

  function update(patch: Partial<InspectorState>) {
    state = { ...state, ...patch }
    syncUi(state)
    onChange(state)
  }

  sel('insp-profile').onchange = () => update({ profile: sel('insp-profile').value as VisualProfile })
  sel('insp-res').onchange = () => update({ resolution: sel('insp-res').value as ResolutionPreset })
  sel('insp-mode').onchange = () => update({ renderMode: sel('insp-mode').value as SurfaceDebugMode })
  chk('insp-vertex').onchange = () => update({ vertexLighting: chk('insp-vertex').checked })
  chk('insp-outline').onchange = () => update({ outline: chk('insp-outline').checked })
  sel('insp-bloom').onchange = () => update({ bloomMode: sel('insp-bloom').value as InspectorState['bloomMode'] })
  rng('insp-scale').oninput = () => update({ textureScale: Number(rng('insp-scale').value) })
  rng('insp-relief').oninput = () => update({ reliefStrength: Number(rng('insp-relief').value) })
  chk('insp-signs').onchange = () => update({ rgbSigns: chk('insp-signs').checked })
  q('insp-reset-tex').onclick = () => update({ textureScale: 0.5, reliefStrength: 1.0, rgbSigns: true })
  sel('insp-weather').onchange = () => update({ weather: sel('insp-weather').value as InspectorState['weather'] })
  chk('insp-spill').onchange = () => update({ spillEnabled: chk('insp-spill').checked })
  chk('insp-sun-on').onchange = () => update({ useSunOverride: chk('insp-sun-on').checked })
  rng('insp-az').oninput = () => update({ sunAzimuth: Number(rng('insp-az').value), useSunOverride: true })
  rng('insp-el').oninput = () => update({ sunElevation: Number(rng('insp-el').value), useSunOverride: true })
  rng('insp-key').oninput = () => update({ sunKey: Number(rng('insp-key').value), useSunOverride: true })
  rng('insp-fill').oninput = () => update({ sunFill: Number(rng('insp-fill').value), useSunOverride: true })
  sel('insp-layer').onchange = () => update({ cutawayLayer: Number(sel('insp-layer').value) })
  chk('insp-ceil').onchange = () => update({ hideCeilings: chk('insp-ceil').checked })
  sel('insp-cast').onchange = () => update({ castMode: sel('insp-cast').value as CastMode })

  q('insp-step').onclick = actions.onStepTick
  q('insp-wash').onclick = actions.onWasherCycle
  q('insp-pin').onclick = actions.onPinFeedback

  syncUi(state)
  return {
    get: () => state,
    set(next: InspectorInputState) {
      state = {
        ...structuredClone(next),
        bloomMode: next.bloomMode ?? state.bloomMode,
      }
      syncUi(state)
    },
  }
}
