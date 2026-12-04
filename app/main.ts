import { fetchWayFromOsmApi, type OsmWay } from 'osm-lanes'
import { linesOf, matchEventRefined, recordWayOrientation, runChecks, type AnalysisResult, type AxisOrder, type Finding, type RoadEvent } from '../src/index'
import { formatBytes, h } from './dom'
import { fetchHighwaysInBbox, fetchHighwaysNear, nearestWay } from './osm'
import { renderInspector, showReversed, type InspectorState, type Tab } from './inspector'
import { RoadworksMap } from './map'
import { RecordList } from './records'
import { renderReport, type XsdState } from './report'
import { renderRtti } from './rtti'
import { URL_EXAMPLES } from './url-examples'
import type { WorkerRequest, WorkerResponse } from './worker'
import { validateWithXsd, XSD_MAX_BYTES } from './xsd'
import './style.css'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

const fileInput = $<HTMLInputElement>('file')
const progress = $('progress')
const progressBar = $('progress-bar')
const progressText = $('progress-text')
const urlOpen = $<HTMLButtonElement>('url-open')
const urlDialog = $<HTMLDialogElement>('url-dialog')
const urlForm = $<HTMLFormElement>('url-form')
const urlInput = $<HTMLInputElement>('url-input')
const urlError = $('url-error')
const urlCancel = $<HTMLButtonElement>('url-cancel')
const urlSubmit = $<HTMLButtonElement>('url-submit')
const urlProgress = $('url-progress')
const urlProgressBar = $('url-progress-bar')
const urlProgressText = $('url-progress-text')
const urlExamples = $('url-examples')
const reportEl = $('report')
const rttiEl = $('rtti')
const inspectorEl = $('inspector')
const hint = $('hint')
const intro = $('intro')
const modeRecords = $<HTMLButtonElement>('mode-records')
const modeOsm = $<HTMLButtonElement>('mode-osm')

let result: AnalysisResult | null = null
let file: File | null = null
/**
 * Numbers the loads of a file. The worker, the XML requests and the XSD validation answer later, and an answer for an
 * earlier load must not be shown with the file that is open now: each one checks that its number is still the current one.
 */
let loadId = 0
let axisOverride: AxisOrder | undefined
let profileOverride: string | undefined
let xsd: XsdState = { status: 'none' }
let idIndex = new Map<string, number>()
let visible: Set<number> | undefined
let urlAbort: AbortController | undefined
/** A URL load is downloading (it can be cancelled), reading (the dialog waits for the result) or idle. */
type UrlStage = 'idle' | 'downloading' | 'reading'
let urlStage: UrlStage = 'idle'

const state: InspectorState = { result: null, index: null, tab: 'record', xml: { status: 'idle' }, way: { status: 'idle' }, match: { status: 'idle' }, orientation: 0, wayReversed: false }

// ---------------------------------------------------------------------------------------- worker
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
let nextRequest = 1
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
  const m = ev.data
  if (m.type === 'progress') {
    if (m.id !== loadId) return
    const pct = m.totalBytes ? Math.min(100, (m.bytesRead / m.totalBytes) * 100) : 0
    const view = loadView()
    view.bar.style.width = `${pct.toFixed(1)}%`
    view.text.textContent = `${formatBytes(m.bytesRead)} of ${formatBytes(m.totalBytes)} read · ${m.situations.toLocaleString('en')} situations · ${m.records.toLocaleString('en')} records`
  } else if (m.type === 'result') {
    if (m.id === loadId) onResult(m.result)
  } else if (m.type === 'extracted') pending.get(m.requestId)?.resolve(m.text)
  else if (m.type === 'decompressed') pending.get(m.requestId)?.resolve(m.bytes)
  else if (m.type === 'error') {
    if (m.requestId !== undefined) pending.get(m.requestId)?.reject(new Error(m.message))
    else if (m.id === loadId) showLoadError(`Could not read the file: ${m.message}`)
  }
}

type Request = WorkerRequest extends infer R ? (R extends { requestId: number } ? Omit<R, 'requestId'> : never) : never

function request<T>(msg: Request): Promise<T> {
  const requestId = nextRequest++
  return new Promise<T>((resolve, reject) => {
    pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject })
    worker.postMessage({ ...msg, requestId } as WorkerRequest)
  }).finally(() => pending.delete(requestId))
}

