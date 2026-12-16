// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnalysisResult } from '../../src/index'
import type { WorkerRequest, WorkerResponse } from '../../app/worker'
import type { XsdOutcome } from '../../app/xsd'
import { LINE_C, V2_MDM, V2_NO_CONFLICT, v2ClosureRec, v2Doc, v2Impact, v2Rec, v2RoadworksLayout, v2Situation } from '../fixtures'
import { analyse, deferred, pageBody, trackListeners, wait } from './support'

// main.ts is the page: it finds its elements by id, starts the worker and the map, and keeps the state of the open
// file. The tests load it into a page built from app/index.html, with the map and the worker replaced by stubs
// that record what main.ts asks of them and answer when the test says so.
const fake = vi.hoisted(() => {
  type Call = [name: string, ...args: unknown[]]
  return {
    /** What main.ts asked the map to do. */
    calls: [] as Call[],
    handlers: undefined as undefined | { onSelectEvent(i: number): void },
    /** The map of the page that was imported last. */
    current: undefined as unknown,
    /** Answers the map's request for road candidates (a match). */
    collect: undefined as undefined | ((signal: AbortSignal) => Promise<unknown>),
    /** Answers the XSD validation. */
    validate: undefined as undefined | (() => Promise<unknown>),
  }
})

vi.mock('../../app/map', () => ({
  TYPE_COLORS: { fullClosure: '#c8102e', partialClosure: '#e8740c', roadworks: '#7b4fc9', unknown: '#6b7280' },
  RoadworksMap: class {
    readonly map = { resize() {}, getZoom: () => 12 }
    constructor(_el: HTMLElement, handlers: NonNullable<typeof fake.handlers>) {
      fake.handlers = handlers
      fake.current = this
    }
    // main.ts is imported anew for each test. The timers and requests of the test before can still run;
    // what they ask of their map is not recorded, and a match never answers.
    private log(call: [string, ...unknown[]]) {
      if (fake.current === this) fake.calls.push(call)
    }
    setMode(mode: string) {
      this.log(['setMode', mode])
    }
    async setEvents(events: unknown[], _passability: unknown, visible?: Set<number>) {
      this.log(['setEvents', events.length, visible?.size])
    }
    fitEvents() {
      this.log(['fitEvents'])
    }
    select(index: number | null, fit: boolean) {
      this.log(['select', index, fit])
    }
    async showDetail(event: unknown) {
      this.log(['showDetail', event ? 'record' : null])
    }
    async showOverall(event: unknown, fit: boolean) {
      this.log(['showOverall', event ? 'overall' : null, fit])
    }
    showWay(way: unknown, reversed: boolean) {
      this.log(['showWay', way ? 'way' : null, reversed])
    }
    showCandidates(match: unknown) {
      this.log(['showCandidates', match ? 'match' : null])
    }
    collectCandidates(_lines: unknown, _onStatus: unknown, signal: AbortSignal) {
      return fake.current === this ? fake.collect!(signal) : new Promise<never>(() => {})
    }
  },
}))
vi.mock('../../app/xsd', () => ({ XSD_MAX_BYTES: 1_000_000, validateWithXsd: () => fake.validate!() }))
vi.mock('../../app/osm', () => ({ fetchHighwaysInBbox: async () => [], fetchHighwaysNear: async () => [], nearestWay: () => null }))

type AnalyseRequest = Extract<WorkerRequest, { type: 'analyse' }>

class FakeWorker {
  static instance: FakeWorker
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null = null
  readonly posted: WorkerRequest[] = []
  constructor() {
    FakeWorker.instance = this
  }
  postMessage(m: WorkerRequest) {
    this.posted.push(m)
  }
  emit(m: WorkerResponse) {
    this.onmessage?.({ data: m } as MessageEvent<WorkerResponse>)
  }
  analyses(): AnalyseRequest[] {
    return this.posted.filter((m): m is AnalyseRequest => m.type === 'analyse')
  }
  /** The latest request of this type, for example the extract of the XML. */
  last<T extends WorkerRequest['type']>(type: T): Extract<WorkerRequest, { type: T }> {
    return this.posted.filter((m): m is Extract<WorkerRequest, { type: T }> => m.type === type).at(-1)!
  }
}

const OUTCOME: XsdOutcome = { valid: true, schemaFiles: ['stale-schema.xsd'], mainSchema: 'stale-schema.xsd', errors: [], errorCount: 0, durationMs: 5 }
const NO_CANDIDATES = { candidates: [], tiles: 0, failed: 0, truncated: false }

let listeners: ReturnType<typeof trackListeners>

beforeEach(async () => {
  listeners = trackListeners()
  vi.stubGlobal('Worker', FakeWorker)
  fake.calls.length = 0
  fake.collect = undefined
  fake.validate = undefined
  vi.resetModules()
  document.body.innerHTML = pageBody()
  await import('../../app/main')
})

