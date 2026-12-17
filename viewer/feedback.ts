import { imageSize, pinBounds, pinSubject, pixel, readList, readReview, sameFrame, type Kind, type Pin, type Review, type State, type ValidateFrame } from './feedback-record.ts'

const storageKey = 'envbuilder.reviews.1'
const draftKey = storageKey + '.draft'
const labels = { good: 'Good', bad: 'Bad', note: 'Note' }
const newId = () => crypto.randomUUID()
function frameLabel(state: State, compact = false) {
  const tick = String(state.tick).padStart(3, '0')
  const subj = pinSubject(state)
  return compact ? `${state.sector} · ${tick}` : `${subj} · T${tick}`
}
const failure = (e: unknown) => (e instanceof Error ? e.message : 'Could not complete this action.')

async function comparePNGs(original: string, current: string) {
  const { width, height } = imageSize(original), now = imageSize(current)
  if (width !== now.width || height !== now.height) throw Error('Native frame sizes differ.')
  const mask = new Uint8Array(width * height)
  if (original === current) return { changed: 0, total: mask.length, delta: '', mask }
  const surface = document.createElement('canvas')
  surface.width = width
  surface.height = height
  const ctx = surface.getContext('2d', { willReadFrequently: true })!
  async function pixels(src: string) {
    const img = new Image()
    img.src = src
    await img.decode()
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0)
    return ctx.getImageData(0, 0, width, height)
  }
  const before = await pixels(original), after = await pixels(current)
  const a = new Uint32Array(before.data.buffer), b = new Uint32Array(after.data.buffer)
  let changed = 0
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      changed++
      mask[i] = 1
      after.data.set([255, 204, 121, 255], 4 * i)
    } else {
      for (let j = 4 * i; j < 4 * i + 3; j++) after.data[j] = (after.data[j] ?? 0) * 0.25
    }
  }
  ctx.putImageData(after, 0, 0)
  return { changed, total: mask.length, delta: changed ? surface.toDataURL() : '', mask }
}