// ------------------------------------------------------------------------------------------- map
const roadMap = new RoadworksMap($('map'), {
  onSelectEvent: (i) => select(i, false),
  onSelectWay: (id) => void loadWay(id, true),
  onSelectNear: (ll) => void loadWayNear(ll),
  onZoomHint: (text) => {
    hint.hidden = !text
    hint.textContent = text ?? ''
  },
})

function setMode(mode: 'records' | 'osm') {
  roadMap.setMode(mode)
  modeRecords.classList.toggle('active', mode === 'records')
  modeOsm.classList.toggle('active', mode === 'osm')
  modeRecords.setAttribute('aria-pressed', String(mode === 'records'))
  modeOsm.setAttribute('aria-pressed', String(mode === 'osm'))
}
modeRecords.onclick = () => setMode('records')
modeOsm.onclick = () => setMode('osm')

// --------------------------------------------------------------------------------------- records
const records = new RecordList(
  $('records'),
  (i) => select(i, true),
  (v) => {
    visible = v
    if (result) void roadMap.setEvents(result.events, result.recordPassability, v)
  },
)

// ------------------------------------------------------------------------------------------ load
/** A file from the file picker or dropped on the page. It replaces a URL load that is still open. */
function loadFile(f: File) {
  stopUrlLoad()
  openFile(f)
}

function openFile(f: File) {
  file = f
  axisOverride = undefined
  profileOverride = undefined
  analyse()
}

/** Where the progress of the current load goes: the URL dialog while it is open, otherwise the feed pane. */
function loadView() {
  return urlDialog.open ? { box: urlProgress, bar: urlProgressBar, text: urlProgressText } : { box: progress, bar: progressBar, text: progressText }
}

function showLoadError(message: string) {
  if (urlDialog.open) showUrlError(message)
  else {
    progress.hidden = false
    progressText.textContent = message
  }
}

function analyse() {
  if (!file) return
  const id = ++loadId
  result = null
  xsd = { status: 'none' }
  state.result = null
  // Nothing of the last file stays: not its selection on the map, in the list and in the inspector, nor the
  // match and the way for that selection, nor a match that is still running. The map no longer draws its
  // records, so none of them can be clicked while the new file loads.
  select(null, false)
  void roadMap.setEvents([], {}, new Set())
  intro.hidden = true
  const view = loadView()
  view.box.hidden = false
  view.box.classList.remove('indeterminate')
  view.bar.style.width = '0%'
  view.text.textContent = `Reading ${file.name}…`
  reportEl.replaceChildren()
  rttiEl.replaceChildren()
  records.setResult(null)
  roadMap.showCandidates(null)
  render()
  worker.postMessage({ type: 'analyse', id, file, fileName: file.name, axisOrder: axisOverride, profileId: profileOverride } satisfies WorkerRequest)
}

function onResult(r: AnalysisResult) {
  result = r
  idIndex = new Map(r.events.map((e, i) => [e.id, i]))
  progress.hidden = true
  if (urlStage === 'reading') {
    setUrlStage('idle')
    urlDialog.close() // the feed has loaded, so the dialog is done
  }
  state.result = r
  renderReportPanel()
  records.setResult(r)
  void roadMap.setEvents(r.events, r.recordPassability, visible).then(() => roadMap.fitEvents(r.events))
  document.title = `${r.fileName ?? 'DATEX II'} · NAP Roadworks Viewer`
  render()
}

function renderReportPanel() {
  if (!result) return
  renderRtti(rttiEl, result, xsd, {
    onRecord: (id) => {
      const i = idIndex.get(id)
      if (i !== undefined) {
        state.tab = 'qa'
        select(i, true)
      }
    },
  }, { source: 'file' })
  renderReport(reportEl, result, xsd, {
    onProfile: (id) => {
      profileOverride = id
      runChecks(result!, id)
      records.refresh()
      renderReportPanel()
      render()
    },
    onAxisOrder: (o) => {
      axisOverride = o === 'auto' ? undefined : o
      const keep = profileOverride
      analyse()
      profileOverride = keep
    },
    onXsd: (files, main) => void runXsd(files, main),
    onFinding: (f: Finding) => {
      const id = f.recordIds?.[0]
      const i = id !== undefined ? idIndex.get(id) : result?.events.findIndex((e) => e.situationId === f.situationId)
      if (i !== undefined && i >= 0) {
        state.tab = f.layer === 'lanes' ? 'lanes' : f.layer === 'rtti' ? 'qa' : 'record'
        select(i, true)
      }
    },
  })
}

