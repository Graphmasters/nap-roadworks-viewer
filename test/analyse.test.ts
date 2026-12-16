/// <reference types="node" />
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { analyseDatex, extractText, isGzip, oneSideFullyClosed, runChecks, sourceFromBytes, summariseLaneCode } from '../src/index'
import {
  CARRIAGEWAY_WEIGHT_IMPACT,
  BROKEN,
  gml,
  LINE_C,
  LINE_E,
  NOT_DATEX,
  V2_MDM,
  V2_NO_CONFLICT,
  V2_LORRY_OVER_12,
  V2_REFS,
  V2_WEIGHT_CLOSURE,
  V3_NDW,
  V3_RICH,
  V3_SWAPPED,
  v2ClosureRec,
  v2Doc,
  v2Hours,
  v2Impact,
  v2LaneRestriction,
  v2Period,
  v2Rec,
  v2RoadworksLayout,
  v2Situation,
  v3Doc,
  v3Record,
  v3Situation,
} from './fixtures'

const run = (xml: string | Uint8Array, opts = {}) => analyseDatex(sourceFromBytes(xml), opts)
const rules = (r: Awaited<ReturnType<typeof run>>) => new Set(r.findings.map((f) => f.ruleId))
const dq002 = (r: Awaited<ReturnType<typeof run>>) => r.passability.filter((f) => f.ruleId === 'DQ-RW-002')
/** The reason for a closure whose cause lane status lies outside the closure's time. */
const NOT_OVERLAPPING = 'Linked lane status does not overlap in time with the closure.'
/** A window that never overlaps the June 2026 windows of the closure tests. */
const JANUARY = { from: '2026-01-01T00:00:00+01:00', to: '2026-01-31T00:00:00+01:00' }

describe('ingest', () => {
  it('detects gzip by magic bytes and decompresses', async () => {
    const gz = new Uint8Array(gzipSync(Buffer.from(V2_MDM)))
    expect(isGzip(gz)).toBe(true)
    const r = await run(gz)
    expect(r.meta.compressed).toBe(true)
    expect(r.events).toHaveLength(5)
  })

  it('extracts the original XML of a record by character offsets', async () => {
    const src = sourceFromBytes(V2_MDM)
    const r = await analyseDatex(src)
    const ev = r.events.find((e) => e.id === 'S-2-C')!
    const xml = await extractText(src, ev.span.start, ev.span.end)
    expect(xml.startsWith('<situationRecord id="S-2-C"')).toBe(true)
    expect(xml.endsWith('</situationRecord>')).toBe(true)
    expect(V2_MDM.slice(ev.span.start, ev.span.end)).toBe(xml)
  })

  it('extracts from gzip input too', async () => {
    const src = sourceFromBytes(new Uint8Array(gzipSync(Buffer.from(V3_NDW))))
    const r = await analyseDatex(src)
    const sit = r.situations[0]!
    const xml = await extractText(src, sit.span.start, sit.span.end)
    expect(xml.startsWith('<sit:situation id="SIT-1">')).toBe(true)
    expect(xml.endsWith('</sit:situation>')).toBe(true)
  })
})

describe('well-formedness and detection', () => {
  it('reports line and column of a broken document', async () => {
    const r = await run(BROKEN)
    expect(r.wellFormed.ok).toBe(false)
    expect(r.wellFormed.error!.line).toBe(4)
    expect(r.wellFormed.error!.message).toMatch(/close tag/)
    expect(rules(r).has('XML-001')).toBe(true)
  })

  it('flags documents without DATEX II namespace', async () => {
    const r = await run(NOT_DATEX)
    expect(r.wellFormed.ok).toBe(true)
    expect(r.meta.datexVersion).toBe('unknown')
    expect(rules(r).has('DTX-001')).toBe(true)
  })

  it('detects v2 metadata and the MDM profile', async () => {
    const r = await run(V2_MDM)
    expect(r.meta.datexVersion).toBe('2')
    expect(r.meta.publicationType).toBe('SituationPublication')
    expect(r.meta.nationalIdentifier).toBe('DE-MDM-Example Authority')
    expect(r.meta.publicationTime).toBe('2026-06-01T10:00:00+02:00')
    expect(r.profileId).toBe('de-mdm-roadworks-04-00-00')
    expect(r.meta.extensions.find((e) => e.container === 'impactExtension')?.mechanism).toBe('v2-extension')
  })

  it('detects v3 metadata, extensions and the NDW profile', async () => {
    const r = await run(V3_NDW)
    expect(r.meta.datexVersion).toBe('3')
    expect(r.meta.modelBaseVersion).toBe('3')
    expect(r.meta.publicationType).toBe('SituationPublication')
    expect(r.meta.nationalIdentifier).toBe('NDWNL')
    expect(r.profileId).toBe('nl-ndw-v3')
    const nlxe = r.meta.namespaces.find((n) => n.uri.endsWith('nlxExtensions'))
    expect(nlxe?.classification).toBe('datex2-other')
    expect(r.meta.extensions.some((e) => e.mechanism === 'v3-extension' && e.contents['extra'] === 1)).toBe(true)
  })
})

describe('records and locations', () => {
  it('normalises v3 records', async () => {
    const r = await run(V3_NDW)
    const e = r.events[0]!
    expect(e.id).toBe('REC-1')
    expect(e.type).toBe('partialClosure')
    expect(e.geometry).toEqual({ type: 'LineString', coordinates: [[5.1, 52.1], [5.102, 52.101]] })
    expect(e.geometryConfidence).toBe('direct')
    expect(e.locationMethods).toContain('alertC (linear)')
    expect(e.laneImpact.originalNumberOfLanes).toBe(3)
    expect(e.carriageway).toBe('mainCarriageway')
    expect(r.situations[0]!.relatedSituationIds).toEqual(['SIT-0'])
  })

  it('reads posList as lat lon by default (v2)', async () => {
    const r = await run(V2_MDM)
    const g = r.events[0]!.geometry
    expect(g?.type).toBe('LineString')
    expect((g as { coordinates: number[][] }).coordinates[0]).toEqual([10, 53.5])
    expect(r.meta.axisOrder.order).toBe('latlon')
    expect(r.events[0]!.roadNumber).toBe('L 99')
  })

  it('detects lon lat posList order from explicit point coordinates', async () => {
    const r = await run(V3_SWAPPED)
    expect(r.meta.axisOrder.order).toBe('lonlat')
    expect((r.events[0]!.geometry as { coordinates: number[][] }).coordinates[0]).toEqual([4.4, 51.2])
    expect(rules(r).has('LOC-004')).toBe(true)
    const forced = await run(V3_SWAPPED, { axisOrder: 'latlon' })
    expect(forced.meta.axisOrder.basis).toBe('override')
  })

  it('reports unsupported locations as a viewer limitation, plus semantic errors', async () => {
    const r = await run(V2_REFS)
    const loc = r.findings.find((f) => f.ruleId === 'LOC-001')!
    expect(loc.severity).toBe('info')
    expect(loc.explanation).toMatch(/alertC/)
    expect(rules(r).has('SEM-002')).toBe(true)
    expect(rules(r).has('REF-001')).toBe(true)
  })

  it('decodes lane codes into lane states', async () => {
    const r = await run(V2_MDM)
    const e = r.events.find((x) => x.id === 'S-3-W')!
    const ext = e.laneStates.filter((s) => s.field === 'extendedLaneStatusCoded')
    expect(ext.map((s) => s.normalizedStatus)).toEqual(['noStopping', 'open', 'open', 'noStopping'])
    expect(ext.map((s) => s.direction)).toEqual(['oncoming', 'oncoming', 'direction', 'direction'])
    expect(rules(r).has('LANE-002')).toBe(true)
  })

  it('reads the RSA plan of the works as written, and leaves it out when missing or empty', async () => {
    const layouts = ['B I/5', 'D III / 1r', 'in Anlehnung an C I / 5', '']
    const r = await run(v2Doc(v2Situation('P-1', ...layouts.map((l, i) => v2Rec(`P-1-${i}`, LINE_C, { after: v2RoadworksLayout(l) })), v2Rec('P-1-none', LINE_C))))
    expect(r.events.map((e) => e.roadworksLayout)).toEqual(['B I/5', 'D III / 1r', 'in Anlehnung an C I / 5', undefined, undefined])
  })
})

describe('passability', () => {
  it('raises DQ-RW-001 for a closure caused by a stopping/parking prohibition', async () => {
    const r = await run(V2_MDM)
    const dq = r.passability.filter((p) => p.ruleId === 'DQ-RW-001')
    expect(dq).toHaveLength(1)
    expect(dq[0]!.situationId).toBe('S-2')
    expect(dq[0]!.recordIds).toEqual(['S-2-C', 'S-2-W'])
    expect(dq[0]!.routingAction).toBe('manual_review')
    expect(dq[0]!.evidence[1]!.rawValue).toBe('H2H')
    expect(r.recordPassability['S-2-C']!.classification).toBe('conflicting')
    // The stopping/parking record itself is not a closure.
    expect(r.recordPassability['S-2-W']!.classification).toBe('passable')
  })

  it('classifies a corroborated closure as closed and blocks it', async () => {
    const r = await run(V2_MDM)
    expect(r.recordPassability['S-1-C']).toMatchObject({ classification: 'closed', routingAction: 'block', laneEvidence: 'closure' })
    expect(r.recordPassability['S-3-W']!.classification).toBe('restricted')
  })

  it('does not raise DQ-RW-001 when lanes are closed or periods do not overlap', async () => {
    const r = await run(V2_NO_CONFLICT)
    expect(r.passability.filter((p) => p.ruleId === 'DQ-RW-001')).toHaveLength(0)
    expect(r.recordPassability['S-4-C']!.classification).toBe('closed')
  })

  it('re-runs checks with another profile', async () => {
    const r = await run(V2_MDM)
    runChecks(r, 'datex2-v2')
    expect(r.profileId).toBe('datex2-v2')
    expect([...rules(r)].some((id) => id.startsWith('MDM-'))).toBe(false)
  })
})