afterEach(() => {
  listeners.release()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const $ = (id: string) => document.getElementById(id)!
const worker = () => FakeWorker.instance
const text = (id: string) => $(id).textContent ?? ''
const recordsSummary = () => $('records').querySelector('.summary')?.textContent ?? ''
/** The XSD section of the report: "not performed", the progress, an outcome or an error. */
const xsdSection = () => [...$('report').querySelectorAll('section')].find((s) => s.querySelector('h3')?.textContent?.includes('XSD validation'))?.textContent ?? ''
const selectCalls = () => fake.calls.filter(([name]) => name === 'select')
const lastSelect = () => selectCalls().at(-1)

/** Opens a file the way the file picker does; the worker has not answered yet. */
function openFile(name: string, xml: string): AnalyseRequest {
  const input = $('file') as HTMLInputElement
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([xml], name, { type: 'application/xml' })] })
  input.dispatchEvent(new Event('change'))
  return worker().analyses().at(-1)!
}

const deliver = (request: AnalyseRequest, result: AnalysisResult) => worker().emit({ type: 'result', id: request.id, result })

/** Opens a file and lets the worker answer it. */
async function load(name: string, xml: string): Promise<AnalyseRequest> {
  const request = openFile(name, xml)
  deliver(request, await analyse(xml, name))
  return request
}

const tab = (label: string) => [...$('inspector').querySelectorAll('button')].find((b) => b.textContent === label)!
const escape = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

describe('opening another file', () => {
  it('shows the records of a file once the worker has answered', async () => {
    await load('a.xml', V2_MDM)
    expect(recordsSummary()).toMatch(/^5 of 5 records/)
    expect(text('inspector')).toContain('Select a record in the list or on the map.')
    expect(document.title).toBe('a.xml · NAP Roadworks Viewer')
  })

  it('clears the selection on the map and in the inspector, and the way and match drawn for it', async () => {
    await load('a.xml', V2_MDM)
    fake.handlers!.onSelectEvent(0)
    expect(text('inspector')).toContain('S-1-W')
    expect(lastSelect()).toEqual(['select', 0, false])

    fake.calls.length = 0
    openFile('b.xml', V2_NO_CONFLICT)
    expect(lastSelect()).toEqual(['select', null, false])
    expect(fake.calls).toContainEqual(['showDetail', null])
    expect(fake.calls).toContainEqual(['showWay', null, false])
    expect(fake.calls).toContainEqual(['showCandidates', null])
    expect(text('inspector')).not.toContain('S-1-W')
    expect(text('inspector')).toContain('Load a DATEX II file')
  })

  it('draws nothing of the old file on the map while the new one loads', async () => {
    await load('a.xml', V2_MDM)
    fake.calls.length = 0
    openFile('b.xml', V2_NO_CONFLICT)
    expect(fake.calls).toContainEqual(['setEvents', 0, 0])
    expect(fake.calls.filter(([name, count]) => name === 'setEvents' && (count as number) > 0)).toEqual([])
  })

  it('leaves the map with no selection once the new file has loaded', async () => {
    await load('a.xml', V2_MDM)
    fake.handlers!.onSelectEvent(1)
    await load('b.xml', V2_NO_CONFLICT)
    expect(lastSelect()).toEqual(['select', null, false])
    expect(text('inspector')).toContain('Select a record in the list or on the map.')
    expect($('records').querySelector('.rec.selected')).toBeNull()
  })

  it('takes Escape to clear a selection made in the new file', async () => {
    await load('a.xml', V2_MDM)
    fake.handlers!.onSelectEvent(1)
    await load('b.xml', V2_NO_CONFLICT)
    fake.handlers!.onSelectEvent(0)
    expect(lastSelect()).toEqual(['select', 0, false])
    escape()
    expect(lastSelect()).toEqual(['select', null, false])
  })

  it('ignores a click on the map while the next file loads', async () => {
    await load('a.xml', V2_MDM)
    openFile('b.xml', V2_NO_CONFLICT)
    fake.calls.length = 0
    fake.handlers!.onSelectEvent(2)
    expect(selectCalls().filter(([, index]) => index === 2)).toEqual([])
    expect(text('inspector')).not.toContain('S-')
    expect(text('inspector')).toContain('Load a DATEX II file')
    expect($('records').querySelector('.rec')).toBeNull()
  })
})