async function runXsd(files: File[], main: string) {
  if (!file) return
  const id = loadId
  xsd = { status: 'running' }
  renderReportPanel()
  let outcome: XsdState
  try {
    const bytes = await request<Uint8Array>({ type: 'decompress' })
    if (bytes.length > XSD_MAX_BYTES) throw new Error(`The document is ${formatBytes(bytes.length)}; XSD validation in the browser is limited to ${formatBytes(XSD_MAX_BYTES)}.`)
    outcome = { status: 'done', outcome: await validateWithXsd(bytes, files, main) }
  } catch (e) {
    outcome = { status: 'error', message: (e as Error).message }
  }
  if (id !== loadId) return // another file has been opened since: this is not the outcome for it
  xsd = outcome
  renderReportPanel()
}

// ------------------------------------------------------------------------------------- selection
/** Delay before matching a newly selected record, so browsing the list with the arrow keys does not start a match per record. */
const AUTO_MATCH_DELAY_MS = 250
let autoMatch: ReturnType<typeof setTimeout> | undefined

/** The event the inspector shows: the selected record, or the overall record of a situation. */
const currentEvent = (): RoadEvent | undefined => state.overall ?? (result && state.index !== null ? result.events[state.index] : undefined)

function select(i: number | null, fromList: boolean) {
  if (i !== null && !result?.events[i]) return // no file is open (one is loading), or this is not one of its records
  matchAbort?.abort()
  wayAbort?.abort()
  clearTimeout(autoMatch)
  state.index = i
  state.overall = undefined
  void roadMap.showOverall(null, false)
  state.xml = { status: 'idle' }
  state.match = { status: 'idle' }
  state.way = { status: 'idle' }
  state.overpass = undefined
  state.confirmedKey = undefined
  roadMap.showCandidates(null)
  roadMap.select(i, fromList)
  void roadMap.showDetail(i !== null && result ? (result.events[i] ?? null) : null)
  records.select(i, true)
  showCurrentWay()
  if (state.tab === 'xml') void loadXml('record')
  // Match every record with a line right away; the best way is loaded when matching is done.
  const e = i !== null ? result?.events[i] : undefined
  if (e && linesOf(e.geometry).length) {
    state.match = { status: 'loading', note: 'Reading road tiles…' }
    autoMatch = setTimeout(() => void runMatch(), AUTO_MATCH_DELAY_MS)
  }
  render()
}

/**
 * Opens the overall record of a situation in the inspector and highlights it on the map. It is not one of
 * the file's records: it has no place in the list, and no match, QA or lane tab.
 */
function selectOverall(situationId: string) {
  const overall = result?.situations.find((s) => s.id === situationId)?.overall
  if (!overall) return
  select(null, false)
  state.overall = overall
  if (state.tab === 'qa' || state.tab === 'lanes' || state.tab === 'match') state.tab = 'record'
  void roadMap.showOverall(overall, true)
  if (state.tab === 'xml') void loadXml('record')
  render()
}

/**
 * Shows the loaded way on the map, reversed when the selected record runs against a two-way way,
 * and remembers the record's direction relative to it for the inspector.
 */
function showCurrentWay() {
  const way = state.way.status === 'done' ? state.way.value : null
  const e = result && state.index !== null ? result.events[state.index] : undefined
  const lines = linesOf(e?.geometry)
  state.orientation = way?.geometry && lines.length ? recordWayOrientation(lines, way.geometry.map((p) => [p.lon, p.lat])) : 0
  state.wayReversed = !!way && showReversed(way, state.orientation)
  roadMap.showWay(way, state.wayReversed)
}

function render() {
  renderInspector(inspectorEl, state, {
    setTab: (t: Tab) => {
      state.tab = t
      if (t === 'xml' && state.xml.status === 'idle') void loadXml('record')
      render()
    },
    loadXml: (w) => void loadXml(w),
    runMatch: () => void runMatch(),
    chooseCandidate: (key, wayId) => {
      state.confirmedKey = key
      if (wayId) void loadWay(wayId, false)
      else {
        const c = state.match.status === 'done' ? state.match.value.ranked.find((r) => r.candidate.key === key)?.candidate : undefined
        const mid = c && midpoint(c.lines)
        if (mid) void loadWayNear(mid, false)
      }
      render()
    },
    selectRecord: (id) => {
      const i = idIndex.get(id)
      if (i !== undefined) select(i, true)
    },
    selectOverall,
  })
}