describe('lane comparison and matching', async () => {
  const { compareLanes, osmLaneAttributes, matchEvent } = await import('../src/index')
  it('compares DATEX II lanes with OSM lane counts', async () => {
    const r = await run(V2_MDM)
    const e = r.events.find((x) => x.id === 'S-1-W')!
    const same = compareLanes(e, osmLaneAttributes('way', '1', { highway: 'secondary', lanes: '2' }))
    expect(same.assessment).toMatch(/^Lane count consistent/)
    expect(same.indicators.some((i) => i.id === 'temporary-closure')).toBe(true)
    const differs = compareLanes(e, osmLaneAttributes('way', '1', { highway: 'secondary', lanes: '4' }))
    expect(differs.indicators.some((i) => i.id === 'count-differs')).toBe(true)
    const none = compareLanes(e, osmLaneAttributes('way', '1', { highway: 'secondary' }))
    expect(none.assessment).toBe('OSM has no lane count to compare with')
    const tags = { highway: 'primary', lanes: '3', 'lanes:forward': '2', 'lanes:backward': '1' }
    const reversed = osmLaneAttributes('way', '1', tags, { reverse: true })
    expect([reversed.lanesForward, reversed.lanesBackward, reversed.interpretedForward, reversed.interpretedBackward]).toEqual([1, 2, 1, 2])
    expect(osmLaneAttributes('way', '1', { highway: 'primary', oneway: 'yes', lanes: '2' }, { reverse: true }).oneWay).toBe(true)
  })

  it('matches a line to the closest parallel road and flags ambiguity', () => {
    const line: Array<[number, number]> = [[10, 53.5], [10.01, 53.5]]
    const off = (dy: number): Array<[number, number]> => [[9.999, 53.5 + dy], [10.011, 53.5 + dy]]
    const clear = matchEvent([line], [
      { key: 'way/1', osmWayId: '1', lines: [off(0.00005)] },
      { key: 'way/2', osmWayId: '2', lines: [off(0.002)] },
    ])
    expect(clear.status).toBe('matched')
    expect(clear.sequence.map((s) => s.candidate.key)).toEqual(['way/1'])
    const twin = matchEvent([line], [
      { key: 'way/1', osmWayId: '1', lines: [off(0.00005)] },
      { key: 'way/3', osmWayId: '3', lines: [off(-0.00005)] },
    ])
    expect(twin.status).toBe('ambiguous')
    const reverse = matchEvent([line], [{ key: 'way/4', osmWayId: '4', oneway: 1, lines: [[...off(0.00005)].reverse()] }])
    expect(reverse.status).toBe('none')
    expect(matchEvent([line], []).status).toBe('none')
  })

  it('tells whether a record runs with or against a way', async () => {
    const { recordWayOrientation } = await import('../src/index')
    const line: Array<[number, number]> = [[10, 53.5], [10.01, 53.5]]
    const way: Array<[number, number]> = [[9.999, 53.50005], [10.005, 53.50005], [10.011, 53.50005]]
    expect(recordWayOrientation([line], way)).toBe(1)
    expect(recordWayOrientation([line], [...way].reverse())).toBe(-1)
    // only the part near the way counts
    expect(recordWayOrientation([[[10.02, 53.5], [10.01, 53.5], [10.005, 53.5]]], way)).toBe(-1)
    expect(recordWayOrientation([line], [[10.005, 53.499], [10.005, 53.501]])).toBe(0)
    expect(recordWayOrientation([line], [[9.999, 53.51], [10.011, 53.51]])).toBe(0)
    expect(recordWayOrientation([line], [[10, 53.5]])).toBe(0)
  })

  it('splits a merged top candidate into OSM ways of its road class', async () => {
    const { matchEventRefined, highwayValuesFor } = await import('../src/index')
    expect(highwayValuesFor('motorway')).toEqual(['motorway'])
    expect(highwayValuesFor('primary_link')).toEqual(['primary_link'])
    expect(highwayValuesFor('minor')).toContain('residential')
    expect(highwayValuesFor('trunk_construction')).toEqual(['construction'])
    expect(highwayValuesFor('path')).toBeUndefined()

    const line: Array<[number, number]> = [[10, 53.5], [10.01, 53.5]]
    const off = (dy: number, x0 = 9.999, x1 = 10.011): Array<[number, number]> => [[x0, 53.5 + dy], [x1, 53.5 + dy]]
    // A dual carriageway merged into one tile feature (its id names only the first way), far beyond the record.
    const merged = { key: 'merged/7/motorway', merged: true, roadClass: 'motorway', oneway: 0, lines: [off(0.00005, 9.9, 10.1), off(-0.00005, 9.9, 10.1)] }
    const calls: Array<{ bbox: number[]; highways: string[] }> = []
    const r = await matchEventRefined([line], [merged], async (bbox, highways) => {
      calls.push({ bbox, highways })
      return [
        { id: '7', tags: { highway: 'motorway', ref: 'A 1' }, geometry: [...off(-0.00005)].reverse(), source: 'OSM API' }, // opposite carriageway
        { id: '8', tags: { highway: 'motorway', ref: 'A 1' }, geometry: off(0.00005), source: 'OSM API' },
      ]
    }, { roadNumber: 'A1' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.highways).toEqual(['motorway'])
    // Only the covered part of the record is queried, not the whole merged feature.
    expect(calls[0]!.bbox[0]).toBeGreaterThan(9.99)
    expect(calls[0]!.bbox[2]).toBeLessThan(10.02)
    expect(r.status).toBe('matched')
    expect(r.sequence.map((x) => x.candidate.key)).toEqual(['way/8'])
    expect(r.refinements).toEqual([expect.objectContaining({ key: 'merged/7/motorway', ways: 2 })])
    expect(r.reasons[0]).toMatch(/replaced by 2 OSM way.* from OSM API/)
    expect(r.refinements[0]!.source).toBe('OSM API')

    // Ways already known as single-way candidates get the full geometry; the merged feature still goes.
    const partial = { key: 'way/8', osmWayId: '8', roadClass: 'motorway', oneway: 1, lines: [off(0.00005, 10.008, 10.011)] }
    const known = await matchEventRefined([line], [merged, partial], async () => [{ id: '8', tags: { highway: 'motorway' }, geometry: off(0.00005) }])
    expect(known.ranked.map((x) => x.candidate.key)).toEqual(['way/8'])
    expect(known.sequence[0]!.components.coverage).toBe(1)

    const failed = await matchEventRefined([line], [merged], async () => {
      throw new Error('Overpass answered 504')
    })
    expect(failed.sequence[0]!.candidate.key).toBe('merged/7/motorway')
    expect(failed.refinements[0]!.error).toMatch(/504/)
  })
})

describe('tile reading', async () => {
  const { lonLatToTile, tilesAlong } = await import('../app/tiles')
  it('finds the z14 tiles along a record', () => {
    expect(lonLatToTile(13.4, 52.52)).toEqual([8801, 5373]) // Berlin: (13.4 + 180) / 360 * 2^14 = 8801.8
    const one = tilesAlong([[[13.4005, 52.5205], [13.401, 52.521]]])
    expect(one).toEqual([[8801, 5373]])
    // 10 km eastwards at 52.5° N crosses about 7 tiles (~1.49 km wide); the 60 m pad adds none here.
    const long = tilesAlong([[[13.4005, 52.5205], [13.548, 52.5205]]])
    expect(long.length).toBeGreaterThanOrEqual(7)
    expect(long.length).toBeLessThanOrEqual(9)
    expect(new Set(long.map(([, y]) => y))).toEqual(new Set([5373]))
    // Near a tile border the pad pulls in the neighbour.
    const [x0] = lonLatToTile(13.4, 52.52)
    const edgeLon = ((x0 + 1) / 2 ** 14) * 360 - 180 - 0.0003 // ~20 m west of the border
    expect(tilesAlong([[[edgeLon, 52.5205], [edgeLon, 52.5206]]]).map(([x]) => x).sort()).toEqual([x0, x0 + 1])
  })
})

describe('lane categories', async () => {
  const { laneCategoriesOf } = await import('../src/index')
  it('classifies special lane configurations from MDM codes', () => {
    expect(laneCategoriesOf(['w2x'])).toEqual(['reversible', 'closed'])
    // Hard shoulder: the space outside a marking (right of r, left of l).
    expect(laneCategoriesOf(['2xrx'])).toEqual(['hardShoulderClosed', 'closed'])
    expect(laneCategoriesOf(['xlx2x'])).toEqual(['hardShoulderClosed', 'closed'])
    expect(laneCategoriesOf(['2re'])).toEqual(['hardShoulderOpen', 'narrowed'])
    expect(laneCategoriesOf(['wlu2orx'])).toEqual(['reversible', 'hardShoulderClosed', 'hardShoulderOpen', 'closed'])
    // A plain hard shoulder (s) and lanes inside the markings are neither.
    expect(laneCategoriesOf(['slu2ors'])).toEqual([])
    expect(laneCategoriesOf(['p2P', 'H'])).toEqual(['parkingLane', 'parkingRestriction'])
    expect(laneCategoriesOf([{ value: 'GFLx2xRFG' }])).toEqual(['closed', 'cyclewayClosed', 'footpathClosed'])
    expect(laneCategoriesOf(['fgLx2x'])).toEqual(['closed', 'cyclewayOpen', 'footpathOpen'])
    expect(laneCategoriesOf(['o 2 u'])).toEqual([])
    expect(laneCategoriesOf([])).toEqual([])
  })
})

describe('matching preferences', async () => {
  const { matchEvent, matchEventRefined } = await import('../src/index')
  const line: Array<[number, number]> = [[10, 53.5], [10.01, 53.5]] // ~660 m eastwards
  const dyM = (m: number) => m / 110_540
  const seg = (x0: number, x1: number, dy: number): Array<[number, number]> => [[x0, 53.5 + dy], [x1, 53.5 + dy]]

  it('prefers a candidate that covers more of the record over a short exact fragment', () => {
    const full = { key: 'way/1', osmWayId: '1', lines: [seg(9.999, 10.011, dyM(18))] } // all of it, 18 m off
    const part = { key: 'way/2', osmWayId: '2', lines: [seg(9.999, 10.007, 0)] } // 70 %, exactly on it
    const m = matchEvent([line], [part, full])
    expect(m.ranked[0]!.candidate.key).toBe('way/1')
    expect(m.ranked[0]!.components.coverage).toBe(1)
    expect(m.ranked[1]!.quality).toBeGreaterThan(m.ranked[0]!.quality) // the fragment fits better where it is
    expect(m.ranked[0]!.score).toBeCloseTo(m.ranked[0]!.quality, 5) // score = coverage × quality
  })

  it('still chains several ways that each cover part of the record', () => {
    const a = { key: 'way/3', osmWayId: '3', lines: [seg(9.999, 10.005, dyM(2))] }
    const b = { key: 'way/4', osmWayId: '4', lines: [seg(10.005, 10.011, dyM(2))] }
    const m = matchEvent([line], [a, b])
    expect(m.status).toBe('matched')
    expect(m.sequence.map((x) => x.candidate.key)).toEqual(['way/3', 'way/4'])
    expect(m.coverage).toBe(1)
  })

  it('matches a record shorter than one sampling step', () => {
    const short: Array<[number, number]> = [[10, 53.5], [10.00012, 53.5]] // ~8 m
    const way = { key: 'way/12', osmWayId: '12', lines: [seg(9.999, 10.001, dyM(2))] }
    const m = matchEvent([short], [way])
    expect(m.samples).toBe(2)
    expect(m.status).toBe('matched')
    expect(m.sequence.map((x) => x.candidate.key)).toEqual(['way/12'])
  })

  it('prefers a good single way over a slightly better merged feature, without a lookup', async () => {
    const merged = { key: 'merged/9/primary', merged: true, roadClass: 'primary', lines: [seg(9.999, 10.011, dyM(3))] }
    // The same road as a single way in another tile: identical geometry, covering 95 % of the record.
    const single = { key: 'way/10', osmWayId: '10', roadClass: 'primary', lines: [seg(9.999, 10.0095, dyM(3))] }
    let fetched = 0
    const m = await matchEventRefined([line], [merged, single], async () => {
      fetched++
      return []
    })
    expect(m.ranked.map((x) => x.candidate.key)).toEqual(['way/10', 'merged/9/primary'])
    expect(m.ranked[1]!.score).toBeGreaterThan(m.ranked[0]!.score)
    expect(m.ranked[1]!.reasons.join(' ')).toMatch(/single OSM ways are preferred/)
    expect(fetched).toBe(0)
    // The merged feature lies on the same road, so the match is not ambiguous.
    expect(m.status).toBe('matched')

    // A clearly better merged feature still wins and is split into its ways.
    const far = { key: 'way/11', osmWayId: '11', roadClass: 'primary', lines: [seg(9.999, 10.004, dyM(20))] }
    const m2 = await matchEventRefined([line], [merged, far], async () => {
      fetched++
      return [{ id: '9', tags: { highway: 'primary', lanes: '2' }, geometry: seg(9.999, 10.011, dyM(3)) }]
    })
    expect(fetched).toBe(1)
    expect(m2.ranked[0]!.candidate.key).toBe('way/9')
    expect(m2.ranked[0]!.candidate.tags).toEqual({ highway: 'primary', lanes: '2' })
  })
})

describe('LinearElementByPoints and OpenLR geometry', async () => {
  const { V2_BYPOINTS } = await import('./fixtures')
  const r = await run(V2_BYPOINTS)
  const ev = (id: string) => r.events.find((e) => e.id === id)!
  const coords = (id: string) => (ev(id).geometry as { coordinates: number[][] }).coordinates

  it('draws the points of a LinearElementByPoints as a line cut to fromPoint/toPoint, before OpenLR', () => {
    const e = ev('BP-1-R')
    expect(e.geometry?.type).toBe('LineString')
    expect(e.geometrySource).toBe('linearElementByPoints')
    expect(e.geometryConfidence).toBe('direct')
    const c = coords('BP-1-R')
    // Intermediate points sorted by index despite document order; cut 150 m from the start.
    expect(c.slice(0, 2)).toEqual([[9.5, 52.01], [9.5, 52.0091]])
    expect(c).toHaveLength(3)
    expect(c[2]![1]).toBeCloseTo(52.01 - 0.0009 * 1.5, 5)
    expect(e.geometryNote).toMatch(/Cut to 0 m–150 m of 400 m/)
  })

  it('draws the whole element without fromPoint/toPoint', () => {
    expect(coords('BP-2-R')).toHaveLength(5)
    expect(ev('BP-2-R').warnings).toEqual([])
  })

  it('reads percentage and referent distances and reverses when toPoint precedes fromPoint', () => {
    // fromPoint 50 % = 200 m; toPoint 50 m from M1 (100 m) towards S = 50 m.
    const c = coords('BP-3-R')
    expect(ev('BP-3-R').geometryNote).toMatch(/reversed/)
    expect(c[0]![1]).toBeCloseTo(52.0082, 5)
    expect(c[c.length - 1]![1]).toBeCloseTo(52.01 - 0.00045, 5)
  })

  it('falls back to a straight OpenLR line trimmed in proportion to its offsets', () => {
    const e = ev('BP-4-R')
    expect(e.geometrySource).toBe('openlr')
    expect(e.geometryConfidence).toBe('approximate')
    // Path 800 m, chord ~400 m: 200 m offsets trim a quarter of the chord at each end.
    const c = coords('BP-4-R')
    expect(c[0]![1]).toBeCloseTo(52.01 - 0.0009, 5)
    expect(c[1]![1]).toBeCloseTo(52.0064 + 0.0009, 5)
  })
})

describe('location findings after the OpenLR and LinearElementByPoints geometry', async () => {
  const { V2_BYPOINTS, V2_LOCATION_KINDS, V2_OPENLR_POINTS } = await import('./fixtures')
  const kinds = await run(V2_LOCATION_KINDS)
  const finding = (r: Awaited<ReturnType<typeof run>>, rule: string, id: string) => r.findings.find((f) => f.ruleId === rule && f.recordIds?.[0] === id)
  const recordsWith = (r: Awaited<ReturnType<typeof run>>, rule: string) => r.findings.filter((f) => f.ruleId === rule).map((f) => f.recordIds?.[0])

  it('checks OpenLR against the point coordinates, not against the line drawn from the OpenLR (OLR-003/004)', async () => {
    const r = await run(V2_OPENLR_POINTS)
    expect(r.events.every((e) => e.geometrySource === 'openlr')).toBe(true)
    expect(recordsWith(r, 'OLR-003')).toEqual(['OP-SWAP-R'])
    expect(recordsWith(r, 'OLR-004')).toEqual(['OP-FAR-R'])
    // Swapped OpenLR does not count as the RTTI polyline.
    expect(finding(r, 'RTTI-LIN-01', 'OP-SWAP-R')?.explanation).toContain('invalid or swapped')
    expect(finding(r, 'RTTI-LIN-01', 'OP-OK-R')).toBeUndefined()
  })

  it('names what an approximate location is drawn from (LOC-002)', async () => {
    expect(finding(kinds, 'LOC-002', 'K-PT-R')?.message).toBe('Approximate location: point coordinates only.')
    expect(finding(kinds, 'LOC-002', 'K-ZERO-R')?.message).toBe('Approximate location: zero-length gmlLineString drawn as a point.')
    const r = await run(V2_BYPOINTS)
    expect(finding(r, 'LOC-002', 'BP-4-R')?.message).toBe('Approximate location: straight line through OpenLR points.')
    expect(finding(r, 'LOC-002', 'BP-1-R')).toBeUndefined()
  })

  it('gives the real reason a decoded location is not drawn (LOC-001)', () => {
    const why = (id: string) => finding(kinds, 'LOC-001', id)?.explanation ?? ''
    expect(why('K-OLRPT-R')).toMatch(/OpenLR point location/)
    expect(why('K-AREA-R')).toMatch(/OpenLR area location/)
    expect(why('K-PROJ-R')).toMatch(/not valid WGS 84 positions/)
    expect(why('K-BPPROJ-R')).toMatch(/LinearElementByPoints is decoded but has no start and end point with valid WGS 84 coordinates/)
    for (const id of ['K-OLRPT-R', 'K-AREA-R', 'K-PROJ-R', 'K-BPPROJ-R']) expect(why(id)).not.toMatch(/does not decode/)
    // Invalid coordinates are an error in the feed, not a limitation of the viewer.
    expect(why('K-PROJ-R')).not.toMatch(/limitation of the viewer/)
    expect(why('K-BPPROJ-R')).not.toMatch(/limitation of the viewer/)
    expect(why('K-AREA-R')).toMatch(/limitation of the viewer/)
  })

  it('does not draw a point along a LinearElementByPoints as the whole element', () => {
    const e = kinds.events.find((x) => x.id === 'K-PAL-R')!
    expect(e.geometrySource).toBe('points')
    expect(e.geometry?.type).toBe('MultiPoint')
    expect(e.geometryConfidence).toBe('approximate')
  })

  it('says that a line drawn from a LinearElementByPoints does not count for RTTI (RTTI-LIN-01)', async () => {
    const r = await run(V2_BYPOINTS)
    expect(finding(r, 'RTTI-LIN-01', 'BP-2-R')?.explanation).toMatch(/line the map draws from the LinearElementByPoints does not count/)
    expect(finding(r, 'RTTI-LIN-01', 'BP-4-R')).toBeUndefined()
  })
})

describe('bare coordinate list in a linearExtension', async () => {
  const { v2Doc, v2Situation, v2Record, LINE_A } = await import('./fixtures')
  // The Hamburg publication (Mobilithek) writes the line as "lat lon" text in an xs:any, not as a posList.
  const bare = (text: string) => `<linearExtension><xs:any xmlns:xs="http://www.w3.org/2001/XMLSchema">${text}</xs:any></linearExtension>`
  const r = await run(
    v2Doc(
      v2Situation('BARE-1', v2Record('BARE-1-R', bare(LINE_A))),
      v2Situation('BARE-TEXT', v2Record('BARE-TEXT-R', bare('see the map'))),
      v2Situation('BARE-PROJ', v2Record('BARE-PROJ-R', bare('5432100 612345 5432200 612345'))),
      v2Situation('BARE-ODD', v2Record('BARE-ODD-R', bare('53.5 10.0 53.6'))),
    ),
  )
  const ev = (id: string) => r.events.find((e) => e.id === id)!

  it('draws the coordinates as a line, read as lat lon, like a posList', () => {
    const e = ev('BARE-1-R')
    expect(e.geometry).toEqual({ type: 'LineString', coordinates: [[10, 53.5], [10.002, 53.501], [10.004, 53.502]] })
    expect(e.geometrySource).toBe('gmlLineString')
    expect(e.geometryConfidence).toBe('direct')
    expect(e.geometryNote).toMatch(/not a posList/)
    expect(e.locationMethods).toContain('gmlLineString')
    expect(r.findings.some((f) => f.ruleId === 'LOC-001' && f.recordIds?.[0] === 'BARE-1-R')).toBe(false)
  })

  it('reads nothing else as coordinates', () => {
    for (const id of ['BARE-TEXT-R', 'BARE-PROJ-R', 'BARE-ODD-R']) {
      expect(ev(id).geometry).toBeUndefined()
      expect(ev(id).geometryConfidence).toBe('none')
    }
  })
})

describe('Verkehrsmeldungen profile (MDM 01-00-00)', async () => {
  const { v2Doc, v2Situation, v2Record, LINE_A } = await import('./fixtures')
  const VM = 'de-mdm-traffic-messages-01-00-00'
  const text = `<linearExtension><xs:any xmlns:xs="http://www.w3.org/2001/XMLSchema">${LINE_A}</xs:any></linearExtension>`
  const posList = `<linearExtension><linearExtended><gmlLineString><posList>${LINE_A}</posList></gmlLineString></linearExtended></linearExtension>`
  const doc = v2Doc(v2Situation('VM-1', v2Record('VM-1-R', text)), v2Situation('VM-2', v2Record('VM-2-R', posList)))

  it('is never detected automatically', async () => {
    expect((await analyseDatex(sourceFromBytes(doc))).profileId).not.toBe(VM)
  })

  it('flags coordinate text in a linearExtension when selected (VM-H01), and only that', async () => {
    const r = await analyseDatex(sourceFromBytes(doc), { profileId: VM })
    expect(r.profileId).toBe(VM)
    const hits = r.findings.filter((f) => f.ruleId === 'VM-H01')
    expect(hits.map((f) => f.recordIds?.[0])).toEqual(['VM-1-R'])
    expect(hits[0]).toMatchObject({ severity: 'warning', layer: 'profile' })
    expect(hits[0]!.explanation).toMatch(/Heuristic: the georeferencing table of this profile/)
  })
})

describe('restrictions', () => {
  // Overall window 23:00–02:00 (+02:00), as German roadworks feeds publish night closures.
  const NIGHT = { from: '2026-06-10T23:00:00+02:00', to: '2026-06-11T02:00:00+02:00' }
  /** A closure with a whole-carriageway weight and open lanes (uu2oo), with or without a vehicle selector. */
  const weightClosure = (periods: string, vehicles = '') => v2Doc(v2Situation('W-1', v2ClosureRec('W-1-C', LINE_C, { ...NIGHT, impact: CARRIAGEWAY_WEIGHT_IMPACT, periods, vehicles })))
  /** A whole-carriageway weight limit without lane status. */
  const WEIGHT_ONLY = v2Impact(undefined, v2LaneRestriction('allLanesCompleteCarriageway', '12000.0'))
  const RECURRING = v2Period(undefined, undefined, v2Hours('22:00:00', '06:00:00'))
  const NO_SELECTOR = 'forVehiclesWithCharacteristicsOf names no vehicles: the weight limit alone does not say which vehicles the closure applies to.'
  const MISSING_SELECTOR = 'forVehiclesWithCharacteristicsOf names no vehicles: the weight limit alone does not say which vehicles the closure applies to.'
  const WEIGHT_ASSUMPTION = 'The weight limit is read as the vehicles the closure applies to; it does not replace forVehiclesWithCharacteristicsOf.'

  it('does not compare open lanes with a restriction that names the vehicles', async () => {
    const r = await run(v2Doc(v2Situation('W-1', v2ClosureRec('W-1-C', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT, vehicles: V2_LORRY_OVER_12 }))))
    expect(r.events.find((x) => x.id === 'W-1-C')).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
    const p = r.recordPassability['W-1-C']!
    expect(p).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', laneEvidence: 'open', reportedClosure: true })
    expect(p.reasons).toEqual([
      'Reports roadClosed.',
      'Restricted for vehicles with characteristics of lorry; grossVehicleWeight > 12; whole carriageway: max weight 12000.',
      'Lane status is not compared with the restriction: lanes can stay open for other vehicles.',
    ])
    // Open lanes do not contradict a restriction: they stay open for the other vehicles.
    expect(dq002(r)).toEqual([])
    expect(r.passability).toEqual([])
  })

  it('raises DQ-RW-002 for a closure with a weight limit, open lanes and no vehicle selector', async () => {
    const r = await run(V2_WEIGHT_CLOSURE)
    const e = r.events.find((x) => x.id === 'W-1-C')!
    expect(e).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
    const p = r.recordPassability['W-1-C']!
    expect(p).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'open', reportedClosure: true })
    expect(p.vehicleScope).toMatchObject({ limited: true, carriagewayMaxWeight: 12000 })
    expect(p.reasons).toContain('Restricted for vehicles with characteristics of whole carriageway: max weight 12000.')
    expect(p.reasons).toContain(MISSING_SELECTOR)
    const f = dq002(r)
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({
      recordIds: ['W-1-C'],
      classification: 'conflicting',
      routingAction: 'manual_review',
      laneEvidence: 'open',
      message: 'Closure with a weight limit reported, but the linked lane status keeps all lanes open and forVehiclesWithCharacteristicsOf does not name the vehicles.',
    })
    expect(f[0]!.evidence.map((x) => x.interpretation)).toContain(NO_SELECTOR)
    expect(f[0]!.evidence.find((x) => x.interpretation === NO_SELECTOR)).toMatchObject({ recordId: 'W-1-C', rawValue: 'roadClosed' })
    expect(f[0]!.assumptions).toContain(WEIGHT_ASSUMPTION)
  })

  it('raises DQ-RW-002 for a weight-only closure whose lane status leaves lanes in both directions open', async () => {
    const r = await run(v2Doc(v2Situation('W-4', v2ClosureRec('W-4-C', LINE_C, { impact: v2Impact('xu2xo', v2LaneRestriction('allLanesCompleteCarriageway', '7.5')) }))))
    expect(dq002(r).map((f) => [f.laneEvidence, f.message])).toEqual([
      ['partial', 'Closure with a weight limit reported, but the linked lane status keeps lanes in both directions open and forVehiclesWithCharacteristicsOf does not name the vehicles.'],
    ])
    expect(r.recordPassability['W-4-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'partial' })

    // With a vehicle selector the same lanes are not compared.
    const named = await run(v2Doc(v2Situation('W-4', v2ClosureRec('W-4-C', LINE_C, { vehicles: V2_LORRY_OVER_12, impact: v2Impact('xu2xo', v2LaneRestriction('allLanesCompleteCarriageway', '7.5')) }))))
    expect(named.passability).toEqual([])
    expect(named.recordPassability['W-4-C']).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', laneEvidence: 'partial' })
  })

  it('restricts a weight-only closure that nothing contradicts, and says the selector names no vehicles', async () => {
    const r = await run(v2Doc(v2Situation('W-5', v2ClosureRec('W-5-C', LINE_C, { impact: WEIGHT_ONLY }))))
    expect(r.passability).toEqual([])
    const p = r.recordPassability['W-5-C']!
    expect(p).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', laneEvidence: 'absent', reportedClosure: true })
    expect(p.reasons).toContain(MISSING_SELECTOR)
    expect(p.reasons).toContain('No lane status available to corroborate the closure claim.')

    // Closed lanes next to the weight say two things at once: nobody passes, and vehicles up to the weight
    // do. That is DQ-RW-003, not a corroboration.
    const closed = await run(v2Doc(v2Situation('W-6', v2ClosureRec('W-6-C', LINE_C, { impact: v2Impact('x2x', v2LaneRestriction('allLanesCompleteCarriageway', '12000.0')) }))))
    expect(closed.passability.map((f) => [f.ruleId, f.recordIds])).toEqual([['DQ-RW-003', ['W-6-C']]])
    expect(closed.recordPassability['W-6-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'closure' })

    // Unreadable lane codes do not contradict it either.
    const unreadable = await run(v2Doc(v2Situation('W-7', v2ClosureRec('W-7-C', LINE_C, { impact: v2Impact('Z', v2LaneRestriction('allLanesCompleteCarriageway', '12000.0')) }))))
    expect(unreadable.passability).toEqual([])
    expect(unreadable.recordPassability['W-7-C']).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', laneEvidence: 'unknown' })
  })

  it('restricts a weight-only closure of one whole direction', async () => {
    const r = await run(v2Doc(v2Situation('W-8', v2ClosureRec('W-8-C', LINE_C, { impact: v2Impact('xx2oo', v2LaneRestriction('allLanesCompleteCarriageway', '12000.0')) }))))
    expect(r.passability).toEqual([])
    const p = r.recordPassability['W-8-C']!
    expect(p).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', laneEvidence: 'partial' })
    expect(p.reasons).toContain('Lane status closes every lane of one direction: read as a one-direction closure.')
  })

  it('restricts a weight-only closure whose open cause lanes lie outside its validity', async () => {
    const r = await run(
      v2Doc(v2Situation('W-9', v2Rec('W-9-W', LINE_C, { ...JANUARY, impact: v2Impact('oo2oo') }), v2ClosureRec('W-9-C', LINE_C, { cause: 'W-9-W', impact: WEIGHT_ONLY }))),
    )
    expect(r.passability).toEqual([])
    const p = r.recordPassability['W-9-C']!
    expect(p).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', laneEvidence: 'absent' })
    expect(p.reasons).toContain(NOT_OVERLAPPING)
  })

  it('stays restricted when the valid periods only repeat or split the overall window', async () => {
    const periods =
      v2Period('2026-06-10T23:00:00+02:00', '2026-06-11T00:00:00+02:00') +
      v2Period('2026-06-11T00:00:00+02:00', '2026-06-11T02:00:00+02:00', '<recurringDayWeekMonthPeriod/>') +
      v2Period(NIGHT.from, NIGHT.to)
    const r = await run(weightClosure(periods, V2_LORRY_OVER_12))
    const e = r.events.find((x) => x.id === 'W-1-C')!
    expect(e.validity).toMatchObject({ schedule: 'continuous', declaresPeriods: true })
    expect(e.validity.periods).toHaveLength(3)
    expect(r.recordPassability['W-1-C']).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles' })

    // Without the selector, the open lanes contradict the closure as at any other time.
    const weightOnly = await run(weightClosure(periods))
    expect(weightOnly.recordPassability['W-1-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
  })

  it('is conditional when it applies only at recurring times', async () => {
    const r = await run(v2Doc(v2Situation('W-1', v2ClosureRec('W-1-C', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT, vehicles: V2_LORRY_OVER_12, periods: RECURRING }))))
    expect(r.events[0]!.validity.schedule).toBe('scheduled')
    const p = r.recordPassability['W-1-C']!
    expect(p).toMatchObject({ classification: 'conditional', routingAction: 'manual_review' })
    expect(p.vehicleScope?.limited).toBe(true)
    expect(r.passability).toEqual([])

    // Weight only, nothing contradicts it: conditional too.
    const weightOnly = await run(v2Doc(v2Situation('W-1', v2ClosureRec('W-1-C', LINE_C, { impact: WEIGHT_ONLY, periods: RECURRING }))))
    expect(weightOnly.passability).toEqual([])
    expect(weightOnly.recordPassability['W-1-C']).toMatchObject({ classification: 'conditional', routingAction: 'manual_review', laneEvidence: 'absent' })
    expect(weightOnly.recordPassability['W-1-C']!.reasons).toContain(MISSING_SELECTOR)

    // Weight only with open lanes: DQ-RW-002, scheduled or not.
    const open = await run(v2Doc(v2Situation('W-1', v2ClosureRec('W-1-C', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT, periods: RECURRING }))))
    expect(dq002(open)).toHaveLength(1)
    expect(open.recordPassability['W-1-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
  })

  it('reads carriagewayClosures with a weight limit or a vehicle selector as a restriction too', async () => {
    const after = (vehicles = '') => `
        <complianceOption>mandatory</complianceOption>${vehicles}
        <roadOrCarriagewayOrLaneManagementType>carriagewayClosures</roadOrCarriagewayOrLaneManagementType>`
    const doc = (vehicles?: string) => v2Doc(v2Situation('W-3', v2Rec('W-3-C', LINE_C, { type: 'RoadOrCarriagewayOrLaneManagement', impact: CARRIAGEWAY_WEIGHT_IMPACT, after: after(vehicles) })))

    const named = await run(doc(V2_LORRY_OVER_12))
    const e = named.events.find((x) => x.id === 'W-3-C')!
    expect(e.managementTypes).toEqual(['carriagewayClosures'])
    expect(e).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
    expect(named.recordPassability['W-3-C']).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', reportedClosure: true })
    expect(named.passability).toEqual([])

    // Weight only, with open lanes (uu2oo): DQ-RW-002.
    const weightOnly = await run(doc())
    const w = weightOnly.events.find((x) => x.id === 'W-3-C')!
    expect(w.vehicleScope).toMatchObject({ limited: true, carriagewayMaxWeight: 12000 })
    expect(w).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
    expect(dq002(weightOnly).map((f) => f.evidence.at(-1)!.rawValue)).toEqual(['carriagewayClosures'])
    expect(weightOnly.recordPassability['W-3-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
  })

  it('does not raise DQ-RW-001 when a restriction that names the vehicles has a cause with only a stopping ban', async () => {
    const doc = (vehicles?: string) =>
      v2Doc(
        v2Situation(
          'W-2',
          v2Rec('W-2-W', LINE_C, { impact: v2Impact('H2H') }),
          v2ClosureRec('W-2-C', LINE_C, { cause: 'W-2-W', vehicles, impact: v2Impact(undefined, v2LaneRestriction('allLanesCompleteCarriageway', '7.5')) }),
        ),
      )
    const r = await run(doc(V2_LORRY_OVER_12))
    expect(r.passability.filter((f) => f.ruleId === 'DQ-RW-001')).toEqual([])
    expect(r.recordPassability['W-2-C']).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', laneEvidence: 'parking_stopping_only' })

    // Weight only: the stopping ban contradicts the closure (DQ-RW-001).
    const weightOnly = await run(doc())
    expect(weightOnly.passability.filter((f) => f.ruleId === 'DQ-RW-001').map((f) => f.recordIds)).toEqual([['W-2-C', 'W-2-W']])
    expect(weightOnly.recordPassability['W-2-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'parking_stopping_only' })
  })

  it('classifies a record with a single-lane weight or width as a lane restriction', async () => {
    const r = await run(
      v2Doc(
        v2Situation('LR-1', v2Rec('LR-1-W', LINE_C, { impact: v2Impact(undefined, v2LaneRestriction('lane1', '3.5') + v2LaneRestriction('lane2', undefined, '2.75')) })),
        v2Situation('LR-2', v2Rec('LR-2-W', LINE_C, { periods: RECURRING, impact: v2Impact(undefined, v2LaneRestriction('lane1', '7500.0', '3.0')) })),
      ),
    )
    expect(r.events.find((e) => e.id === 'LR-1-W')).toMatchObject({ type: 'laneRestriction', typeBasis: 'laneRestriction' })
    const p = r.recordPassability['LR-1-W']!
    expect(p).toMatchObject({ classification: 'restricted', routingAction: 'do_not_block', reportedClosure: false })
    expect(p.reasons).toContain('Lane restrictions: lane1 max weight 3.5; lane2 min width 2.75 m.')
    // Scheduled: conditional, still not blocked.
    const q = r.recordPassability['LR-2-W']!
    expect(q).toMatchObject({ classification: 'conditional', routingAction: 'do_not_block' })
    expect(q.reasons).toContain('Lane restrictions: lane1 max weight 7500 min width 3 m.')
    expect(r.passability).toEqual([])
  })
})

describe('closure and lane status (DQ-RW-002)', () => {
  it('flags a closure whose own lane status keeps all lanes open', async () => {
    const r = await run(v2Doc(v2Situation('O-1', v2ClosureRec('O-1-C', LINE_C, { impact: v2Impact('u1o') }))))
    const f = r.passability.filter((x) => x.ruleId === 'DQ-RW-002')
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({
      recordIds: ['O-1-C'],
      laneEvidence: 'open',
      classification: 'conflicting',
      routingAction: 'manual_review',
      message: 'Full closure reported, but the linked lane status keeps all lanes open.',
    })
    // Nothing limits the closure to some vehicles, so the open lanes contradict it.
    expect(f[0]!.evidence.at(-1)).toMatchObject({ recordId: 'O-1-C', rawValue: 'roadClosed', interpretation: 'forVehiclesWithCharacteristicsOf names no vehicles: nothing limits the closure to some vehicles.' })
    expect(f[0]!.assumptions).toEqual(['The closure and the lane status are assumed to describe the same section and time.'])
    expect(r.recordPassability['O-1-C']).toMatchObject({ classification: 'conflicting', laneEvidence: 'open', routingAction: 'manual_review' })
    expect(r.recordPassability['O-1-C']!.reasons.join(' ')).not.toContain('forVehiclesWithCharacteristicsOf names no vehicles')
  })

  it('flags a closure whose cause keeps all lanes open', async () => {
    const r = await run(v2Doc(v2Situation('O-2', v2Rec('O-2-W', LINE_C, { impact: v2Impact('oo2oo') }), v2ClosureRec('O-2-C', LINE_C, { cause: 'O-2-W' }))))
    const f = r.passability.find((x) => x.ruleId === 'DQ-RW-002')!
    expect(f.recordIds).toEqual(['O-2-C', 'O-2-W'])
    expect(f.message).toBe('Full closure reported, but the linked lane status keeps all lanes open.')
    // The works record itself is passable: its lanes are open.
    expect(r.recordPassability['O-2-W']!.classification).toBe('passable')
  })

  // A closure caused by a works record whose lane status is `lanes`; the windows and periods vary.
  const caused = (lanes: string, works: { from?: string; to?: string; periods?: string } = {}, closure: { from?: string; to?: string; periods?: string } = {}) =>
    run(v2Doc(v2Situation('T-1', v2Rec('T-1-W', LINE_C, { ...works, impact: v2Impact(lanes) }), v2ClosureRec('T-1-C', LINE_C, { ...closure, cause: 'T-1-W' }))))
  const DAYS = { from: '2026-06-10T00:00:00+02:00', to: '2026-06-12T00:00:00+02:00' }

  it('keeps an unreadable lane status of a cause that does not overlap, and says it could not be interpreted', async () => {
    // Unknown codes are not set aside by time: the reason is the unreadable lane status, not the timing.
    const r = await caused('Z', JANUARY)
    expect(r.passability).toEqual([])
    const p = r.recordPassability['T-1-C']!
    expect(p).toMatchObject({ classification: 'closed', routingAction: 'block', laneEvidence: 'unknown' })
    expect(p.reasons.join(' ')).toMatch(/could not be interpreted/)
    expect(p.reasons).not.toContain(NOT_OVERLAPPING)
  })

  it('flags open cause lanes that overlap the closure in time', async () => {
    const r = await caused('oo2oo')
    expect(dq002(r).map((f) => f.recordIds)).toEqual([['T-1-C', 'T-1-W']])
    expect(r.recordPassability['T-1-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'open' })
  })

  it('ignores open cause lanes whose overall window does not overlap the closure', async () => {
    const r = await caused('oo2oo', JANUARY)
    expect(dq002(r)).toEqual([])
    const p = r.recordPassability['T-1-C']!
    expect(p).toMatchObject({ classification: 'closed', routingAction: 'block', laneEvidence: 'absent' })
    expect(p.reasons).toContain(NOT_OVERLAPPING)
    expect(p.reasons).not.toContain('No lane status available to corroborate the closure claim.')
  })

  it('ignores open cause lanes whose explicit periods do not overlap the closure', async () => {
    const r = await caused(
      'oo2oo',
      { ...DAYS, periods: v2Period('2026-06-10T08:00:00+02:00', '2026-06-10T18:00:00+02:00') },
      { ...DAYS, periods: v2Period('2026-06-10T22:00:00+02:00', '2026-06-11T05:00:00+02:00') },
    )
    expect(dq002(r)).toEqual([])
    // Night-only closure: scheduled, so conditional and reviewed rather than blocked.
    const p = r.recordPassability['T-1-C']!
    expect(p).toMatchObject({ classification: 'conditional', routingAction: 'manual_review', laneEvidence: 'absent' })
    expect(p.reasons).toContain(NOT_OVERLAPPING)
  })

  it('still flags open cause lanes when the overlap cannot be decided', async () => {
    // The works record has no end: the overlap is unknown, so its lanes count.
    const r = await caused('oo2oo', { to: '' })
    expect(dq002(r).map((f) => f.recordIds)).toEqual([['T-1-C', 'T-1-W']])
    expect(r.recordPassability['T-1-C']).toMatchObject({ classification: 'conflicting', laneEvidence: 'open' })
  })

  it('treats partly open cause lanes the same way', async () => {
    // xu2xo: one lane closed in each direction, so no direction is fully closed.
    const overlapping = await caused('xu2xo')
    expect(dq002(overlapping).map((f) => [f.laneEvidence, f.message])).toEqual([['partial', 'Full closure reported, but the linked lane status keeps lanes in both directions open.']])
    expect(overlapping.recordPassability['T-1-C']).toMatchObject({ classification: 'conflicting', laneEvidence: 'partial' })

    const apart = await caused('xu2xo', JANUARY)
    expect(dq002(apart)).toEqual([])
    expect(apart.recordPassability['T-1-C']).toMatchObject({ classification: 'closed', routingAction: 'block', laneEvidence: 'absent' })
    expect(apart.recordPassability['T-1-C']!.reasons).toContain(NOT_OVERLAPPING)
  })

  it('keeps closed cause lanes as evidence whatever their time', async () => {
    const r = await caused('x2x', JANUARY)
    expect(r.passability).toEqual([])
    expect(r.recordPassability['T-1-C']).toMatchObject({ classification: 'closed', laneEvidence: 'closure' })
  })

  it('always counts the closure\'s own lane status', async () => {
    // The only valid period lies outside the overall window, so the record does not even overlap itself.
    const periods = v2Period('2026-07-01T00:00:00+02:00', '2026-07-02T00:00:00+02:00')
    const r = await run(v2Doc(v2Situation('T-2', v2ClosureRec('T-2-C', LINE_C, { periods, impact: v2Impact('u1o') }))))
    expect(dq002(r).map((f) => f.recordIds)).toEqual([['T-2-C']])
    expect(r.recordPassability['T-2-C']).toMatchObject({ classification: 'conflicting', laneEvidence: 'open' })
  })

  it('names the reason when there is no lane status, or one that cannot be read', async () => {
    const none = await run(v2Doc(v2Situation('O-3', v2ClosureRec('O-3-C', LINE_C))))
    expect(none.passability).toEqual([])
    expect(none.recordPassability['O-3-C']).toMatchObject({ classification: 'closed', routingAction: 'block', laneEvidence: 'absent' })
    expect(none.recordPassability['O-3-C']!.reasons).toContain('No lane status available to corroborate the closure claim.')

    const unreadable = await run(v2Doc(v2Situation('O-4', v2ClosureRec('O-4-C', LINE_C, { impact: v2Impact('Z') }))))
    expect(unreadable.passability).toEqual([])
    const p = unreadable.recordPassability['O-4-C']!
    expect(p).toMatchObject({ classification: 'closed', laneEvidence: 'unknown' })
    expect(p.reasons.join(' ')).toMatch(/could not be interpreted/)
    expect(p.reasons).not.toContain('No lane status available to corroborate the closure claim.')
  })
})

describe('closed lanes with a stated passage (DQ-RW-003)', () => {
  const ALL = 'allLanesCompleteCarriageway'
  const dq003 = (r: Awaited<ReturnType<typeof run>>) => r.passability.filter((f) => f.ruleId === 'DQ-RW-003')
  /** A works record with the given impact and the roadClosed record that names it as its cause. */
  const pair = (impact: string, o: { from?: string; to?: string; periods?: string } = {}) =>
    run(v2Doc(v2Situation('P-1', v2Rec('P-1-W', LINE_C, { impact, ...o }), v2ClosureRec('P-1-C', LINE_C, { cause: 'P-1-W', ...o }))))
  const WIDTH_AND_WEIGHT = v2Impact('x2x', v2LaneRestriction(ALL, '3.5'), '3.5')

  it('marks both the closed lanes and the closure they confirm, in one finding', async () => {
    const r = await pair(WIDTH_AND_WEIGHT)
    const f = dq003(r)
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({
      situationId: 'P-1',
      recordIds: ['P-1-W', 'P-1-C'],
      classification: 'conflicting',
      reportedClosure: true,
      laneEvidence: 'closure',
      severity: 'warning',
      routingAction: 'manual_review',
      message:
        'The closed lanes confirm the closure, but the record with the lane status (P-1-W) also states a residual road width of 3.5 m and a maximum vehicle weight of 3.5 for the whole carriageway, which leaves a passage.',
    })
    expect(f[0]!.evidence.map((e) => [e.recordId, e.rawValue])).toEqual([
      ['P-1-W', 'x2x'],
      ['P-1-W', '3.5'],
      ['P-1-W', '3.5'],
      ['P-1-C', 'roadClosed'],
    ])
    expect(f[0]!.evidence[0]!.xmlPath).toContain('laneStatusCoded')
    expect(f[0]!.assumptions.join(' ')).toContain('Only a value above zero counts')

    const PASSAGE = 'a residual road width of 3.5 m and a maximum vehicle weight of 3.5 for the whole carriageway, which leaves a passage (DQ-RW-003).'
    expect(r.recordPassability['P-1-W']).toMatchObject({
      classification: 'conflicting',
      routingAction: 'manual_review',
      reportedClosure: false,
      laneEvidence: 'closure',
      reasons: ['All driving lanes are closed according to the lane status (inferred, no explicit closure).', `The record also states ${PASSAGE}`],
    })
    expect(r.recordPassability['P-1-C']).toMatchObject({
      classification: 'conflicting',
      routingAction: 'manual_review',
      reportedClosure: true,
      laneEvidence: 'closure',
      reasons: ['Reports roadClosed.', 'Lane status confirms that all lanes are closed.', `Cause record P-1-W also states ${PASSAGE}`],
    })
    // The type does not change: the lane status closes all lanes.
    expect(r.events.map((e) => [e.id, e.type])).toEqual([
      ['P-1-W', 'fullClosure'],
      ['P-1-C', 'fullClosure'],
    ])
  })

  it('also fires for the lane status record alone, and for a record that closes the road itself', async () => {
    const alone = await run(v2Doc(v2Situation('P-2', v2Rec('P-2-W', LINE_C, { impact: v2Impact('x2x', '', '3.5') }))))
    expect(dq003(alone).map((f) => [f.recordIds, f.reportedClosure, f.message])).toEqual([
      [['P-2-W'], false, 'Lane status closes all lanes, but the record also states a residual road width of 3.5 m, which leaves a passage.'],
    ])
    expect(alone.recordPassability['P-2-W']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', reportedClosure: false })

    // A closure record with its own closed lanes and its own width.
    const own = await run(v2Doc(v2Situation('P-3', v2ClosureRec('P-3-C', LINE_C, { impact: v2Impact('x2x', '', '3.5') }))))
    expect(dq003(own).map((f) => [f.recordIds, f.reportedClosure])).toEqual([[['P-3-C'], true]])
    expect(dq003(own)[0]!.evidence.at(-1)!.interpretation).toBe('Record claims a full closure (driving prohibition), and its own lane status closes all lanes.')
    expect(own.recordPassability['P-3-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', reportedClosure: true })
    expect(own.recordPassability['P-3-C']!.reasons).toEqual([
      'Reports roadClosed.',
      'Lane status confirms that all lanes are closed.',
      'The record also states a residual road width of 3.5 m, which leaves a passage (DQ-RW-003).',
    ])
  })

  it('is conflicting at certain times as well, not conditional', async () => {
    const periods = v2Period('2026-06-10T22:00:00+02:00', '2026-06-11T05:00:00+02:00')
    const r = await pair(WIDTH_AND_WEIGHT, { periods })
    expect(r.events[0]!.validity.schedule).toBe('scheduled')
    expect(r.recordPassability['P-1-W']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
    expect(r.recordPassability['P-1-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
  })

  it('counts a residual width, a weight for the whole carriageway or a weight for one lane, each alone, and a value above zero only', async () => {
    const cases: Array<[string, string, boolean]> = [
      ['width only', v2Impact('x2x', '', '3.5'), true],
      ['weight for the whole carriageway only', v2Impact('x2x', v2LaneRestriction(ALL, '3.5')), true],
      ['weight for one lane only', v2Impact('x2x', v2LaneRestriction('lane1', '7.5')), true],
      ['kilograms as published', v2Impact('x2x', v2LaneRestriction(ALL, '3500.0')), true],
      ['width of zero', v2Impact('x2x', '', '0'), false],
      ['weight of zero', v2Impact('x2x', v2LaneRestriction(ALL, '0')), false],
      ['width and weight of zero', v2Impact('x2x', v2LaneRestriction(ALL, '0.0'), '0.0'), false],
      ['a minimum lane width is no passage', v2Impact('x2x', v2LaneRestriction(ALL, undefined, '3.0')), false],
      ['a residual height is a clearance, no passage', v2Impact('x2x', '<residualHeight>4.2</residualHeight>'), false],
      ['nothing stated', v2Impact('x2x'), false],
    ]
    for (const [name, impact, flagged] of cases) {
      const r = await pair(impact)
      expect(dq003(r).length, name).toBe(flagged ? 1 : 0)
      expect(r.recordPassability['P-1-C']!.classification, name).toBe(flagged ? 'conflicting' : 'closed')
      expect(r.recordPassability['P-1-C']!.routingAction, name).toBe(flagged ? 'manual_review' : 'block')
      expect(r.recordPassability['P-1-W']!.classification, name).toBe(flagged ? 'conflicting' : 'closed')
    }
  })

  it('does not fire when the lanes are not all closed', async () => {
    // Narrowed lanes, a lane closed in one direction and open lanes all leave a passage, so a width or weight agrees with them.
    for (const lanes of ['u2o', 'xu2oo', 'xx2oo', 'oo2oo', 'H2H']) {
      const r = await pair(v2Impact(lanes, v2LaneRestriction(ALL, '3.5'), '3.5'))
      expect(dq003(r), lanes).toEqual([])
    }
  })

  it('does not fire for a closure that names its vehicles', async () => {
    const r = await run(v2Doc(v2Situation('P-4', v2ClosureRec('P-4-C', LINE_C, { impact: WIDTH_AND_WEIGHT, vehicles: V2_LORRY_OVER_12 }))))
    expect(dq003(r)).toEqual([])
    expect(r.recordPassability['P-4-C']).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles' })
  })

  it('keeps a closure that another closed lane status confirms without a passage', async () => {
    const twoCauses = (closure: string) => closure.replace('<groupOfLocations', '<cause xsi:type="ManagedCause"><managedCause id="P-5-A" targetClass="SituationRecord" version="1"/><managedCause id="P-5-B" targetClass="SituationRecord" version="1"/></cause><groupOfLocations')
    const mixed = await run(
      v2Doc(
        v2Situation(
          'P-5',
          v2Rec('P-5-A', LINE_C, { impact: WIDTH_AND_WEIGHT }),
          v2Rec('P-5-B', LINE_C, { impact: v2Impact('x2x') }),
          twoCauses(v2ClosureRec('P-5-C', LINE_C)),
        ),
      ),
    )
    // The closure stands on P-5-B; only the record that contradicts itself is marked.
    expect(mixed.recordPassability['P-5-C']).toMatchObject({ classification: 'closed', routingAction: 'block' })
    expect(mixed.recordPassability['P-5-A']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
    expect(mixed.recordPassability['P-5-B']).toMatchObject({ classification: 'closed', routingAction: 'manual_review' })
    expect(dq003(mixed).map((f) => f.recordIds)).toEqual([['P-5-A']])

    // Both lane statuses state a passage: the closure is conflicting, with one finding for each.
    const both = await run(
      v2Doc(
        v2Situation(
          'P-6',
          v2Rec('P-6-A', LINE_C, { impact: WIDTH_AND_WEIGHT }),
          v2Rec('P-6-B', LINE_C, { impact: v2Impact('x2x', '', '3.0') }),
          twoCauses(v2ClosureRec('P-6-C', LINE_C)).replace(/P-5-/g, 'P-6-'),
        ),
      ),
    )
    expect(both.recordPassability['P-6-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
    expect(dq003(both).map((f) => f.recordIds)).toEqual([
      ['P-6-A', 'P-6-C'],
      ['P-6-B', 'P-6-C'],
    ])
  })

  it('also fires when the closure record states the passage and its cause shows the closed lanes', async () => {
    const PASSAGE = 'a residual road width of 3.5 m and a maximum vehicle weight of 3.5 for the whole carriageway'
    const r = await run(
      v2Doc(
        v2Situation(
          'P-7',
          v2Rec('P-7-W', LINE_C, { impact: v2Impact('x2x') }),
          v2ClosureRec('P-7-C', LINE_C, { cause: 'P-7-W', impact: v2Impact(undefined, v2LaneRestriction(ALL, '3.5'), '3.5') }),
        ),
      ),
    )
    expect(dq003(r).map((f) => [f.recordIds, f.reportedClosure, f.message])).toEqual([
      [['P-7-W', 'P-7-C'], true, `The closed lanes confirm the closure, but the closure record (P-7-C) states ${PASSAGE}, which leaves a passage.`],
    ])
    expect(dq003(r)[0]!.evidence.map((e) => [e.recordId, e.rawValue])).toEqual([
      ['P-7-W', 'x2x'],
      ['P-7-C', '3.5'],
      ['P-7-C', '3.5'],
      ['P-7-C', 'roadClosed'],
    ])
    expect(r.recordPassability['P-7-C']).toMatchObject({
      classification: 'conflicting',
      routingAction: 'manual_review',
      reasons: [
        'Reports roadClosed.',
        'Restricted for vehicles with characteristics of whole carriageway: max weight 3.5.',
        'forVehiclesWithCharacteristicsOf names no vehicles: the weight limit alone does not say which vehicles the closure applies to.',
        'Lane status confirms that all lanes are closed.',
        `The record also states ${PASSAGE}, which leaves a passage (DQ-RW-003).`,
      ],
    })
    // The cause states no passage of its own, but its lane status is one half of the contradiction.
    expect(r.recordPassability['P-7-W']).toMatchObject({
      classification: 'conflicting',
      routingAction: 'manual_review',
      reasons: [
        'All driving lanes are closed according to the lane status (inferred, no explicit closure).',
        `The closure record P-7-C states ${PASSAGE}, which leaves a passage (DQ-RW-003).`,
      ],
    })

    // The closure's own passage outweighs a second lane status without one: the closed lanes do not settle it.
    const twoCauses = v2ClosureRec('P-8-C', LINE_C, { impact: v2Impact(undefined, v2LaneRestriction(ALL, '3.5')) }).replace(
      '<groupOfLocations',
      '<cause xsi:type="ManagedCause"><managedCause id="P-8-A" targetClass="SituationRecord" version="1"/><managedCause id="P-8-B" targetClass="SituationRecord" version="1"/></cause><groupOfLocations',
    )
    const both = await run(v2Doc(v2Situation('P-8', v2Rec('P-8-A', LINE_C, { impact: v2Impact('x2x') }), v2Rec('P-8-B', LINE_C, { impact: v2Impact('x2x') }), twoCauses)))
    expect(both.recordPassability['P-8-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
    expect(dq003(both).map((f) => f.recordIds)).toEqual([
      ['P-8-A', 'P-8-C'],
      ['P-8-B', 'P-8-C'],
    ])
  })

  it('files the finding under the situation of the closure when its cause is in another situation', async () => {
    const passage = v2Impact('x2x', v2LaneRestriction(ALL, '3.5'), '3.5')
    const bySituation = (r: Awaited<ReturnType<typeof run>>) => dq003(r).map((f) => [f.situationId, f.recordIds]).sort()
    // The cause states the passage: its own situation reports it, and so does the situation of the closure.
    const r = await run(v2Doc(v2Situation('X-A', v2ClosureRec('X-A-C', LINE_C, { cause: 'X-B-W' })), v2Situation('X-B', v2Rec('X-B-W', LINE_C, { impact: passage }))))
    expect(bySituation(r)).toEqual([
      ['X-A', ['X-B-W', 'X-A-C']],
      ['X-B', ['X-B-W']],
    ])
    expect(r.recordPassability['X-A-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
    // Only the closure states it: one finding, in the situation of the closure, and the cause is conflicting too.
    const closureOnly = await run(
      v2Doc(
        v2Situation('X-C', v2ClosureRec('X-C-C', LINE_C, { cause: 'X-D-W', impact: v2Impact(undefined, v2LaneRestriction(ALL, '3.5'), '3.5') })),
        v2Situation('X-D', v2Rec('X-D-W', LINE_C, { impact: v2Impact('x2x') })),
      ),
    )
    expect(bySituation(closureOnly)).toEqual([['X-C', ['X-D-W', 'X-C-C']]])
    expect(closureOnly.recordPassability['X-D-W']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
    // Closures of two situations that share one cause get one finding each.
    const shared = await run(
      v2Doc(
        v2Situation('X-E', v2ClosureRec('X-E-C', LINE_C, { cause: 'X-G-W' })),
        v2Situation('X-F', v2ClosureRec('X-F-C', LINE_C, { cause: 'X-G-W' })),
        v2Situation('X-G', v2Rec('X-G-W', LINE_C, { impact: passage })),
      ),
    )
    expect(bySituation(shared)).toEqual([
      ['X-E', ['X-G-W', 'X-E-C']],
      ['X-F', ['X-G-W', 'X-F-C']],
      ['X-G', ['X-G-W']],
    ])
  })

  it('does not take the closed lanes of a closure for named vehicles as evidence', async () => {
    // The lorry closure keeps its own result and states no passage for other traffic to contradict.
    const lorry = v2ClosureRec('V-1-S', LINE_C, { vehicles: V2_LORRY_OVER_12, impact: v2Impact('x2x', v2LaneRestriction(ALL, '3.5'), '3.5') })
    const plain = v2ClosureRec('V-1-C', LINE_C, { cause: 'V-1-S' })
    const r = await run(v2Doc(v2Situation('V-1', lorry, plain)))
    expect(dq003(r)).toEqual([])
    expect(r.recordPassability['V-1-S']).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles' })
    expect(r.recordPassability['V-1-C']).toMatchObject({ classification: 'closed', routingAction: 'block' })
    // Nor does a passage that the plain closure states itself, next to such lanes.
    const own = v2ClosureRec('V-2-C', LINE_C, { cause: 'V-2-S', impact: v2Impact(undefined, v2LaneRestriction(ALL, '3.5'), '3.5') })
    const withOwn = await run(v2Doc(v2Situation('V-2', v2ClosureRec('V-2-S', LINE_C, { vehicles: V2_LORRY_OVER_12, impact: v2Impact('x2x') }), own)))
    expect(dq003(withOwn)).toEqual([])
  })

  it('leaves DQ-RW-001 and DQ-RW-002 as they were', async () => {
    // A cause that only bans stopping and states a width: the stopping ban is DQ-RW-001, not a closure.
    const stopping = await pair(v2Impact('H2H', v2LaneRestriction(ALL, '3.5'), '3.5'))
    expect(stopping.passability.map((f) => f.ruleId)).toEqual(['DQ-RW-001'])
    // Open lanes next to a width: DQ-RW-002.
    const open = await pair(v2Impact('oo2oo', '', '3.5'))
    expect(open.passability.map((f) => f.ruleId)).toEqual(['DQ-RW-002'])
  })
})

describe('closure and stopping bans (DQ-RW-001) with vehicle scope and periods', () => {
  const NEIGHBOUR_IMPACT = v2Impact('x2x', v2LaneRestriction('allLanesCompleteCarriageway', '12000.0'))
  const conflict = (neighbourImpact: string) =>
    run(
      v2Doc(
        v2Situation(
          'N-1',
          v2Rec('N-1-W', LINE_C, { impact: v2Impact('H2H') }),
          v2ClosureRec('N-1-C', LINE_C, { cause: 'N-1-W' }),
          v2ClosureRec('N-1-N', LINE_C, { impact: neighbourImpact }),
        ),
      ),
    )
  const dq001 = (r: Awaited<ReturnType<typeof run>>) => r.passability.filter((f) => f.ruleId === 'DQ-RW-001')

  it('does not count a restriction as independent closure evidence', async () => {
    // The neighbour's weight limit makes it a restriction; its lanes are all closed (x2x).
    const limited = await conflict(NEIGHBOUR_IMPACT)
    expect(limited.events.find((e) => e.id === 'N-1-N')!.type).toBe('restriction')
    const f = dq001(limited)
    expect(f.map((x) => x.recordIds[0])).toEqual(['N-1-C'])
    expect(f[0]!.assumptions.join(' ')).not.toContain('Independent closure evidence in:')
    // Its own closed lanes and weight limit contradict each other (DQ-RW-003).
    expect(limited.recordPassability['N-1-N']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
    expect(limited.passability.filter((x) => x.ruleId === 'DQ-RW-003').map((x) => x.recordIds)).toEqual([['N-1-N']])

    // The same with a vehicle selector instead of the weight.
    const named = await run(
      v2Doc(
        v2Situation(
          'N-1',
          v2Rec('N-1-W', LINE_C, { impact: v2Impact('H2H') }),
          v2ClosureRec('N-1-C', LINE_C, { cause: 'N-1-W' }),
          v2ClosureRec('N-1-N', LINE_C, { impact: v2Impact('x2x'), vehicles: V2_LORRY_OVER_12 }),
        ),
      ),
    )
    expect(named.events.find((e) => e.id === 'N-1-N')!.type).toBe('restriction')
    expect(dq001(named)[0]!.assumptions.join(' ')).not.toContain('Independent closure evidence in:')

    // Control: the same neighbour closing all lanes for all traffic does corroborate the closure.
    const unscoped = await conflict(v2Impact('x2x'))
    expect(dq001(unscoped)[0]!.assumptions).toContain('Independent closure evidence in: N-1-N.')
  })

  // The neighbour is a works record (no closure claim) whose lanes are all closed.
  const worksNeighbour = (o: { impact: string; after?: string }) =>
    run(
      v2Doc(
        v2Situation(
          'N-2',
          v2Rec('N-2-W', LINE_C, { impact: v2Impact('H2H') }),
          v2ClosureRec('N-2-C', LINE_C, { cause: 'N-2-W' }),
          v2Rec('N-2-N', LINE_C, o),
        ),
      ),
    )

  it('counts a works record with closed lanes as independent evidence, even with a vehicle scope', async () => {
    // A whole-carriageway weight limits the record too, but its closed lanes still make it a full closure.
    const weight = await worksNeighbour({ impact: NEIGHBOUR_IMPACT })
    const w = weight.events.find((e) => e.id === 'N-2-N')!
    expect(w.vehicleScope).toMatchObject({ limited: true, carriagewayMaxWeight: 12000 })
    expect(w).toMatchObject({ type: 'fullClosure', typeBasis: 'laneStatus' })
    expect(dq001(weight)[0]!.assumptions).toContain('Independent closure evidence in: N-2-N.')

    // A vehicle selector does limit it, but it reports no closure, so its closed lanes still count.
    const selector = await worksNeighbour({ impact: v2Impact('x2x'), after: V2_LORRY_OVER_12 })
    const n = selector.events.find((e) => e.id === 'N-2-N')!
    expect(n.vehicleScope?.limited).toBe(true)
    // Without a closure management type it is no restriction: its closed lanes make it a full closure.
    expect(n).toMatchObject({ type: 'fullClosure', typeBasis: 'laneStatus' })
    expect(dq001(selector)[0]!.assumptions).toContain('Independent closure evidence in: N-2-N.')
  })

  const DAY = '2026-06-10T00:00:00+02:00'
  const END = '2026-06-12T00:00:00+02:00'
  const byPeriods = (closurePeriods: string, banPeriods: string) =>
    run(
      v2Doc(
        v2Situation(
          'P-1',
          v2Rec('P-1-W', LINE_C, { from: DAY, to: END, periods: banPeriods, impact: v2Impact('H2H') }),
          v2ClosureRec('P-1-C', LINE_C, { from: DAY, to: END, periods: closurePeriods, cause: 'P-1-W' }),
        ),
      ),
    )
  const nightClosure = v2Period('2026-06-10T22:00:00+02:00', '2026-06-11T05:00:00+02:00')

  it('compares the explicit periods, not only the overall windows', async () => {
    const r = await byPeriods(nightClosure, v2Period('2026-06-10T08:00:00+02:00', '2026-06-10T18:00:00+02:00'))
    expect(dq001(r)).toEqual([])
    // Night-only: the closure is scheduled, so it is conditional and reviewed rather than blocked.
    expect(r.recordPassability['P-1-C']).toMatchObject({ classification: 'conditional', routingAction: 'manual_review', laneEvidence: 'absent' })
    expect(r.recordPassability['P-1-C']!.reasons).toContain(NOT_OVERLAPPING)

    const overlapping = await byPeriods(nightClosure, v2Period('2026-06-10T20:00:00+02:00', '2026-06-10T23:00:00+02:00'))
    expect(dq001(overlapping).map((f) => f.recordIds)).toEqual([['P-1-C', 'P-1-W']])
  })

  it('blocks an unscheduled closure whose only stopping-ban cause never overlaps it', async () => {
    const r = await run(
      v2Doc(
        v2Situation(
          'P-2',
          v2Rec('P-2-W', LINE_C, { from: '2026-01-01T00:00:00+01:00', to: '2026-01-31T00:00:00+01:00', impact: v2Impact('H2H') }),
          v2ClosureRec('P-2-C', LINE_C, { from: DAY, to: END, cause: 'P-2-W' }),
        ),
      ),
    )
    expect(dq001(r)).toEqual([])
    const p = r.recordPassability['P-2-C']!
    expect(r.events.find((e) => e.id === 'P-2-C')!.validity.schedule).toBe('continuous')
    expect(p).toMatchObject({ classification: 'closed', routingAction: 'block', laneEvidence: 'absent' })
    expect(p.reasons).toContain(NOT_OVERLAPPING)
  })

  // A closure with several causes: the second `managedCause` is added to the one v2ClosureRec writes.
  const withCauses = (rec: string, ids: string[]) =>
    rec.replace(/<managedCause id="[^"]*" targetClass="SituationRecord" version="1"\/>/, ids.map((id) => `<managedCause id="${id}" targetClass="SituationRecord" version="1"/>`).join(''))

  it('sets a partly open cause aside that does not overlap the closure, also for DQ-RW-001', async () => {
    // W1: stopping ban only, same window as the closure. W2: one lane closed in each direction, in January.
    const r = await run(
      v2Doc(
        v2Situation(
          'M-1',
          v2Rec('M-1-W1', LINE_C, { impact: v2Impact('H2H') }),
          v2Rec('M-1-W2', LINE_C, { ...JANUARY, impact: v2Impact('xu2xo') }),
          withCauses(v2ClosureRec('M-1-C', LINE_C, { cause: 'M-1-W1' }), ['M-1-W1', 'M-1-W2']),
        ),
      ),
    )
    expect(r.events.find((e) => e.id === 'M-1-C')!.causeRecordIds).toEqual(['M-1-W1', 'M-1-W2'])
    expect(dq001(r).map((f) => f.recordIds)).toEqual([['M-1-C', 'M-1-W1']])
    expect(dq002(r)).toEqual([])
    expect(r.recordPassability['M-1-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'parking_stopping_only' })
  })

  it('reads an open cause next to a stopping-ban cause as DQ-RW-001, with or without a partly open cause at another time', async () => {
    // W1: all lanes open, W3: stopping ban only, both in the closure's window; W2: partly open, in January.
    // DQ-RW-001 applies when the timely lane statuses hold a stopping ban and no closed or partly open
    // lanes; open lanes do not prevent it, so DQ-RW-001 lists the stopping ban only and DQ-RW-002 does not fire.
    const situation = (withW2: boolean) =>
      run(
        v2Doc(
          v2Situation(
            'M-2',
            v2Rec('M-2-W1', LINE_C, { impact: v2Impact('oo2oo') }),
            ...(withW2 ? [v2Rec('M-2-W2', LINE_C, { ...JANUARY, impact: v2Impact('xu2xo') })] : []),
            v2Rec('M-2-W3', LINE_C, { impact: v2Impact('H2H') }),
            withCauses(v2ClosureRec('M-2-C', LINE_C, { cause: 'M-2-W1' }), withW2 ? ['M-2-W1', 'M-2-W2', 'M-2-W3'] : ['M-2-W1', 'M-2-W3']),
          ),
        ),
      )
    for (const r of [await situation(true), await situation(false)]) {
      expect(dq001(r).map((f) => f.recordIds)).toEqual([['M-2-C', 'M-2-W3']])
      expect(dq002(r)).toEqual([])
      expect(r.recordPassability['M-2-C']).toMatchObject({ classification: 'conflicting', laneEvidence: 'parking_stopping_only' })
    }
  })

  it('sets a stopping ban aside that does not overlap the closure, so overlapping open lanes still raise DQ-RW-002', async () => {
    // W1: stopping ban, in January. W2: partly open, in January. W3: all lanes open, in the closure's window.
    // Only W3 is timely; the January causes say nothing about the closure.
    const doc = (causes: string[]) =>
      run(
        v2Doc(
          v2Situation(
            'M-3',
            v2Rec('M-3-W1', LINE_C, { ...JANUARY, impact: v2Impact('H2H') }),
            v2Rec('M-3-W2', LINE_C, { ...JANUARY, impact: v2Impact('xu2xo') }),
            v2Rec('M-3-W3', LINE_C, { impact: v2Impact('oo2oo') }),
            withCauses(v2ClosureRec('M-3-C', LINE_C, { cause: 'M-3-W1' }), causes),
          ),
        ),
      )
    for (const causes of [['M-3-W1', 'M-3-W2', 'M-3-W3'], ['M-3-W1', 'M-3-W3']]) {
      const r = await doc(causes)
      expect(dq001(r)).toEqual([])
      expect(dq002(r).map((f) => f.recordIds)).toEqual([['M-3-C', 'M-3-W3']])
      expect(r.recordPassability['M-3-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'open' })
    }
  })

  it('lists only the stopping bans that overlap the closure in DQ-RW-001', async () => {
    // W1: stopping ban in the closure's window, W2: stopping ban in January.
    const r = await run(
      v2Doc(
        v2Situation(
          'M-4',
          v2Rec('M-4-W1', LINE_C, { impact: v2Impact('H2H') }),
          v2Rec('M-4-W2', LINE_C, { ...JANUARY, impact: v2Impact('H2H') }),
          withCauses(v2ClosureRec('M-4-C', LINE_C, { cause: 'M-4-W1' }), ['M-4-W1', 'M-4-W2']),
        ),
      ),
    )
    const f = dq001(r)
    expect(f.map((x) => x.recordIds)).toEqual([['M-4-C', 'M-4-W1']])
    expect(f[0]!.evidence.map((e) => e.recordId)).toEqual(['M-4-C', 'M-4-W1'])
  })

  it('assumes an overlap when recurring times are used', async () => {
    const r = await byPeriods(nightClosure, v2Period(undefined, undefined, v2Hours('08:00:00', '18:00:00')))
    const f = dq001(r)
    expect(f).toHaveLength(1)
    expect(f[0]!.assumptions.join(' ')).toContain('recurring times are used')
  })
})

describe('conditional closures', () => {
  it('blocks a closure whose valid periods only repeat the overall window', async () => {
    const periods = v2Period('2026-06-10T00:00:00+02:00', '2026-06-15T00:00:00+02:00') + v2Period('2026-06-15T00:00:00+02:00', '2026-06-20T00:00:00+02:00')
    const r = await run(v2Doc(v2Situation('C-1', v2ClosureRec('C-1-C', LINE_C, { periods }))))
    expect(r.recordPassability['C-1-C']).toMatchObject({ classification: 'closed', routingAction: 'block' })
  })

  it('keeps a closure at recurring night hours conditional', async () => {
    const rich = await run(V3_RICH)
    expect(rich.events.find((e) => e.id === 'R-1-W')!.validity.schedule).toBe('scheduled')

    const r = await run(
      v3Doc(
        v3Situation(
          'C-2',
          v3Record('C-2-C', gml(LINE_E), {
            type: 'RoadOrCarriagewayOrLaneManagement',
            periods: true,
            after: `<sit:complianceOption>mandatory</sit:complianceOption><sit:roadOrCarriagewayOrLaneManagementType>roadClosed</sit:roadOrCarriagewayOrLaneManagementType>`,
          }),
        ),
      ),
    )
    expect(r.events[0]!.validity).toMatchObject({ schedule: 'scheduled', periods: [{ timesOfDay: [{ from: '22:00:00', to: '06:00:00' }] }] })
    expect(r.recordPassability['C-2-C']).toMatchObject({ classification: 'conditional', routingAction: 'manual_review' })
  })
})

describe('wording of restrictions and their findings', () => {
  const closed = (extended: string, vehicles?: string) => v2Doc(v2Situation('R-1', v2ClosureRec('R-1-C', LINE_C, { impact: v2Impact('xx2xx', extended), vehicles })))
  const reason = (r: Awaited<ReturnType<typeof run>>) => r.recordPassability['R-1-C']!.reasons.find((x) => x.startsWith('Restricted for vehicles with characteristics of'))

  it('lists only the selector and the whole-carriageway weight that counts as vehicle characteristics', async () => {
    // Several entries for the whole carriageway: the strictest weight counts. Widths and single-lane limits are no vehicle characteristics.
    const extended = v2LaneRestriction('allLanesCompleteCarriageway', '12', '2.5') + v2LaneRestriction('lane1', '3.5') + v2LaneRestriction('allLanesCompleteCarriageway', '7.5')
    expect(reason(await run(closed(extended)))).toBe('Restricted for vehicles with characteristics of whole carriageway: max weight 7.5.')
    expect(reason(await run(closed(extended, V2_LORRY_OVER_12)))).toBe('Restricted for vehicles with characteristics of lorry; grossVehicleWeight > 12; whole carriageway: max weight 7.5.')
    // A single-lane limit and a width next to a selector change nothing.
    expect(reason(await run(closed(v2LaneRestriction('lane1', '3.5', '2.5'), V2_LORRY_OVER_12)))).toBe('Restricted for vehicles with characteristics of lorry; grossVehicleWeight > 12.')
  })

  it('words DQ-RW-001 for a closure with a weight limit as such', async () => {
    const doc = (vehicles?: string) =>
      v2Doc(
        v2Situation(
          'W-5',
          v2Rec('W-5-W', LINE_C, { impact: v2Impact('H2H') }),
          v2ClosureRec('W-5-C', LINE_C, { cause: 'W-5-W', vehicles, impact: v2Impact(undefined, v2LaneRestriction('allLanesCompleteCarriageway', '12')) }),
        ),
      )
    const [weightOnly] = (await run(doc())).passability.filter((f) => f.ruleId === 'DQ-RW-001')
    expect(weightOnly!.message).toBe('Possible incorrect closure with a weight limit: the linked record indicates only a stopping/parking prohibition.')
    expect(weightOnly!.evidence[0]!.interpretation).toBe(
      'Record claims a closure with a weight limit (driving prohibition). forVehiclesWithCharacteristicsOf names no vehicles: the weight limit alone does not say which vehicles the closure applies to.',
    )
    expect(weightOnly!.assumptions).toContain('The weight limit is read as the vehicles the closure applies to; it does not replace forVehiclesWithCharacteristicsOf.')

    // A plain closure keeps the old wording.
    const plain = (await run(V2_MDM)).passability.find((f) => f.ruleId === 'DQ-RW-001')!
    expect(plain.message).toBe('Possible incorrect road closure: the linked record indicates only a stopping/parking prohibition.')
    expect(plain.evidence[0]!.interpretation).toBe('Record claims a full closure (driving prohibition).')
    expect(plain.assumptions.join(' ')).not.toContain('weight limit')
  })

  it('adds the independent-evidence sentence to DQ-RW-001, for a closure with a weight limit as for a plain one', async () => {
    const doc = (cause: string) => v2Doc(v2Situation('I-1', v2Rec('I-1-W', LINE_C, { impact: v2Impact('H2H') }), v2ClosureRec('I-1-C', LINE_C, { cause: 'I-1-W', impact: cause }), v2ClosureRec('I-1-N', LINE_C, { impact: v2Impact('x2x') })))
    const message = async (impact: string) => (await run(doc(impact))).passability.find((f) => f.ruleId === 'DQ-RW-001')!.message
    const NEEDS_REVIEW = ' Other records in the situation report a closure, so this needs review rather than correction.'
    expect(await message('')).toBe(`Possible incorrect road closure: the linked record indicates only a stopping/parking prohibition.${NEEDS_REVIEW}`)
    expect(await message(v2Impact(undefined, v2LaneRestriction('allLanesCompleteCarriageway', '12')))).toBe(
      `Possible incorrect closure with a weight limit: the linked record indicates only a stopping/parking prohibition.${NEEDS_REVIEW}`,
    )
  })

  it('names the whole carriageway in the reason of a lane restriction that has only a width for it', async () => {
    const extended = v2LaneRestriction('lane1', '3.5', '2.5') + v2LaneRestriction('allLanesCompleteCarriageway', undefined, '3')
    const r = await run(v2Doc(v2Situation('L-1', v2Rec('L-1-W', LINE_C, { impact: v2Impact('uu', extended) }))))
    expect(r.events[0]).toMatchObject({ type: 'laneRestriction', typeBasis: 'laneRestriction' })
    expect(r.recordPassability['L-1-W']).toMatchObject({
      classification: 'restricted',
      routingAction: 'do_not_block',
      reasons: ['Lane restrictions: lane1 max weight 3.5 min width 2.5 m; whole carriageway min width 3 m.'],
    })
  })

  it('leaves the limits of single lanes out of the reason of a restriction by a whole-carriageway weight', async () => {
    const extended = v2LaneRestriction('lane1', '3.5', '2.5') + v2LaneRestriction('allLanesCompleteCarriageway', '12')
    const r = await run(v2Doc(v2Situation('L-2', v2Rec('L-2-W', LINE_C, { impact: v2Impact('uu', extended) }))))
    expect(r.events[0]).toMatchObject({ type: 'restriction', typeBasis: 'weightLimit' })
    expect(r.recordPassability['L-2-W']).toMatchObject({
      classification: 'restricted',
      routingAction: 'block_for_vehicles',
      reasons: ['Restricted for vehicles with characteristics of whole carriageway: max weight 12.', 'All driving lanes open according to the lane status.'],
    })
  })

  it('says the selector names no vehicles when it is there but empty', async () => {
    const empty = '<forVehiclesWithCharacteristicsOf></forVehiclesWithCharacteristicsOf>'
    const r = await run(v2Doc(v2Situation('E-1', v2ClosureRec('E-1-C', LINE_C, { impact: v2Impact('u1o'), vehicles: empty }))))
    expect(r.events[0]).toMatchObject({ type: 'fullClosure' })
    expect(dq002(r)[0]!.evidence.at(-1)!.interpretation).toBe('forVehiclesWithCharacteristicsOf names no vehicles: nothing limits the closure to some vehicles.')
  })

  it('keeps the vehicles involved out of the selectors and the reason', async () => {
    const involved = '<vehicleCharacteristics><vehicleType>car</vehicleType></vehicleCharacteristics>'
    const selector = '<forVehiclesWithCharacteristicsOf><vehicleType>lorry</vehicleType></forVehiclesWithCharacteristicsOf>'
    const r = await run(closed(v2LaneRestriction('lane1', '3.5'), selector + involved))
    expect(r.events[0]!.vehicleScope).toMatchObject({ selectors: ['lorry'], summary: ['lorry', 'involved: car', 'lane1: max weight 3.5'] })
    expect(reason(r)).toBe('Restricted for vehicles with characteristics of lorry.')
  })

  it('says a weight-only closure names no vehicles when the selector is empty, as when it is missing', async () => {
    const empty = '<forVehiclesWithCharacteristicsOf></forVehiclesWithCharacteristicsOf>'
    const weight = v2LaneRestriction('allLanesCompleteCarriageway', '12')
    const reasons = async (vehicles?: string) => (await run(closed(weight, vehicles))).recordPassability['R-1-C']!.reasons
    expect(await reasons(empty)).toEqual(await reasons())
    expect(await reasons(empty)).toContain('forVehiclesWithCharacteristicsOf names no vehicles: the weight limit alone does not say which vehicles the closure applies to.')
  })

  it('reads a lane status without a direction separator that closes some lanes as lanes open in both directions', async () => {
    const open = async (extended: string) => dq002(await run(v2Doc(v2Situation('D-1', v2ClosureRec('D-1-C', LINE_C, { impact: v2Impact('xu', extended) })))))
    expect((await open('')).map((f) => [f.laneEvidence, f.message])).toEqual([['partial', 'Full closure reported, but the linked lane status keeps lanes in both directions open.']])
    expect((await open(v2LaneRestriction('allLanesCompleteCarriageway', '12'))).map((f) => [f.laneEvidence, f.message])).toEqual([
      ['partial', 'Closure with a weight limit reported, but the linked lane status keeps lanes in both directions open and forVehiclesWithCharacteristicsOf does not name the vehicles.'],
    ])
  })

  it('does not call a partial closure or a lane restriction by the other name when it is not rated', async () => {
    const notRated = async (impact: string) => (await run(v2Doc(v2Situation('A-1', v2Rec('A-1-W', LINE_C, { type: 'AbnormalTraffic', impact })))))
    const partial = await notRated(v2Impact('xo2oo'))
    expect(partial.events[0]!.type).toBe('partialClosure')
    expect(partial.rtti!.notRated['A-1-W']).toBe('partial closure without a roadworks cause (no works record or roadworks causeType)')
    const lane = await notRated(v2Impact(undefined, v2LaneRestriction('lane1', '3.5')))
    expect(lane.events[0]!.type).toBe('laneRestriction')
    expect(lane.rtti!.notRated['A-1-W']).toContain('not roadworks or a closure')
  })
})

// `w` is a reversible lane, used by both directions in turn: alternating traffic on one shared lane.
describe('reversible lanes (alternating traffic)', () => {
  const closesASide = (code: string) => oneSideFullyClosed(summariseLaneCode(code))

  it('closes a side only when the code has no reversible lane', () => {
    for (const code of ['w2x', 'x2w', 'w2xr', 'lw2x', 'wlw2xr']) expect(closesASide(code), code).toBe(false)
    for (const code of ['x2o', 'xx2xo', 'x2x', 'xx2oo']) expect(closesASide(code), code).toBe(true)
    expect(summariseLaneCode('wlw2xr').reversibleLanes).toBe(2)
    expect(summariseLaneCode('xx2oo').reversibleLanes).toBe(0)
  })

  it('flags a closure whose lane status shows a reversible lane, which is not a closed direction', async () => {
    const r = await run(v2Doc(v2Situation('W-1', v2ClosureRec('W-1-C', LINE_C, { impact: v2Impact('w2x') }))))
    expect(dq002(r).map((f) => f.recordIds)).toEqual([['W-1-C']])
    expect(r.recordPassability['W-1-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'partial' })
    expect(r.recordPassability['W-1-C']!.reasons.join(' ')).not.toContain('one-direction closure')
  })

  it('still reads a closed direction without a reversible lane as a one-direction closure', async () => {
    const r = await run(v2Doc(v2Situation('W-2', v2ClosureRec('W-2-C', LINE_C, { impact: v2Impact('xx2oo') }))))
    expect(dq002(r)).toEqual([])
    expect(r.recordPassability['W-2-C']!.reasons).toContain('Lane status closes every lane of one direction: read as a one-direction closure.')
  })
})

// The `overallSituation` of the German roadworks profiles is a situation record in `situationExtension`.
describe('cause that is the overall record of a situation (REF-004)', () => {
  const overall = (id: string) =>
    `<situationExtension><situationExtended><overallSituation xsi:type="MaintenanceWorks" id="${id}" version="1"><situationRecordCreationTime>2026-04-01T00:00:00+02:00</situationRecordCreationTime></overallSituation></situationExtended></situationExtension>`
  /** `v2Situation` closes the situation after its last record; the extension comes after the records. */
  const withOverall = (situation: string, id: string) => situation.replace('\n    </situation>', `\n      ${overall(id)}\n    </situation>`)
  const ref = (r: Awaited<ReturnType<typeof run>>, rule: string) => r.findings.filter((f) => f.ruleId === rule)

  it('recognises the link: it resolves, and is an information, not a missing record', async () => {
    const r = await run(v2Doc(withOverall(v2Situation('D-1', v2ClosureRec('D-1-C', LINE_C, { cause: 'D-1-gesamt', impact: v2Impact('xx2oo') })), 'D-1-gesamt')))
    expect(r.situations[0]!.overall).toMatchObject({ id: 'D-1-gesamt', overall: true, recordType: 'MaintenanceWorks' })
    expect(r.situations[0]!.recordIds).toEqual(['D-1-C']) // the overall record is not one of the situation's records
    expect(r.events.map((e) => e.id)).toEqual(['D-1-C'])
    expect(ref(r, 'REF-001')).toEqual([])
    const f = ref(r, 'REF-004')
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({
      severity: 'info',
      recordIds: ['D-1-C'],
      rawValue: 'D-1-gesamt',
      message: 'Cause record D-1-gesamt referenced by D-1-C is the overall record of its situation, not one of the situation records.',
    })
  })

  it('names the situation when the link goes to the overall record of another one', async () => {
    const r = await run(
      v2Doc(
        withOverall(v2Situation('D-2', v2Rec('D-2-W', LINE_E)), 'D-2-gesamt'),
        v2Situation('D-3', v2ClosureRec('D-3-C', LINE_C, { cause: 'D-2-gesamt', impact: v2Impact('xx2oo') })),
      ),
    )
    expect(ref(r, 'REF-001')).toEqual([])
    expect(ref(r, 'REF-004').map((f) => f.message)).toEqual(['Cause record D-2-gesamt referenced by D-3-C is the overall record of situation D-2, not one of the situation records.'])
  })

  it('keeps REF-001 for a cause that is nowhere in the file', async () => {
    const r = await run(v2Doc(withOverall(v2Situation('D-4', v2ClosureRec('D-4-C', LINE_C, { cause: 'D-4-missing', impact: v2Impact('xx2oo') })), 'D-4-gesamt')))
    expect(ref(r, 'REF-001').map((f) => f.rawValue)).toEqual(['D-4-missing'])
    expect(ref(r, 'REF-004')).toEqual([])
  })
})

describe('overall record of a situation', () => {
  const overallXml = (id: string, inner: string) =>
    `<situationExtension><situationExtended><overallSituation xsi:type="MaintenanceWorks" id="${id}" version="3">${inner}</overallSituation></situationExtended></situationExtension>`
  const FULL = `
    <situationRecordCreationTime>2026-04-01T00:00:00+02:00</situationRecordCreationTime>
    <validity><validityStatus>definedByValidityTimeSpec</validityStatus><validityTimeSpecification><overallStartTime>2026-06-01T00:00:00+02:00</overallStartTime><overallEndTime>2026-07-01T00:00:00+02:00</overallEndTime></validityTimeSpecification></validity>
    <generalPublicComment><comment><values><value lang="DE">Erneuerung der Fahrbahn</value></values></comment><commentExtension><commentExtended><commentType2>roadworksName</commentType2></commentExtended></commentExtension></generalPublicComment>
    <groupOfLocations xsi:type="Linear"><linearExtension><linearExtended><gmlLineString><posList>${LINE_C}</posList></gmlLineString></linearExtended></linearExtension></groupOfLocations>
    <roadMaintenanceType>resurfacingWork</roadMaintenanceType>`
  const doc = (extension: string) => v2Doc(v2Situation('G-1', v2Rec('G-1-W', LINE_C)).replace('\n    </situation>', `${extension}\n    </situation>`))

  it('reads the overall record like a record: validity, comment, work type and location', async () => {
    const r = await run(doc(overallXml('G-1-gesamt', FULL)))
    const o = r.situations[0]!.overall!
    expect(o).toMatchObject({ id: 'G-1-gesamt', version: '3', situationId: 'G-1', overall: true, description: 'Erneuerung der Fahrbahn', workTypes: ['resurfacingWork'] })
    expect(o.validity).toMatchObject({ status: 'definedByValidityTimeSpec', from: '2026-06-01T00:00:00+02:00', to: '2026-07-01T00:00:00+02:00', schedule: 'continuous' })
    expect(o.xmlPath).toBe("/d2LogicalModel/payloadPublication/situation[@id='G-1']/situationExtension/situationExtended/overallSituation[@id='G-1-gesamt']")
    // Its location is resolved with the axis order of the file, like the record's.
    expect(o.geometry).toEqual(r.events[0]!.geometry)
    expect(o.geometry?.type).toBe('LineString')
  })

  it('is neither a record of the file nor looked at by a check, the passability or the RTTI indicators', async () => {
    const without = await run(doc(''))
    const withOverall = await run(doc(overallXml('G-1-gesamt', FULL)))
    expect(withOverall.events.map((e) => e.id)).toEqual(['G-1-W'])
    expect(Object.keys(withOverall.recordPassability)).toEqual(['G-1-W'])
    expect(withOverall.findings).toEqual(without.findings)
    expect(withOverall.rtti!.useCases).toEqual(without.rtti!.useCases)
    expect(without.situations[0]!.overall).toBeUndefined()
  })

  it('keeps an overall record without a location, and without an id', async () => {
    const r = await run(doc(`<situationExtension><situationExtended><overallSituation xsi:type="MaintenanceWorks"><situationRecordCreationTime>2026-04-01T00:00:00+02:00</situationRecordCreationTime></overallSituation></situationExtended></situationExtension>`))
    const o = r.situations[0]!.overall!
    expect(o.overall).toBe(true)
    expect(o.geometry).toBeUndefined()
    expect(o.id).toMatch(/^\(record at line \d+\)$/)
  })
})