export function setupFeedback(
  trigger: HTMLButtonElement,
  canvas: HTMLCanvasElement,
  capture: () => State,
  restore: (state: unknown) => void | Promise<void>,
  validate?: ValidateFrame,
): void {
  const dialog = document.createElement('dialog')
  dialog.id = 'frameNotes'
  dialog.setAttribute('aria-labelledby', 'frameNotesTitle')
  dialog.innerHTML = `
<style>
#frameNotes{--gold:#ffcc79;--line:#343943;--muted:#a6afbd;--ink:#f7f4ed;color-scheme:dark;
 color:var(--ink);background:#17191f;border:1px solid #414550;border-radius:16px;
 width:min(1090px,96vw);max-width:none;max-height:95dvh;padding:0;margin:auto;
 box-shadow:0 24px 100px #0009;font:14px/1.45 system-ui,sans-serif;overscroll-behavior:contain}
#frameNotes::backdrop{background:#06070bdd}
#frameNotes *{box-sizing:border-box;min-width:0}
#frameNotes [hidden]{display:none!important}
#frameNotes .bar,#frameNotes .group{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
#frameNotes .bar{justify-content:space-between}
#frameNotes .heading{padding:12px 20px;border-bottom:1px solid var(--line);position:sticky;top:0;z-index:1;background:#17191f}
#frameNotes h2{font-size:20px;line-height:1.2;margin:0;letter-spacing:-.55px}
#frameNotes button{min-height:38px;padding:7px 12px;border-radius:7px;font:560 13px system-ui;
 background:#252932;border:1px solid #3c424d;color:var(--ink);cursor:pointer;touch-action:manipulation}
#frameNotes button:hover:enabled{background:#343b47}
#frameNotes button:disabled{cursor:default;opacity:.5}
#frameNotes :focus-visible{outline:2px solid var(--gold);outline-offset:2px}
#frameNotes .quiet{color:var(--muted);background:none;border-color:transparent}
#frameNotes .work{display:grid;grid-template-columns:minmax(0,1fr) 308px;gap:20px;padding:18px 20px 12px}
#frameNotes .mono{font:12px/1.4 ui-monospace,monospace;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);overflow-wrap:anywhere}
#frameNotes #noteFrame{color:var(--gold)}
#frameNotes #noteComparison{margin-top:6px}
#frameNotes #noteViews{gap:0;border-radius:7px;background:#101217;padding:3px}
#frameNotes #noteViews button{padding:5px 9px;min-height:28px;border:0;background:none;color:var(--muted)}
#frameNotes #noteViews [aria-pressed=true]{color:var(--ink);background:#383e49}
#frameNotes #noteViews button:hover:enabled{color:var(--gold)}
#frameNotes #pinLabel{font-variant-numeric:tabular-nums}
#frameNotes #pinFrame{width:100%;display:block;position:relative;padding:0;margin:10px 0 6px;overflow:hidden;
 cursor:crosshair;border-radius:7px;border:0;background:#111217;min-height:0;transform:none}
#frameNotes #pinFrame img{width:100%;display:block;pointer-events:none;image-rendering:pixelated}
#frameNotes [data-kind=good]{--kind:#83e3b3}
#frameNotes [data-kind=bad]{--kind:#ff9585}
#frameNotes [data-kind=note]{--kind:var(--gold)}
#frameNotes #pinPoint{position:absolute;transform:translate(-50%,-50%);width:24px;height:24px;
 border:3px solid var(--kind);outline:2px solid #111217;box-shadow:inset 0 0 0 2px #111217;border-radius:50%;pointer-events:none}
#frameNotes .compose{display:flex;flex-direction:column;gap:10px}
#frameNotes #pinDetail .bar{margin-bottom:6px}
#frameNotes #pinDetail button{min-height:28px;padding:4px 8px;font-size:12px}
#frameNotes #detailToggle{padding-left:0;color:var(--ink);display:flex;align-items:center;gap:7px}
#frameNotes #detailToggle::before{content:'';border:4px solid transparent;border-left:6px solid var(--muted)}
#frameNotes #detailToggle[aria-expanded=true]::before{transform:rotate(90deg);transform-origin:3px 50%}
#frameNotes #detailScale{gap:2px}
#frameNotes #detailScale button{font-variant-numeric:tabular-nums;background:none;border:1px solid transparent;color:var(--muted)}
#frameNotes #detailScale [aria-pressed=true]{color:var(--gold);background:#302c29;border-color:#68533a}
#frameNotes #detailImages{display:flex;gap:6px}
#frameNotes #pinDifference{margin-top:5px;font-size:12px;font-variant-numeric:tabular-nums}
#frameNotes #pinDifference[data-check=true]{color:var(--gold);font-weight:650}
#frameNotes #detailImages .crop{position:relative;flex:1;height:clamp(84px,14dvh,120px);
 padding:0;border:0;border-radius:6px;overflow:hidden;cursor:crosshair;transform:none;
 background:repeating-linear-gradient(135deg,#101217 0 4px,#1d2028 4px 8px)}
#frameNotes .crop img{position:absolute;image-rendering:pixelated;max-width:none;pointer-events:none}
#frameNotes .crop::after{content:'';width:var(--zoom);height:var(--zoom);position:absolute;left:50%;top:50%;
 transform:translate(-50%,-50%);box-shadow:0 0 0 1px #101217,0 0 0 2px var(--kind);pointer-events:none}
#frameNotes .crop span{position:absolute;left:4px;top:4px;padding:3px 5px;border-radius:4px;background:#101217dc;
 color:#f7f4ed;pointer-events:none;font:10px/1.2 ui-monospace,monospace;letter-spacing:.03em;text-transform:uppercase}
#frameNotes .kinds{display:flex;gap:4px;background:#101217;border-radius:9px;padding:4px}
#frameNotes .kinds button{flex:1;background:none;border:1px solid transparent;color:#c0c6d0}
#frameNotes .kinds button[aria-pressed=true],#frameNotes .kinds button[aria-pressed=true]:hover{background:var(--kind);color:#17191f}
#frameNotes label{font-weight:600}
#frameNotes textarea{display:block;width:100%;min-height:90px;resize:vertical;margin-top:6px;
 background:#101217;border:1px solid #40444d;border-radius:8px;color:var(--ink);padding:11px;font:400 16px/1.4 system-ui}
#frameNotes #saveNote{color:#251d12;background:var(--gold);border-color:transparent;font-size:15px;min-height:43px}
#frameNotes #saveNote:hover:enabled{background:#ffda96}
#frameNotes #recallNote{color:var(--gold);border-color:#6d5639}
#frameNotes #noteStatus:empty{display:none}
#frameNotes #removeNote{color:#ff9a8c;margin-left:auto}
#frameNotes summary{cursor:pointer;color:var(--muted);padding:5px 0}
#frameNotes pre{background:#101217;border-radius:7px;max-height:220px;overflow:auto;white-space:pre-wrap;
 overflow-wrap:anywhere;margin:6px 0;padding:10px;user-select:text;font:12px/1.5 monospace}
#frameNotes .library{border-top:1px solid var(--line);padding:13px 20px 16px}
#frameNotes .hint{font-size:13px;color:var(--muted)}
#frameNotes #noteStatus{color:var(--gold);overflow-wrap:anywhere}
#frameNotes #noteList{display:flex;gap:10px;overflow-x:auto;padding:5px 3px 9px;margin:5px -3px 0}
#frameNotes #noteList:empty{display:none}
#frameNotes .card{flex:0 0 248px;min-width:0;display:flex;gap:10px;text-align:left;align-items:center;padding:7px;touch-action:auto}
#frameNotes .card[aria-pressed=true]{border-color:var(--kind)}
#frameNotes .card img{width:76px;aspect-ratio:16/9;object-fit:contain;image-rendering:pixelated;border-radius:4px}
#frameNotes .card span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#frameNotes .card b{display:block;color:var(--kind);font:11px ui-monospace,monospace;text-transform:uppercase;margin-bottom:4px;white-space:pre-line}
@media(max-width:815px){#frameNotes .work{grid-template-columns:minmax(0,1fr);gap:8px;padding:12px 14px}}
</style>
<div class="bar heading">
 <h2 id="frameNotesTitle">Frame feedback</h2>
 <div class="group"><button id="jumpToNotes" class="quiet" aria-controls="noteList">Saved</button>
  <button id="currentNote" class="quiet">New note</button><button id="doneNotes">Done</button></div>
</div>
<div class="work">
 <div class="picture">
  <div class="bar mono"><span id="noteFrame" aria-live="polite"></span><span id="noteShot"></span></div>
  <button id="pinFrame" aria-label="Pin a point on this frame" autofocus>
   <img alt="Frozen frame" draggable="false"><span id="pinPoint" hidden></span>
  </button>
  <div id="noteComparison" class="bar" hidden>
   <div id="noteViews" class="group" role="group" aria-label="Compare frames">
    <button id="originalView">Original</button><button id="currentView">Current</button><button id="deltaView">Changes</button>
   </div>
   <span class="hint" id="noteDifference" role="status"></span>
  </div>
  <div class="bar" id="pinTools">
   <div class="group" id="pinInfo"><span id="pinLabel" class="hint" aria-live="polite"></span><button id="clearPin" class="quiet">Clear pin</button></div>
   <div class="group" id="noteExports"><button id="notePNG">Save PNG</button><button id="noteJSON" hidden>Save JSON</button></div>
  </div>
  <details><summary>Frame data</summary><pre></pre></details>
 </div>
 <div class="compose">
  <div id="pinDetail" hidden>
   <div class="bar">
    <button id="detailToggle" class="quiet" aria-expanded="true" aria-controls="detailImages">Pin detail</button>
    <div id="detailScale" class="group" role="group" aria-label="Detail magnification">
     <button data-zoom="4">4×</button><button data-zoom="8">8×</button><button data-zoom="12">12×</button>
    </div>
   </div>
   <div id="detailImages">
    <button class="crop" id="originalCrop"><img alt="" draggable="false"><span>Original</span></button>
    <button class="crop" id="currentCrop"><img alt="" draggable="false"><span>Current</span></button>
   </div>
   <div id="pinDifference" class="hint" role="status" hidden></div>
  </div>
  <div class="kinds" role="group" aria-label="Feedback type">
   <button data-kind="good">Good</button><button data-kind="bad">Bad</button><button data-kind="note">Note</button>
  </div>
  <label>Comment<textarea id="noteText" maxlength="2000" rows="4" placeholder="What should we keep or change here?"></textarea></label>
  <button id="saveNote">Save note</button>
  <div id="noteActions" class="group">
   <button id="recallNote">Recall frame</button><button id="removeNote" class="quiet">Remove</button>
  </div>
  <button id="sendNote" hidden title="Save this note and its screenshot to the local notes folder">Send to dev</button>
  <div id="noteStatus" role="status" aria-live="polite"></div>
 </div>
</div>
<div class="library">
 <div class="bar">
  <div><b id="noteCount"></b><div id="sessionHint" class="hint">Stored in this tab. Export to keep a copy.</div></div>
  <div class="group">
   <input type="file" accept=".json,application/json" id="noteFile" multiple hidden>
   <button id="importNotes">Import JSON</button><button id="exportNotes">Export all</button>
  </div>
 </div>
 <div id="noteList" role="group" aria-label="Saved feedback"></div>
</div>`
  document.body.append(dialog)
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!
  const button = (id: string) => get<HTMLButtonElement>('#' + id)
  const field = get<HTMLTextAreaElement>('textarea'), file = get<HTMLInputElement>('#noteFile')
  const image = get<HTMLImageElement>('#pinFrame img'), point = get('#pinPoint'), list = get('#noteList')
  const save = button('saveNote'), send = button('sendNote'), status = get('#noteStatus')
  const kinds = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.kinds button'))
  const views = get('#noteViews'), difference = get('#noteDifference')
  const detail = get('#pinDetail'), crops = [button('originalCrop'), button('currentCrop')]
  const scales = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-zoom]'))
  const canSend = () => Reflect.get(window, 'envFeedback') === true
  const sending = new Set<string>()
  const sent = new Set<string>()
  let notes: Review[] = []
  let persist = true
  try { notes = readList(JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')) }
  catch { persist = false }
  let frame: Review, selected: Review, kind: Kind, pin: Pin, restoring = false, delta = '', matched = false, zoom = 8
  const dirty = () => kind !== selected.kind || field.value !== selected.text || pin?.x !== selected.pin?.x || pin?.y !== selected.pin?.y
  const leave = () => !restoring && (!dirty() || (selected === frame && !field.value && kind === 'note') || window.confirm('Discard your unsaved feedback?'))
  let changes: Uint8Array | undefined

  function magnify() {
    detail.hidden = !pin
    if (!pin) return
    detail.dataset.kind = kind
    detail.style.setProperty('--zoom', zoom + 'px')
    const { width, height } = imageSize(selected.png)
    const x = pixel(pin.x, width), y = pixel(pin.y, height)
    const local = get('#pinDifference')
    local.hidden = !changes
    if (changes) {
      const { left, top, right, bottom } = pinBounds(pin, width, height)
      let count = 0
      for (let j = top; j < bottom; j++) for (let i = left; i < right; i++) count += changes[j * width + i]!
      const check = kind === 'good' && count > 0
      local.dataset.check = String(check)
      local.textContent = (check ? 'Check Good pin · ' : '') + (right - left) + ' × ' + (bottom - top) + ' · ' + count.toLocaleString() + (count === 1 ? ' pixel changed' : ' pixels changed')
    }
    for (const b of scales) b.setAttribute('aria-pressed', String(Number(b.dataset.zoom) === zoom))
    for (const [i, crop] of crops.entries()) {
      crop.hidden = i === 1 && !matched
      if (crop.hidden) continue
      const label = i === 1 || selected === frame ? 'Current' : 'Original'
      crop.querySelector('span')!.textContent = label
      const img = crop.querySelector('img')!, png = i === 0 ? selected.png : frame.png
      if (img.getAttribute('src') !== png) img.src = png
      Object.assign(img.style, {
        width: width * zoom + 'px',
        height: height * zoom + 'px',
        left: 'calc(50% - ' + (x + 0.5) * zoom + 'px)',
        top: 'calc(50% - ' + (y + 0.5) * zoom + 'px)',
      })
    }
  }

  function expandDetail(expanded: boolean) {
    get('#detailImages').hidden = !expanded
    button('detailToggle').setAttribute('aria-expanded', String(expanded))
  }
  button('detailToggle').onclick = () => expandDetail(get('#detailImages').hidden)
  for (const b of scales) b.onclick = () => { zoom = Number(b.dataset.zoom); expandDetail(true); magnify() }

  function showView(view: 'original' | 'current' | 'delta') {
    if (view === 'delta' && !delta) return
    image.src = view === 'delta' ? delta : view === 'current' ? frame.png : selected.png
    for (const b of views.children) b.setAttribute('aria-pressed', String(b.id === view + 'View'))
    button('notePNG').textContent = view === 'original' ? 'Save PNG' : 'Original PNG'
  }
  button('originalView').onclick = () => showView('original')
  button('currentView').onclick = () => showView('current')
  button('deltaView').onclick = () => showView('delta')

  async function compare(note: Review, current: Review) {
    matched = false; changes = undefined; difference.removeAttribute('title')
    const saved = notes.includes(note)
    get('#noteComparison').hidden = !saved
    views.hidden = true
    if (!saved) return
    if (!sameFrame(note.state, current.state)) {
      difference.textContent = 'Recall this frame and reopen feedback to compare it.'
      return
    }
    matched = true
    difference.textContent = 'Comparing native pixels…'
    try {
      const result = await comparePNGs(note.png, current.png)
      if (selected !== note || frame !== current) return
      delta = result.delta; changes = result.mask
      magnify()
      views.hidden = false
      button('deltaView').disabled = !delta
      difference.textContent = result.changed.toLocaleString() + ' of ' + result.total.toLocaleString() + ' pixels changed'
    } catch (e) {
      if (selected === note && frame === current) { matched = false; magnify(); difference.textContent = failure(e) }
    }
  }

  function refresh() {
    const saved = notes.includes(selected)
    button('currentNote').hidden = selected === frame
    get('#noteActions').hidden = !saved
    button('noteJSON').hidden = !saved
    button('noteJSON').disabled = dirty()
    send.hidden = !saved || !canSend()
    send.disabled = dirty() || sending.has(selected.id) || sent.has(selected.id)
    send.textContent = sent.has(selected.id) ? 'Sent to dev' : sending.has(selected.id) ? 'Sending…' : 'Send to dev'
    save.disabled = !dirty() || (!field.value.trim() && !pin && kind === 'note')
    save.textContent = saved ? 'Save as new note' : 'Save note'
    for (const b of kinds) b.setAttribute('aria-pressed', String(b.dataset.kind === kind))
    point.dataset.kind = kind
    point.hidden = button('clearPin').hidden = !pin
    const heading = get('#noteFrame')
    heading.textContent = frameLabel(selected.state) + ' · ' + (Number(selected.state.tick) / 60).toFixed(2) + 's'
    const { width, height } = imageSize(selected.png)
    if (pin) {
      point.style.left = pin.x * 100 + '%'
      point.style.top = pin.y * 100 + '%'
      get('#pinLabel').textContent = 'X ' + pixel(pin.x, width) + '  ·  Y ' + pixel(pin.y, height)
    } else get('#pinLabel').textContent = 'Tap the frame to pin a detail'
    magnify()
  }

  function display(note: Review, scroll = true) {
    selected = note; field.value = note.text; kind = note.kind; pin = note.pin; delta = ''
    showView('original')
    void compare(note, frame)
    status.textContent = ''
    const { width, height } = imageSize(note.png)
    get('#noteShot').textContent = width + ' × ' + height
    get('pre').textContent = JSON.stringify(note.state, null, 2)
    get<HTMLDetailsElement>('details').open = false
    for (const item of list.children) item.setAttribute('aria-pressed', String((item as HTMLElement).dataset.id === note.id))
    refresh()
    if (scroll) dialog.scrollTop = 0
  }

  function library() {
    get('#noteCount').textContent = 'Saved notes (' + notes.length + ')'
    button('jumpToNotes').textContent = 'Saved (' + notes.length + ')'
    button('exportNotes').disabled = !notes.length
    if (!persist) get('#sessionHint').textContent = 'Memory only. Export before reloading or closing.'
    list.replaceChildren()
    for (const note of notes) {
      const item = document.createElement('button'), thumb = document.createElement('img')
      item.className = 'card'; item.dataset.id = note.id; item.dataset.kind = note.kind
      item.setAttribute('aria-pressed', String(note === selected))
      thumb.loading = 'lazy'; thumb.src = note.png; thumb.alt = ''
      const label = document.createElement('span'), name = document.createElement('b')
      name.textContent = labels[note.kind] + ' · ' + frameLabel(note.state, true)
      label.append(name, note.text || 'Frame ' + note.state.tick)
      item.append(thumb, label)
      item.onclick = () => { if (note !== selected && leave()) display(note) }
      list.append(item)
    }
  }

  function commit(next: Review[]) {
    notes = next
    if (persist) try { sessionStorage.setItem(storageKey, JSON.stringify(notes)) } catch { persist = false }
    library()
  }

  window.addEventListener('env:reload', () => {
    if (!dialog.open || !dirty()) return
    try { sessionStorage.setItem(draftKey, JSON.stringify({ ...selected, kind, pin, text: field.value })) } catch {}
  })

  function open(initial: Pin = null) {
    if (dialog.open || trigger.disabled || restoring) return
    try {
      const state = JSON.parse(JSON.stringify(capture()))
      frame = readReview({
        version: 1, id: newId(), created: new Date().toISOString(), state,
        png: canvas.toDataURL('image/png'), kind: 'note', pin: null, text: '',
      }, validate)
    } catch (e) { window.alert('Could not freeze this frame. ' + failure(e)); return }
    display(frame)
    if (initial) place(initial.x, initial.y)
    library()
    dialog.showModal()
  }

  trigger.setAttribute('aria-keyshortcuts', 'N')
  trigger.onclick = () => open()
  window.addEventListener('keydown', e => {
    if (dialog.open || trigger.disabled || e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.code !== 'KeyN') return
    if (e.target instanceof Element && e.target.closest('#inspector,input,select,textarea,[contenteditable]')) return
    e.preventDefault()
    open()
  })

  dialog.onkeydown = dialog.onkeyup = e => e.stopPropagation()
  dialog.oncancel = e => { if (!leave()) e.preventDefault() }
  button('doneNotes').onclick = () => { if (leave()) dialog.close() }
  button('currentNote').onclick = () => { if (leave()) display(frame) }
  const change = () => { if (image.src !== selected.png) showView('original'); status.textContent = ''; refresh() }
  field.oninput = change
  for (const b of kinds) b.onclick = () => { kind = b.dataset.kind as Kind; change() }
  button('clearPin').onclick = () => { pin = null; change() }
  const photo = button('pinFrame')

  function place(x: number, y: number) {
    const { width, height } = imageSize(selected.png)
    pin = { x: (pixel(x, width) + 0.5) / width, y: (pixel(y, height) + 0.5) / height }
    change()
  }
  photo.onclick = e => {
    const r = image.getBoundingClientRect()
    if (!r.width || !r.height) return
    place(e.detail ? (e.clientX - r.left) / r.width : 0.5, e.detail ? (e.clientY - r.top) / r.height : 0.5)
  }

  save.onclick = () => {
    const note: Review = { ...selected, id: newId(), created: new Date().toISOString(), kind, pin, text: field.value }
    commit([note, ...notes])
    display(note, false)
    status.textContent = persist ? 'Saved in this tab.' : 'Memory only. Export before reloading.'
  }
  button('recallNote').onclick = async () => {
    if (!leave()) return
    try {
      const state = structuredClone(selected.state)
      validate?.(state)
      restoring = true; status.textContent = 'Restoring frame…'; dialog.inert = true
      await restore(state)
      dialog.close()
    } catch (e) { status.textContent = failure(e) }
    finally { restoring = false; dialog.inert = false }
  }
  button('removeNote').onclick = () => {
    if (!window.confirm('Remove this saved note and its screenshot?')) return
    commit(notes.filter(n => n !== selected))
    display(frame)
  }
  function download(name: string, href: string) {
    const link = document.createElement('a'); link.href = href; link.download = name; link.click()
  }
  function json(name: string, value: unknown) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value)], { type: 'application/json' }))
    download(name + '.json', url); setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
  const filename = () => `env-${selected.state.sector}-${selected.state.tick}-${selected.id}`
  button('notePNG').onclick = () => download(filename() + '.png', selected.png)
  button('noteJSON').onclick = () => json(filename(), selected)
  button('exportNotes').onclick = () => json('env-feedback-' + Date.now(), { version: 1, reviews: notes })
  button('importNotes').onclick = () => file.click()
  file.onchange = async () => {
    const files = Array.from(file.files ?? []); file.value = ''
    if (!files.length) return
    try {
      const incoming: Review[] = []
      for (const src of files) for (const row of readList(JSON.parse(await src.text()), validate)) incoming.push(row)
      if (incoming.length) commit([...incoming, ...notes])
      status.textContent = `Imported ${incoming.length} notes.`
    } catch (e) { status.textContent = 'Import failed. ' + failure(e) }
  }
  send.onclick = async () => {
    if (!canSend() || selected === frame || send.disabled) return
    const note = selected
    try {
      const body = JSON.stringify(readReview(note, validate))
      sending.add(note.id); refresh()
      const res = await fetch('/__review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, mode: 'same-origin', body })
      const out = await res.json()
      if (!res.ok || out?.ok !== true) throw Error(out?.error || 'Rejected')
      sent.add(note.id); status.textContent = 'Sent note to dev server.'
    } catch (e) { status.textContent = failure(e) }
    finally { sending.delete(note.id); refresh() }
  }
}