async function loadXml(which: 'record' | 'situation') {
  const e = currentEvent()
  if (!e) return
  const span = which === 'record' ? e.span : e.situationSpan
  const id = loadId
  const current = () => id === loadId && currentEvent() === e // the same record of the same file is still selected
  state.xml = { status: 'loading' }
  render()
  try {
    const text = await request<string>({ type: 'extract', start: span.start, end: span.end })
    if (!current()) return
    state.xml = { status: 'done', value: { which, text } }
  } catch (err) {
    if (!current()) return
    state.xml = { status: 'error', message: (err as Error).message }
  }
  render()
}

// ------------------------------------------------------------------------------------------- OSM
const wayCache = new Map<string, OsmWay>()
state.ways = wayCache
let wayAbort: AbortController | undefined

async function loadWay(id: string, showTab: boolean) {
  wayAbort?.abort()
  const ac = (wayAbort = new AbortController())
  state.way = { status: 'loading', id }
  if (showTab) state.tab = state.index !== null && state.tab === 'lanes' ? 'lanes' : 'osm'
  render()
  try {
    let way = wayCache.get(id)
    if (!way) {
      way = await fetchWayFromOsmApi(id, { signal: ac.signal })
      wayCache.set(id, way)
    }
    if (ac.signal.aborted) return
    state.way = { status: 'done', value: way, id }
  } catch (err) {
    if (ac.signal.aborted) return
    state.way = { status: 'error', message: (err as Error).message, id }
  }
  showCurrentWay()
  render()
}

/** A vertex in the middle of the longest line. */
function midpoint(lines: Array<Array<[number, number]>>): [number, number] | undefined {
  const l = [...lines].sort((a, b) => b.length - a.length)[0]
  return l?.[Math.floor(l.length / 2)]
}

async function loadWayNear([lon, lat]: [number, number], showTab = true) {
  wayAbort?.abort()
  const ac = (wayAbort = new AbortController())
  state.way = { status: 'loading' }
  if (showTab) state.tab = state.tab === 'lanes' ? 'lanes' : 'osm'
  render()
  try {
    const near = nearestWay(await fetchHighwaysNear(lon, lat, 25, ac.signal), lon, lat)
    if (ac.signal.aborted) return
    if (!near || near.distanceM > 25) throw new Error('No OSM road within 25 m of the click.')
    wayCache.set(near.way.id, near.way)
    state.way = { status: 'done', value: near.way, id: near.way.id }
  } catch (err) {
    if (ac.signal.aborted) return
    state.way = { status: 'error', message: (err as Error).message }
  }
  showCurrentWay()
  render()
}

// -------------------------------------------------------------------------------------- matching
let matchAbort: AbortController | undefined

async function runMatch() {
  const e = result && state.index !== null ? result.events[state.index] : undefined
  if (!e) return
  const lines = linesOf(e.geometry)
  if (!lines.length) return
  matchAbort?.abort()
  const ac = (matchAbort = new AbortController())
  state.match = { status: 'loading', note: 'Reading road tiles…' }
  render()
  try {
    const { candidates, tiles, failed, truncated } = await roadMap.collectCandidates(
      lines,
      (note) => {
        if (ac.signal.aborted) return
        state.match = { status: 'loading', note }
        render()
      },
      ac.signal,
    )
    if (ac.signal.aborted) return
    const m = await matchEventRefined(lines, candidates, (bbox, highways) =>
        fetchHighwaysInBbox(bbox, highways, {
          signal: ac.signal,
          onStatus: (text) => {
            if (ac.signal.aborted) return
            state.overpass = text
            render()
          },
        }),
      {
        roadNumber: e.roadNumber,
        onFetch: (r) => {
          if (ac.signal.aborted) return
          state.overpass = `Fetching the OSM ways (highway=${r.highways.join('|')}) of merged tile feature ${r.key} from Overpass…`
          render()
        },
      },
    )
    state.overpass = undefined
    if (ac.signal.aborted) return
    state.match = { status: 'done', value: { ...m, tiles, failedTiles: failed, truncated } }
    roadMap.showCandidates(m)
    // Load the best-scoring way of the sequence (not the first along the record): it explains most.
    const first = m.ranked.find((r) => m.sequence.includes(r))
    if (m.status !== 'none' && first) {
      state.confirmedKey = first.candidate.key
      const mid = midpoint(first.candidate.lines)
      if (first.candidate.osmWayId) void loadWay(first.candidate.osmWayId, false)
      else if (mid) void loadWayNear(mid, false)
    }
  } catch (err) {
    if (!ac.signal.aborted) {
      state.overpass = undefined
      state.match = { status: 'error', message: (err as Error).message }
    }
  }
  render()
}