describe('work that was started for the previous file', () => {
  it('drops a match that is still running', async () => {
    await load('a.xml', V2_MDM)
    const roads = deferred<unknown>()
    const signals: AbortSignal[] = []
    fake.collect = (signal) => {
      signals.push(signal)
      return roads.promise
    }
    fake.handlers!.onSelectEvent(0)
    await wait(300) // the match starts after a short delay
    expect(signals).toHaveLength(1)

    await load('b.xml', V2_NO_CONFLICT)
    roads.resolve(NO_CANDIDATES)
    await wait(20)
    expect(signals[0]!.aborted).toBe(true)
    expect(fake.calls).not.toContainEqual(['showCandidates', 'match'])
    expect(text('inspector')).not.toContain('Reading road tiles')
  })

  it('drops an XSD validation that is still running', async () => {
    await load('a.xml', V2_MDM)
    const outcome = deferred<XsdOutcome>()
    fake.validate = () => outcome.promise
    const input = $('report').querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['<schema/>'], 'stale-schema.xsd')] })
    input.dispatchEvent(new Event('change'))
    expect(xsdSection()).toContain('Validating')
    worker().emit({ type: 'decompressed', requestId: worker().last('decompress').requestId, bytes: new Uint8Array([1, 2, 3]) })
    await wait()

    await load('b.xml', V2_NO_CONFLICT)
    expect(xsdSection()).toContain('not performed')
    outcome.resolve(OUTCOME)
    await wait(20)
    expect(xsdSection()).toContain('not performed')
    expect(xsdSection()).not.toContain('stale-schema.xsd')
    expect(text('rtti')).not.toContain('stale-schema.xsd')
  })

  it('drops an XSD validation that fails after the next file has loaded', async () => {
    await load('a.xml', V2_MDM)
    const outcome = deferred<XsdOutcome>()
    fake.validate = () => outcome.promise
    const input = $('report').querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['<schema/>'], 'x.xsd')] })
    input.dispatchEvent(new Event('change'))
    worker().emit({ type: 'decompressed', requestId: worker().last('decompress').requestId, bytes: new Uint8Array([1]) })
    await wait()

    await load('b.xml', V2_NO_CONFLICT)
    outcome.reject(new Error('schema of the old file is broken'))
    await wait(20)
    expect(xsdSection()).toContain('not performed')
    expect(xsdSection()).not.toContain('schema of the old file is broken')
  })

  it('drops the XML that was requested for a record of the previous file', async () => {
    await load('a.xml', V2_MDM)
    fake.handlers!.onSelectEvent(1)
    tab('XML').click()
    const stale = worker().last('extract')

    await load('b.xml', V2_NO_CONFLICT)
    fake.handlers!.onSelectEvent(1) // the same position in the new file, with the XML tab still open
    const current = worker().last('extract')
    expect(current.requestId).not.toBe(stale.requestId)

    worker().emit({ type: 'extracted', requestId: stale.requestId, text: '<old-file-record/>' })
    await wait()
    expect(text('inspector')).not.toContain('old-file-record')
    worker().emit({ type: 'extracted', requestId: current.requestId, text: '<new-file-record/>' })
    await wait()
    expect(text('inspector')).toContain('new-file-record')
  })

  it('shows the failure of the XML request for the record that is open', async () => {
    await load('a.xml', V2_MDM)
    fake.handlers!.onSelectEvent(1)
    tab('XML').click()
    worker().emit({ type: 'error', requestId: worker().last('extract').requestId, message: 'cannot read the range' })
    await wait()
    expect(text('inspector')).toContain('cannot read the range')
  })

  it('drops the result of a file that a newer one has replaced, whichever answer comes first', async () => {
    const first = openFile('a.xml', V2_MDM)
    const second = openFile('b.xml', V2_NO_CONFLICT)
    expect(second.id).not.toBe(first.id)
    const resultA = await analyse(V2_MDM, 'a.xml')
    const resultB = await analyse(V2_NO_CONFLICT, 'b.xml')

    deliver(first, resultA) // the answer for the old file arrives while the new one is still read
    expect(recordsSummary()).toBe('')
    expect($('progress').hidden).toBe(false)
    expect(text('progress-text')).toContain('Reading b.xml')

    deliver(second, resultB)
    expect(recordsSummary()).toMatch(new RegExp(`^${resultB.events.length} of ${resultB.events.length} records`))
    expect(document.title).toBe('b.xml · NAP Roadworks Viewer')

    deliver(first, resultA) // and once more, after the new one is shown
    expect(recordsSummary()).toMatch(new RegExp(`^${resultB.events.length} of ${resultB.events.length} records`))
    expect(document.title).toBe('b.xml · NAP Roadworks Viewer')
  })

  it('drops the progress and the error of a file that a newer one has replaced', async () => {
    const first = openFile('a.xml', V2_MDM)
    openFile('b.xml', V2_NO_CONFLICT)

    worker().emit({ type: 'progress', id: first.id, bytesRead: 10, totalBytes: 100, situations: 7, records: 9 })
    expect(text('progress-text')).toContain('Reading b.xml')

    worker().emit({ type: 'error', id: first.id, message: 'the old file is broken' })
    expect(text('progress-text')).not.toContain('the old file is broken')
    expect(text('progress-text')).toContain('Reading b.xml')
  })

  it('still reports an error of the file that is open', async () => {
    openFile('a.xml', V2_MDM)
    const second = openFile('b.xml', V2_NO_CONFLICT)
    worker().emit({ type: 'error', id: second.id, message: 'unexpected end of file' })
    expect(text('progress-text')).toContain('Could not read the file: unexpected end of file')
  })
})