// ------------------------------------------------------------------------------------ file input
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0]
  if (f) loadFile(f)
  fileInput.value = ''
})
$('pick').addEventListener('click', () => fileInput.click())
$('intro-pick').addEventListener('click', () => fileInput.click())

// ------------------------------------------------------------------------------------ URL input
urlOpen.addEventListener('click', () => {
  if (!urlDialog.open) urlDialog.showModal()
  urlInput.focus()
})

urlCancel.addEventListener('click', () => urlDialog.close())

// The examples come from url-examples.ts. Each Open button downloads its file like an address typed into the form.
const exampleButtons: HTMLButtonElement[] = []
for (const ex of URL_EXAMPLES) {
  const button = h('button', { type: 'button', 'aria-label': `Open ${ex.title}`, onclick: () => void loadUrl(new URL(ex.url)) }, 'Open')
  exampleButtons.push(button)
  urlExamples.append(h('li', null,
    h('p', { class: 'example-provider' }, ex.provider),
    h('p', { class: 'example-title' }, ex.title),
    h('p', { class: 'example-licence muted' }, 'Licence: ', ex.licence),
    h('div', { class: 'example-actions' },
      h('a', { href: ex.portalUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Dataset page on the portal'),
      button)))
}

urlForm.addEventListener('submit', (e) => {
  e.preventDefault()
  let url: URL
  try {
    url = new URL(urlInput.value.trim())
  } catch {
    showUrlError('Enter the complete address, starting with https://')
    return
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    showUrlError('Only http:// and https:// addresses can be opened.')
    return
  }
  void loadUrl(url)
})

// Escape cancels a download. Once the file is being read, the dialog stays open until the feed has loaded or has failed.
urlDialog.addEventListener('cancel', (e) => {
  if (urlStage === 'reading') e.preventDefault()
})

urlDialog.addEventListener('close', () => {
  if (urlStage === 'downloading') urlAbort?.abort()
  setUrlStage('idle')
  urlProgress.hidden = true
  clearUrlError()
})

/** Ends a URL load that is still downloading and closes the dialog. */
function stopUrlLoad() {
  urlAbort?.abort()
  setUrlStage('idle')
  if (urlDialog.open) urlDialog.close()
}

/** The form is open for input while idle; a download can be cancelled, a file being read cannot. */
function setUrlStage(stage: UrlStage) {
  urlStage = stage
  urlInput.disabled = stage !== 'idle'
  urlSubmit.disabled = stage !== 'idle'
  urlCancel.disabled = stage === 'reading'
  for (const b of exampleButtons) b.disabled = stage !== 'idle'
}

function showUrlError(message: string) {
  setUrlStage('idle')
  urlProgress.hidden = true
  urlError.textContent = message
  urlError.hidden = false
}

function clearUrlError() {
  urlError.hidden = true
  urlError.textContent = ''
}

function showUrlProgress(text: string) {
  urlProgress.hidden = false
  urlProgress.classList.add('indeterminate') // the size is not known while the body downloads
  urlProgressBar.style.width = '0%'
  urlProgressText.textContent = text
}

/**
 * Downloads a feed with the browser and analyses it like a dropped file. The dialog shows the download and the
 * analysis, and stays open until the feed has loaded or the error is shown in it. A server that does not allow
 * cross-origin requests makes fetch fail without a status, so that failure is reported as a likely CORS problem.
 */
async function loadUrl(url: URL) {
  urlAbort?.abort()
  const ac = (urlAbort = new AbortController())
  const name = fileNameOf(url)
  clearUrlError()
  setUrlStage('downloading')
  showUrlProgress(`Downloading ${name} from ${url.host}…`)

  let response: Response
  try {
    response = await fetch(url, { cache: 'no-cache', signal: ac.signal })
  } catch {
    if (ac.signal.aborted) return
    showUrlError(`Could not download from ${url.host}. The server may not allow requests from other websites (CORS) or may be unreachable. Download the file and drop it onto the page instead.`)
    return
  }
  if (!response.ok) {
    showUrlError(`${url.host} answered ${response.status} ${response.statusText}.`)
    return
  }

  let blob: Blob
  try {
    blob = await readBlob(response, (bytes) => {
      if (!ac.signal.aborted) urlProgressText.textContent = `Downloading ${name}: ${formatBytes(bytes)}`
    })
  } catch (err) {
    if (ac.signal.aborted) return
    showUrlError(`The download from ${url.host} was interrupted: ${(err as Error).message}`)
    return
  }
  if (ac.signal.aborted) return
  setUrlStage('reading')
  openFile(new File([blob], name, { type: blob.type }))
}

/** Reads the body in chunks, so the progress shows while a large feed downloads. */
async function readBlob(response: Response, onBytes: (bytes: number) => void): Promise<Blob> {
  const reader = response.body?.getReader()
  if (!reader) return response.blob()
  const parts: BlobPart[] = []
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    bytes += value.byteLength
    onBytes(bytes)
  }
  return new Blob(parts, { type: response.headers.get('content-type') ?? '' })
}

/** The last path segment of the URL, which becomes the file name shown in the report. */
function fileNameOf(url: URL): string {
  const segment = url.pathname.split('/').pop() ?? ''
  try {
    return decodeURIComponent(segment) || url.hostname
  } catch {
    return segment || url.hostname
  }
}

/**
 * `npm run dev:feed -- <file>` opens the page with ?command-line-feed. The development server then serves that one
 * file from the same origin, and it is analysed like a dropped file.
 */
async function loadCommandLineFeed() {
  let response: Response
  try {
    response = await fetch(`${import.meta.env.BASE_URL}command-line-feed`, { cache: 'no-store' })
  } catch {
    showLoadError('The file from the command line could not be read. Start the viewer with npm run dev:feed -- <file>.')
    return
  }
  const name = response.headers.get('x-feed-name')
  if (!response.ok || !name) {
    showLoadError('No file was given on the command line. Start the viewer with npm run dev:feed -- <file>.')
    return
  }
  const blob = await response.blob()
  loadFile(new File([blob], decodeURIComponent(name), { type: blob.type }))
}

let dragDepth = 0
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  dragDepth++
  document.body.classList.add('dragging')
})
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
})
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) document.body.classList.remove('dragging')
})
window.addEventListener('drop', (e) => {
  e.preventDefault()
  dragDepth = 0
  document.body.classList.remove('dragging')
  const f = e.dataTransfer?.files?.[0]
  if (f) loadFile(f)
})

// Small screens: switch between the three panes.
for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-view]'))
  btn.addEventListener('click', () => {
    document.body.dataset['view'] = btn.dataset['view']
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-view]')) b.classList.toggle('active', b === btn)
    if (btn.dataset['view'] === 'map') roadMap.map.resize()
  })

// The "Privacy" link in the map attribution opens the privacy dialog instead of following #privacy.
const privacyDialog = $('privacy') as HTMLDialogElement
document.addEventListener('click', (e) => {
  // Matched by href: MapLibre's attribution control drops other attributes such as data-*.
  if (!(e.target instanceof Element) || !e.target.closest('a[href="#privacy"]')) return
  e.preventDefault()
  privacyDialog.showModal()
})

window.addEventListener('keydown', (e) => {
  if (privacyDialog.open || urlDialog.open) return // Esc closes the dialog, not the selection.
  if (e.key === 'Escape' && (state.index !== null || state.overall) && !(e.target instanceof HTMLInputElement)) select(null, false)
})

setMode('records')
render()

// Opened by npm run dev:feed: load the file that the development server serves.
if (new URLSearchParams(location.search).has('command-line-feed')) void loadCommandLineFeed()

// Development-only handle for debugging in the browser console.
if (import.meta.env.DEV) Object.assign(window, { __nrv: { roadMap, state, records } })