describe('the Record tab', () => {
  const rsaPlan = () => [...$('inspector').querySelectorAll('dt')].find((d) => d.textContent === 'RSA plan')?.nextElementSibling?.textContent

  it('shows the RSA plan of the works with its source element, and no row for a record without one', async () => {
    await load('a.xml', v2Doc(v2Situation('P-1', v2Rec('P-1-A', LINE_C, { after: v2RoadworksLayout('D III / 1r') }), v2Rec('P-1-B', LINE_C))))
    fake.handlers!.onSelectEvent(0)
    expect(rsaPlan()).toBe('D III / 1rroadworksLayout')
    fake.handlers!.onSelectEvent(1)
    expect(text('inspector')).toContain('P-1-B')
    expect(rsaPlan()).toBeUndefined()
  })
})

// The overall record of a situation (situationExtension/overallSituation) is no record of the file: it is not in the
// list. It is opened from the inspector and highlighted on the map for as long as it is open.
describe('the overall record of a situation', () => {
  const WITH_OVERALL = v2Doc(
    v2Situation('G-1', v2ClosureRec('G-1-C', LINE_C, { cause: 'G-1-gesamt', impact: v2Impact('xx2oo') })).replace(
      '\n    </situation>',
      `<situationExtension><situationExtended><overallSituation xsi:type="MaintenanceWorks" id="G-1-gesamt" version="3"><situationRecordCreationTime>2026-04-01T00:00:00+02:00</situationRecordCreationTime><groupOfLocations xsi:type="Linear"><linearExtension><linearExtended><gmlLineString><posList>${LINE_C}</posList></gmlLineString></linearExtended></linearExtension></groupOfLocations></overallSituation></situationExtended></situationExtension>\n    </situation>`,
    ),
  )
  const overallLink = () => [...$('inspector').querySelectorAll('button')].find((b) => b.textContent === 'G-1-gesamt')!
  const overallCalls = () => fake.calls.filter(([name]) => name === 'showOverall')

  async function openOverall() {
    await load('a.xml', WITH_OVERALL)
    fake.handlers!.onSelectEvent(0)
    fake.calls.length = 0
    overallLink().click()
  }

  it('is not in the list, and opens from the record that names it as cause', async () => {
    await load('a.xml', WITH_OVERALL)
    expect(recordsSummary()).toMatch(/^1 of 1 records/)
    fake.handlers!.onSelectEvent(0)
    expect(text('inspector')).toContain('(overall record)')
    expect(text('inspector')).toContain('the selected record names it as its cause')
  })

  it('is highlighted on the map and shown in the inspector while it is open, with the list selection cleared', async () => {
    await openOverall()
    expect(overallCalls().at(-1)).toEqual(['showOverall', 'overall', true]) // after clearing the one before
    expect(lastSelect()).toEqual(['select', null, false])
    expect(text('inspector')).toContain('overall record')
    expect(text('inspector')).toContain('It is highlighted on the map.')
    expect(text('inspector')).toContain('G-1-gesamt')
  })

  it('has no QA, lanes or match tab', async () => {
    await openOverall()
    tab('QA').click()
    expect(text('inspector')).toContain('Not available for the overall record')
  })

  it('stops being highlighted when a record is selected, on Esc, and when another file opens', async () => {
    await openOverall()
    fake.calls.length = 0
    fake.handlers!.onSelectEvent(0)
    expect(overallCalls().at(-1)).toEqual(['showOverall', null, false])
    expect(text('inspector')).not.toContain('It is highlighted on the map.')

    overallLink().click()
    fake.calls.length = 0
    escape()
    expect(overallCalls().at(-1)).toEqual(['showOverall', null, false])
    expect(text('inspector')).toContain('Select a record in the list or on the map.')

    fake.handlers!.onSelectEvent(0)
    overallLink().click()
    fake.calls.length = 0
    openFile('b.xml', V2_NO_CONFLICT)
    expect(overallCalls().at(-1)).toEqual(['showOverall', null, false])
    expect(text('inspector')).toContain('Load a DATEX II file')
  })
})
