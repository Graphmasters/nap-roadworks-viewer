import { describe, expect, it } from 'vitest'
import { analyseDatex, classifySituations, decodeOpenlr, normaliseFrc, RTTI_SPEC_URL, sourceFromBytes, type AnalysisResult, type RttiUseCase } from '../src/index'
import {
  LINE_A,
  V2_ALL_LANES,
  V2_MDM,
  V2_OPENLR,
  V2_URGENT,
  V3_DIRECTIONS,
  V3_RICH,
  v2Doc,
  v2Record,
  v2Situation,
  gml,
  LINE_E,
  v3Doc,
  v3Lrp,
  v3Record,
  v3Situation,
  LINE_C,
  CARRIAGEWAY_WEIGHT_IMPACT,
  V2_WEIGHT_CLOSURE,
  v2Period,
  v2Rec,
  v2ClosureRec,
  v2Impact,
  v2LaneRestriction,
  V2_LORRY_OVER_12,
} from './fixtures'

const run = (xml: string) => analyseDatex(sourceFromBytes(xml))
const rules = (r: AnalysisResult) => new Set(r.findings.map((f) => f.ruleId))
const useCase = (r: AnalysisResult, id: RttiUseCase) => r.rtti!.useCases.find((u) => u.useCase === id)!
const criterion = (r: AnalysisResult, uc: RttiUseCase, id: string) => useCase(r, uc).criteria.find((c) => c.id === id)!
const ceiling = (r: AnalysisResult, uc: RttiUseCase, id: string) => criterion(r, uc, id).ceiling
const recordsWith = (r: AnalysisResult, rule: string) => r.findings.filter((f) => f.ruleId === rule).map((f) => f.recordIds?.[0])
const line = (posList: string) => `<linearExtension><linearExtended><gmlLineString><posList>${posList}</posList></gmlLineString></linearExtended></linearExtension>`

describe('OpenLR decoding', () => {
  it('decodes v3 native and v2 extension OpenLR with line attributes', async () => {
    const v3 = await run(V3_RICH)
    const ref = v3.events.find((e) => e.id === 'R-1-W')!.openlr[0]!
    expect(ref).toMatchObject({ encoding: 'structured', kind: 'line', role: 'firstDirection', positiveOffset: 72, negativeOffset: 72 })
    expect(ref.lrps).toHaveLength(2)
    expect(ref.lrps[0]).toMatchObject({ lat: 50, lon: 7.999, frc: 'FRC3', fow: 'singleCarriageway', bearing: 90, lfrcnp: 'FRC3', dnp: 1150, last: false })
    expect(ref.lrps[1]!.last).toBe(true)

    const v2 = await run(V2_OPENLR)
    const line = v2.events.find((e) => e.id === 'H-1-R')!
    expect(line.openlr).toHaveLength(1)
    expect(line.openlr[0]).toMatchObject({ kind: 'line', role: 'firstDirection' })
    expect(line.openlr[0]!.lrps.map((p) => p.frc)).toEqual(['FRC0', 'FRC0'])
    expect(line.locationMethods).toContain('OpenLR (structured)')
    const point = v2.events.find((e) => e.id === 'H-2-R')!.openlr[0]!
    expect(point).toMatchObject({ kind: 'point', pointType: 'openlrPointAlongLine', positiveOffset: 300, sideOfRoad: 'onRoadOrUnknown' })
    expect(point.lrps).toHaveLength(2)
  })

  it('detects binary OpenLR without decoding it', async () => {
    const r = await run(V2_OPENLR)
    const e = r.events.find((x) => x.id === 'H-BIN-R')!
    expect(e.openlr).toEqual([expect.objectContaining({ encoding: 'binary', kind: 'unknown', lrps: [] })])
    expect(e.locationMethods).toContain('OpenLR (binary)')
    expect(r.rtti!.openlr).toMatchObject({ records: 10, recordsWithOpenlr: 10, structured: 9, binary: 1, lines: 8, points: 1 })
  })

  it('reports OpenLR presence for feeds without OpenLR', async () => {
    const r = await run(V2_MDM)
    expect(r.rtti!.openlr.recordsWithOpenlr).toBe(0)
    expect(r.events.every((e) => e.openlr.length === 0)).toBe(true)
  })

  it('normalises FRC spellings', () => {
    expect(normaliseFrc('frc3')).toBe('FRC3')
    expect(normaliseFrc('FRC0')).toBe('FRC0')
    expect(normaliseFrc('5')).toBe('FRC5')
    expect(normaliseFrc('motorway')).toBe('motorway')
    expect(decodeOpenlr).toBeTypeOf('function')
  })

  it('checks that LRP coordinates are WGS 84 decimal degrees', async () => {
    const r = await run(V2_OPENLR)
    expect(recordsWith(r, 'OLR-002').sort()).toEqual(['H-NULL-R', 'H-PROJ-R', 'H-PROJ-R'])
    expect(recordsWith(r, 'OLR-001')).toEqual(['H-NAN-R'])
    expect(recordsWith(r, 'OLR-003')).toEqual(['H-SWAP-R'])
    expect(recordsWith(r, 'OLR-005')).toEqual(['H-DNP-R'])
    expect(recordsWith(r, 'OLR-006').sort()).toEqual(['H-LONG-R', 'H-NOLAST-R'])
    expect(r.findings.find((f) => f.ruleId === 'OLR-006' && f.recordIds?.[0] === 'H-LONG-R')!.message).toContain('exceeds the OpenLR maximum of 15000 m')
    expect(rules(r).has('OLR-004')).toBe(false)
    // Swapped OpenLR does not flip the file's posList axis order.
    expect(r.meta.axisOrder.order).toBe('latlon')
  })

  it('does not count invalid or swapped OpenLR for location referencing', async () => {
    const r = await run(V2_OPENLR)
    const loc = criterion(r, 'plannedRoadworks', 'locationReferencing')
    expect(loc.ceiling).toBe(0)
    expect(recordsWith(r, 'RTTI-LOC-01').sort()).toEqual(['H-NAN-R', 'H-NULL-R', 'H-PROJ-R'])
    expect(loc.evidence).toContain('coordinates only 1') // H-SWAP falls back to its polyline
  })
})

describe('RTTI 5-Star indicators', () => {
  it('links the specification and explains the ceilings', async () => {
    const r = await run(V3_RICH)
    expect(r.rtti!.specUrl).toBe('https://tisa.org/rtti-5-star-rating-specification/')
    expect(RTTI_SPEC_URL).toBe(r.rtti!.specUrl)
    expect(r.rtti!.notes.join(' ')).toContain('not a TISA rating')
  })

  it('reaches 5★ on every file-assessable criterion for a complete v3 feed', async () => {
    const r = await run(V3_RICH)
    expect(r.rtti!.useCases.map((u) => u.useCase)).toEqual(['plannedRoadworks', 'plannedClosure'])
    for (const u of r.rtti!.useCases)
      for (const c of u.criteria)
        if (c.kind === 'ceiling') expect([u.useCase, c.id, c.ceiling]).toEqual([u.useCase, c.id, 5])
    expect([...rules(r)].filter((x) => /^(RTTI|OLR)/.test(x))).toEqual([])
    const kinds = Object.fromEntries(useCase(r, 'plannedRoadworks').criteria.map((c) => [c.id, c.kind]))
    expect(kinds).toMatchObject({ updateCycle: 'not-from-file', timeliness: 'not-from-file', secureApi: 'not-from-file', preAnnouncement: 'info', shortTermEvents: 'info' })
  })

  it('uses the criteria and weights of the use-case tables', async () => {
    const r = await run(V3_RICH)
    const planned = useCase(r, 'plannedRoadworks').criteria
    expect(planned.find((c) => c.id === 'linearReferencing')!.weight).toBe('critical')
    expect(planned.find((c) => c.id === 'dataFormat')!.weight).toBe('high')
    expect(planned.find((c) => c.id === 'roadType')!.weight).toBe('low')
    const closure = useCase(r, 'plannedClosure').criteria.map((c) => c.id)
    expect(closure).not.toContain('roadType')
    expect(closure).toContain('validity')
    expect(criterion(r, 'plannedClosure', 'direction').parent).toBe('linearReferencing')
  })

  it('caps a v2 MDM feed by format, direction and location referencing', async () => {
    const r = await run(V2_MDM)
    expect(ceiling(r, 'plannedRoadworks', 'dataFormat')).toBe(3)
    expect(ceiling(r, 'plannedRoadworks', 'locationReferencing')).toBe(3)
    expect(ceiling(r, 'plannedRoadworks', 'linearReferencing')).toBe(5)
    expect(ceiling(r, 'plannedRoadworks', 'direction')).toBe(2)
    expect(ceiling(r, 'plannedClosure', 'dataFormat')).toBe(3)
    // 3 significant decimals ≈ 56 m: below 100 m (4★ for roadworks), below 100 m but not 50 m (2★ for closures).
    expect(ceiling(r, 'plannedRoadworks', 'accuracy')).toBe(4)
    expect(ceiling(r, 'plannedClosure', 'accuracy')).toBe(2)
    expect(rules(r).has('RTTI-ID-01')).toBe(true) // no situationRecordVersionTime
  })

  it('classifies planned and unplanned by urgency and lead time', async () => {
    const urgent = await run(V2_URGENT)
    expect(useCase(urgent, 'unplannedRoadworks').basis).toEqual({ 'urgentRoadworks = true': 1 })
    const mdm = await run(V2_MDM)
    expect(useCase(mdm, 'plannedClosure').situationIds.sort()).toEqual(['S-1', 'S-2'])
    expect(useCase(mdm, 'plannedRoadworks').situationIds).toEqual(['S-3'])
    const late = await run(v2Doc(v2Situation('L-1', v2Record('L-1-W', line(LINE_A), '', { created: '2026-06-12T00:00:00+02:00' }))))
    expect(useCase(late, 'unplannedRoadworks').basis).toEqual({ 'created after start': 1 })
  })

  it('flags roadworks that close every lane without a closure (TISA definitions)', async () => {
    const r = await run(V2_ALL_LANES)
    expect(recordsWith(r, 'RTTI-TERM-01')).toEqual(['T-1-W'])
    expect(ceiling(r, 'plannedRoadworks', 'terminology')).toBe(2)
    expect(ceiling(r, 'plannedRoadworks', 'correctness')).toBe(0)
  })

  it('does not call alternating traffic on a reversible lane a closed direction', async () => {
    const works = (id: string, lanes: string) => run(v2Doc(v2Situation(id, v2Rec(`${id}-W`, LINE_A, { impact: v2Impact(lanes) }))))
    // `w2x`: one lane shared by both directions in turn. It keeps the direction passable, so it is roadworks.
    const alternating = await works('A-1', 'w2x')
    expect(recordsWith(alternating, 'RTTI-TERM-01')).toEqual([])
    expect(ceiling(alternating, 'plannedRoadworks', 'terminology')).toBe(5)
    // `xx2xo`: every lane of the oncoming side closed, no reversible lane.
    const closedSide = await works('A-2', 'xx2xo')
    expect(recordsWith(closedSide, 'RTTI-TERM-01')).toEqual(['A-2-W'])
    expect(ceiling(closedSide, 'plannedRoadworks', 'terminology')).toBe(2)
  })

  it('measures outdated records against publicationTime', async () => {
    const ended = (to: string) =>
      run(v2Doc(v2Situation('O-1', v2Record('O-1-W', line(LINE_A), '', { from: '2026-04-10T00:00:00+02:00', to, created: '2026-04-01T00:00:00+02:00' }))))
    expect(ceiling(await ended('2026-05-31T22:00:00+02:00'), 'plannedRoadworks', 'outdated')).toBe(5) // 12 h
    expect(ceiling(await ended('2026-05-22T10:00:00+02:00'), 'plannedRoadworks', 'outdated')).toBe(3) // 10 days
    expect(ceiling(await ended('2026-04-22T10:00:00+02:00'), 'plannedRoadworks', 'outdated')).toBe(0) // 40 days
  })

  it('treats validity and vehicle classes as feed capabilities', async () => {
    const mdm = await run(V2_MDM)
    expect(ceiling(mdm, 'plannedRoadworks', 'validity')).toBe(2)
    expect(ceiling(mdm, 'plannedRoadworks', 'vehicleClassification')).toBe(2)
    const noEnd = await run(v2Doc(v2Situation('V-1', v2Record('V-1-W', line(LINE_A), '', { to: '' }))))
    expect(recordsWith(noEnd, 'RTTI-VAL-01')).toEqual(['V-1-W'])
    expect(ceiling(noEnd, 'plannedRoadworks', 'validity')).toBe(0)
  })

  it('flags a closure that is only implied by lane status, and does not take a weight limit for a closure management type', async () => {
    // L closes all lanes by its lane status; W only limits the weight for the whole carriageway. W is no
    // closure, so the situation has no closure published with a closure management type.
    const weightOnly = await run(
      v2Doc(v2Situation('Q-1', v2Rec('Q-1-L', LINE_C, { impact: v2Impact('x2x') }), v2Rec('Q-1-W', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT }))),
    )
    expect(weightOnly.events.map((e) => [e.id, e.type, e.typeBasis])).toEqual([
      ['Q-1-L', 'fullClosure', 'laneStatus'],
      ['Q-1-W', 'restriction', 'weightLimit'],
    ])
    expect(recordsWith(weightOnly, 'RTTI-SPEC-01')).toEqual(['Q-1-L'])
    expect(weightOnly.findings.find((f) => f.ruleId === 'RTTI-SPEC-01')!.message).toContain('only implied by lane status')

    // A closure management type in the same situation is the encoding the profile asks for.
    const withType = await run(v2Doc(v2Situation('Q-2', v2Rec('Q-2-L', LINE_C, { impact: v2Impact('x2x') }), v2ClosureRec('Q-2-C', LINE_C))))
    expect(recordsWith(withType, 'RTTI-SPEC-01')).toEqual([])

    // One situation with a closure management type and one with lane status only: two encodings.
    const twoWays = await run(v2Doc(v2Situation('Q-3', v2ClosureRec('Q-3-C', LINE_C)), v2Situation('Q-4', v2Rec('Q-4-L', LINE_C, { impact: v2Impact('x2x') }))))
    expect(twoWays.findings.find((f) => f.ruleId === 'RTTI-SPEC-02')!.message).toBe('Closures are encoded in two ways: 1 with a closure management type, 1 only through lane status.')
  })

  it('counts closed lanes with a stated passage (DQ-RW-003) as an internal contradiction only', async () => {
    const pair = (id: string, impact: string) => run(v2Doc(v2Situation(id, v2Rec(`${id}-W`, LINE_C, { impact }), v2ClosureRec(`${id}-C`, LINE_C, { cause: `${id}-W` }))))
    const clean = await pair('R-0', v2Impact('x2x'))
    const bad = await pair('R-1', v2Impact('x2x', v2LaneRestriction('allLanesCompleteCarriageway', '3.5'), '3.5'))
    expect(clean.passability).toEqual([])
    expect(bad.passability.map((f) => f.ruleId)).toEqual(['DQ-RW-003'])
    expect(bad.rtti!.recordUseCase).toEqual({ 'R-1-W': 'plannedClosure', 'R-1-C': 'plannedClosure' })

    // Both records contradict themselves, so no record is free of contradictions.
    expect(ceiling(clean, 'plannedClosure', 'correctness')).toBe(5)
    expect(ceiling(bad, 'plannedClosure', 'correctness')).toBeLessThan(5)
    expect(criterion(bad, 'plannedClosure', 'correctness').ruleIds).toContain('DQ-RW-003')
    for (const id of ['R-1-W', 'R-1-C']) {
      const n = bad.rtti!.recordNotes[id]!.filter((x) => x.criterion === 'correctness')
      expect(n.map((x) => [x.text.startsWith('Internal contradiction (DQ-RW-003)'), x.ruleIds])).toEqual([[true, ['DQ-RW-003']]])
    }
    // It does not conflict with the TISA definitions of roadworks and closures: terminology stays as it was.
    expect(ceiling(bad, 'plannedClosure', 'terminology')).toBe(ceiling(clean, 'plannedClosure', 'terminology'))
    expect(criterion(bad, 'plannedClosure', 'terminology').ruleIds).not.toContain('DQ-RW-003')
    expect(bad.rtti!.recordNotes['R-1-C']!.some((x) => x.criterion === 'terminology')).toBe(false)
  })

  // Pin: the vehicle-scope and validity rework must not move any RTTI score.
  it('scores validity and vehicle classes as before the vehicle-scope and validity rework', async () => {
    // V3_RICH: recurring periods and a forVehiclesWithCharacteristicsOf selector give 5★.
    const rich = await run(V3_RICH)
    expect(ceiling(rich, 'plannedRoadworks', 'validity')).toBe(5)
    expect(ceiling(rich, 'plannedClosure', 'validity')).toBe(5)
    expect(ceiling(rich, 'plannedRoadworks', 'vehicleClassification')).toBe(5)

    // A weight limit of the German roadworks profiles is not a vehicle classification, on works or on a closure.
    const weight = await run(v2Doc(v2Situation('W-0', v2Rec('W-0-W', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT }))))
    // On a record that reports no closure the weight limit makes a restriction, but no closure: the
    // situation stays a roadworks situation for RTTI.
    expect(weight.events[0]).toMatchObject({ type: 'restriction', typeBasis: 'weightLimit' })
    expect(weight.events[0]!.vehicleScope?.limited).toBe(true)
    expect(classifySituations(weight.situations, weight.events)).toMatchObject([{ useCase: 'plannedRoadworks' }])
    expect(ceiling(weight, 'plannedRoadworks', 'vehicleClassification')).toBe(2)
    expect(ceiling(weight, 'plannedRoadworks', 'validity')).toBe(2)
    // V2_WEIGHT_CLOSURE is a restriction now; RTTI checks still rate it as a closure.
    const weightClosure = await run(V2_WEIGHT_CLOSURE)
    expect(weightClosure.events[0]!.type).toBe('restriction')
    expect(ceiling(weightClosure, 'plannedClosure', 'validity')).toBe(2)

    // A validPeriod that only repeats the overall window still shows the schedule capability.
    const redundant = await run(
      v2Doc(
        v2Situation(
          'W-1',
          v2Rec('W-1-W', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT, periods: v2Period('2026-06-10T00:00:00+02:00', '2026-06-20T00:00:00+02:00', '<recurringDayWeekMonthPeriod/>') }),
        ),
      ),
    )
    expect(redundant.events[0]!.validity.schedule).toBe('continuous')
    expect(ceiling(redundant, 'plannedRoadworks', 'validity')).toBe(5)
    expect(ceiling(redundant, 'plannedRoadworks', 'vehicleClassification')).toBe(2)

    // Vehicles involved (vehicleCharacteristics) count as a vehicle classification, as before.
    const involved = await run(v2Doc(v2Situation('W-2', v2Rec('W-2-W', LINE_C, { after: '<vehicleCharacteristics><vehicleType>lorry</vehicleType></vehicleCharacteristics>' }))))
    expect(involved.rtti!.recordUseCase['W-2-W']).toBe('plannedRoadworks')
    expect(involved.events[0]!.vehicleScope?.sources).toEqual(['vehicleCharacteristics'])
    expect(ceiling(involved, 'plannedRoadworks', 'vehicleClassification')).toBe(5)

    // A selector with content the viewer does not read: the old code counted any text leaf, so 5★ stays.
    const unread = await run(
      v2Doc(
        v2Situation(
          'W-3',
          v2Rec('W-3-W', LINE_C, { after: '<forVehiclesWithCharacteristicsOf><emissions><emissionClassificationEuro>euro5</emissionClassificationEuro></emissions></forVehiclesWithCharacteristicsOf>' }),
        ),
      ),
    )
    expect(unread.rtti!.recordUseCase['W-3-W']).toBe('plannedRoadworks')
    expect(unread.events[0]!.vehicleScope?.summary).toEqual(['criteria not interpreted'])
    expect(ceiling(unread, 'plannedRoadworks', 'vehicleClassification')).toBe(5)
  })

  it('explains per record which criteria it holds down and why', async () => {
    const mdm = await run(V2_MDM)
    const notes = (id: string) => mdm.rtti!.recordNotes[id] ?? []
    // S-2-C is a closure whose cause is only a no-stopping restriction (DQ-RW-001).
    const s2 = notes('S-2-C').filter((n) => n.criterion === 'correctness')
    expect(s2.some((n) => n.text.startsWith('Internal contradiction (DQ-RW-001)'))).toBe(true)
    expect(notes('S-2-C').find((n) => n.criterion === 'terminology')!.ruleIds).toEqual(['DQ-RW-001'])
    expect(notes('S-3-W').find((n) => n.criterion === 'direction')).toMatchObject({ level: 2, weight: 'critical' })
    expect(notes('S-3-W').find((n) => n.criterion === 'accuracy')!.text).toContain('3 significant decimal')
    expect(mdm.rtti!.recordUseCase['S-3-W']).toBe('plannedRoadworks')

    const rich = await run(V3_RICH)
    expect(rich.rtti!.recordNotes).toEqual({})

    const zero = await run(v2Doc(v2Situation('Z-2', v2Record('Z-2-W', line('53.728949 10.260071 53.728949 10.260071')))))
    expect(zero.rtti!.recordNotes['Z-2-W']!.find((n) => n.criterion === 'linearReferencing')).toMatchObject({ level: 0, text: expect.stringContaining('zero length') })
  })

  it('records why a record is not rated', async () => {
    const r = await run(v2Doc(v2Situation('N-1', v2Record('N-1-W', line(LINE_A), '', { type: 'AbnormalTraffic' }))))
    expect(r.rtti!.recordUseCase['N-1-W']).toBeUndefined()
    expect(r.rtti!.notRated['N-1-W']).toContain('not roadworks or a closure')
  })

  it('survives structured cloning (worker boundary)', async () => {
    const r = await run(V3_DIRECTIONS)
    expect(JSON.parse(JSON.stringify(r.rtti))).toEqual(r.rtti)
    expect(structuredClone(r.events.map((e) => e.openlr))).toEqual(r.events.map((e) => e.openlr))
  })
})

// RTTI indicators treat a restriction (a closure for vehicles with certain characteristics) as a
// closure: it is a roadClosed record. A lane restriction does not change the RTTI scope.
describe('RTTI indicators for restrictions and lane restrictions', () => {
  /** One situation with one closure record; `from` before the creation time (2026-04-01) makes it unplanned. */
  const closure = (o: { vehicles?: string; impact?: string; from?: string } = {}) => run(v2Doc(v2Situation('X-1', v2ClosureRec('X-1-C', LINE_C, o))))
  const WEIGHT = v2Impact(undefined, v2LaneRestriction('allLanesCompleteCarriageway', '12000.0'))
  const UNPLANNED = '2026-03-01T00:00:00+01:00'

  it('puts a situation whose only closure is a restriction into a closure use case', async () => {
    for (const [from, uc] of [[undefined, 'plannedClosure'], [UNPLANNED, 'unplannedClosure']] as const) {
      for (const o of [{ vehicles: V2_LORRY_OVER_12 }, { impact: WEIGHT }]) {
        const r = await closure({ ...o, from })
        expect(r.events[0]!.type).toBe('restriction')
        expect(classifySituations(r.situations, r.events)).toEqual([expect.objectContaining({ situationId: 'X-1', useCase: uc })])
        expect(r.rtti!.recordUseCase['X-1-C']).toBe(uc)
      }
    }
  })

  it('rates a restriction like the same closure without the vehicle limit', async () => {
    for (const from of [undefined, UNPLANNED]) {
      const control = await closure({ from })
      expect(control.events[0]!.type).toBe('fullClosure')

      // A weight limit is not a vehicle classification: every criterion and note stays the same.
      const weight = await closure({ impact: WEIGHT, from })
      expect(weight.events[0]!.type).toBe('restriction')
      expect(weight.passability).toEqual([])
      expect(weight.rtti!.useCases).toEqual(control.rtti!.useCases)
      expect(weight.rtti!.recordUseCase).toEqual(control.rtti!.recordUseCase)
      expect(weight.rtti!.recordNotes).toEqual(control.rtti!.recordNotes)

      // A vehicle selector is a vehicle classification, so only that criterion may differ. Only the
      // unplanned closure use case has it.
      const named = await closure({ vehicles: V2_LORRY_OVER_12, from })
      expect(named.events[0]!.type).toBe('restriction')
      const withoutVehicles = (r: AnalysisResult) => r.rtti!.useCases.map((u) => ({ ...u, criteria: u.criteria.filter((c) => c.id !== 'vehicleClassification') }))
      expect(withoutVehicles(named)).toEqual(withoutVehicles(control))
      expect(named.rtti!.recordUseCase).toEqual(control.rtti!.recordUseCase)
      if (from) {
        expect(ceiling(control, 'unplannedClosure', 'vehicleClassification')).toBe(2)
        expect(ceiling(named, 'unplannedClosure', 'vehicleClassification')).toBe(5)
      } else expect(named.rtti!.useCases).toEqual(control.rtti!.useCases)
    }
  })

  it('does not change the RTTI scope for a lane restriction', async () => {
    const lane1 = v2Impact(undefined, v2LaneRestriction('lane1', '3.5'))
    // A works record stays roadworks.
    const works = await run(v2Doc(v2Situation('X-2', v2Rec('X-2-W', LINE_C, { impact: lane1 }))))
    const worksControl = await run(v2Doc(v2Situation('X-2', v2Rec('X-2-W', LINE_C))))
    expect(works.events[0]!.type).toBe('laneRestriction')
    expect(works.rtti!.recordUseCase).toEqual(worksControl.rtti!.recordUseCase)
    expect(works.rtti!.recordUseCase['X-2-W']).toBe('plannedRoadworks')
    expect(classifySituations(works.situations, works.events)).toEqual(classifySituations(worksControl.situations, worksControl.events))

    // Another record type stays out of scope, for the same reason.
    const other = await run(v2Doc(v2Situation('X-3', v2Rec('X-3-A', LINE_C, { type: 'AbnormalTraffic', impact: lane1 }))))
    const otherControl = await run(v2Doc(v2Situation('X-3', v2Rec('X-3-A', LINE_C, { type: 'AbnormalTraffic' }))))
    expect(other.events[0]!.type).toBe('laneRestriction')
    expect(other.rtti!.recordUseCase['X-3-A']).toBeUndefined()
    expect(other.rtti!.notRated).toEqual(otherControl.rtti!.notRated)
    expect(classifySituations(other.situations, other.events)).toEqual(classifySituations(otherControl.situations, otherControl.events))
  })
})

describe('RTTI direction sub-criterion', () => {
  it('needs a polyline and an unambiguous traffic direction along it', async () => {
    const r = await run(V3_DIRECTIONS)
    const dir = criterion(r, 'plannedRoadworks', 'direction')
    expect(dir.ceiling).toBe(2)
    expect(Object.fromEntries(dir.distribution!.map((d) => [d.label, d.count]))).toEqual({ unambiguous: 4, ambiguous: 3, contradiction: 1, 'no polyline': 1 })
    // Contradictions and ambiguous records are listed before records without a polyline.
    expect(dir.recordIds![0]).toBe('D-FAR-R')
    expect(dir.recordIds!.at(-1)).toBe('D-POINT-R')
  })

  it('resolves forward, backward and short polylines through OpenLR offsets', async () => {
    const r = await run(V3_DIRECTIONS)
    const limiting = new Set(criterion(r, 'plannedRoadworks', 'direction').recordIds)
    for (const ok of ['D-FWD-R', 'D-BWD-R', 'D-SHORT-R', 'D-REL-LS-R']) expect(limiting.has(ok)).toBe(false)
  })

  it('reports contradictions, ambiguity and disagreeing references', async () => {
    const r = await run(V3_DIRECTIONS)
    expect(recordsWith(r, 'RTTI-DIR-02')).toEqual(['D-FAR-R'])
    expect(recordsWith(r, 'RTTI-DIR-01').sort()).toEqual(['D-ALERTC-R', 'D-REL-CODE-R'])
    expect(recordsWith(r, 'RTTI-DIR-03')).toEqual(['D-DISAGREE-R'])
    expect(recordsWith(r, 'RTTI-LIN-01')).toEqual(['D-POINT-R'])
    const alertc = r.findings.find((f) => f.ruleId === 'RTTI-DIR-01' && f.recordIds?.[0] === 'D-ALERTC-R')!
    expect(alertc.explanation).toContain('ALERT-C direction is relative to the location table')
    const code = r.findings.find((f) => f.ruleId === 'RTTI-DIR-01' && f.recordIds?.[0] === 'D-REL-CODE-R')!
    expect(code.explanation).toContain('LinearElementByCode')
    expect(code.explanation).toContain(RTTI_SPEC_URL)
  })

  it('names a zero-length gmlLineString instead of reporting a missing polyline', async () => {
    const r = await run(
      v2Doc(
        v2Situation(
          'Z-1',
          v2Record(
            'Z-1-W',
            `<supplementaryPositionalDescription><affectedCarriagewayAndLanes><carriageway>mainCarriageway</carriageway><lengthAffected>0.0</lengthAffected></affectedCarriagewayAndLanes></supplementaryPositionalDescription>${line('53.728949 10.260071 53.728949 10.260071')}`,
          ),
        ),
      ),
    )
    // Drawn as a point: a zero-length line renders as nothing on the map.
    expect(r.events[0]).toMatchObject({ geometry: { type: 'Point', coordinates: [10.260071, 53.728949] }, geometryConfidence: 'approximate', zeroLengthLine: [53.728949, 10.260071], lengthAffected: 0 })
    expect(r.events[0]!.geometryNote).toContain('zero length')
    const f = r.findings.find((x) => x.ruleId === 'RTTI-LIN-01')!
    expect(f.recordIds).toEqual(['Z-1-W'])
    expect(f.message).toContain('zero length')
    expect(f.explanation).toContain('53.728949 10.260071')
    expect(criterion(r, 'plannedRoadworks', 'linearReferencing').distribution).toEqual([{ label: 'gmlLineString of zero length', count: 1 }])
    expect(ceiling(r, 'plannedRoadworks', 'linearReferencing')).toBe(0)
  })

  it('counts a polyline in another projected CRS but does not check its direction', async () => {
    const other = `<linearExtension><linearExtended><gmlLineString srsName="EPSG:31467"><posList>328036.75 7104847.08 328093.1 7104801.7 328131.3 7104772</posList></gmlLineString></linearExtended></linearExtension>`
    const r = await run(v2Doc(v2Situation('P-1', v2Record('P-1-W', other))))
    expect(recordsWith(r, 'RTTI-LIN-03')).toEqual(['P-1-W'])
    expect(rules(r).has('RTTI-LIN-01')).toBe(false)
    expect(ceiling(r, 'plannedRoadworks', 'linearReferencing')).toBe(5)
    expect(criterion(r, 'plannedRoadworks', 'direction').distribution).toEqual([{ label: 'not checked (not WGS 84)', count: 1 }])
    expect(ceiling(r, 'plannedRoadworks', 'direction')).toBe(5)
    // Projected metres say nothing about the resolution in degrees.
    expect(r.events[0]!.coordinateDecimals).toBeUndefined()
  })

  it('reprojects an ETRS89 / UTM 32N polyline to WGS 84, draws it and checks its direction', async () => {
    // Synthetic: 500 km easting on the 9° E meridian at 45° N, then 1 km and 2 km further east.
    const utm = `<linearExtension><linearExtended><gmlLineString><srsName>ETRS89 EPSG 25832</srsName><posList>500000 4982950.4 501000 4982950.4 502000 4982950.4</posList></gmlLineString></linearExtended></linearExtension>`
    const r = await run(v2Doc(v2Situation('U-1', v2Record('U-1-W', utm))))
    const ev = r.events[0]!
    expect(ev.geometrySource).toBe('gmlLineString')
    expect(ev.geometryConfidence).toBe('direct')
    const coords = (ev.geometry as { coordinates: number[][] }).coordinates
    expect(coords).toHaveLength(3)
    expect(coords[0]![1]).toBeCloseTo(45, 6)
    expect(coords[0]![0]).toBeCloseTo(9, 9)
    expect(coords[2]![0]!).toBeGreaterThan(coords[0]![0]!)
    expect(ev.warnings.some((w) => w.includes('outside the WGS 84 range'))).toBe(false)
    expect(rules(r).has('RTTI-LIN-03')).toBe(false)
    expect(criterion(r, 'plannedRoadworks', 'linearReferencing').distribution).toEqual([{ label: 'gmlLineString', count: 1 }])
    expect(criterion(r, 'plannedRoadworks', 'direction').distribution).not.toEqual([{ label: 'not checked (not WGS 84)', count: 1 }])
  })

  it('reprojects a polyline with srsName="25833" (UTM 33N, central meridian 15° E) to WGS 84', async () => {
    // Synthetic: the same northing as the 9° E test, on the 15° E meridian of zone 33.
    const utm = `<linearExtension><linearExtended><gmlLineString srsName="25833"><posList>500000 4982950.4 501000 4982950.4</posList></gmlLineString></linearExtended></linearExtension>`
    const r = await run(v2Doc(v2Situation('U-2', v2Record('U-2-W', utm))))
    const ev = r.events[0]!
    expect(ev.geometrySource).toBe('gmlLineString')
    const coords = (ev.geometry as { coordinates: number[][] }).coordinates
    expect(coords[0]![1]!).toBeCloseTo(45, 6)
    expect(coords[0]![0]!).toBeCloseTo(15, 9)
    expect(rules(r).has('RTTI-LIN-03')).toBe(false)
  })

  it('counts a structured OpenLR line as a polyline unless its points are invalid or over 15 km apart', async () => {
    const r = await run(V2_OPENLR)
    const lin = criterion(r, 'plannedRoadworks', 'linearReferencing')
    expect(Object.fromEntries(lin.distribution!.map((d) => [d.label, d.count]))).toEqual({ gmlLineString: 2, 'OpenLR line': 3, 'no polyline': 5 })
    expect(recordsWith(r, 'RTTI-LIN-01').sort()).toEqual(['H-2-R', 'H-LONG-R', 'H-NAN-R', 'H-NULL-R', 'H-PROJ-R'])
    const long = r.findings.find((f) => f.ruleId === 'RTTI-LIN-01' && f.recordIds?.[0] === 'H-LONG-R')!
    expect(long.explanation).toContain('more than the OpenLR maximum of 15000 m')
  })

  it('takes the direction of an OpenLR-only line from its direction section', async () => {
    const r = await run(V2_OPENLR)
    const dir = criterion(r, 'plannedRoadworks', 'direction')
    expect(Object.fromEntries(dir.distribution!.map((d) => [d.label, d.count]))).toEqual({ unambiguous: 3, ambiguous: 2, 'no polyline': 5 })
    const limiting = new Set(dir.recordIds)
    for (const ok of ['H-1-R', 'H-DNP-R', 'H-NOLAST-R']) expect(limiting.has(ok)).toBe(false)
    expect(recordsWith(r, 'RTTI-DIR-01').sort()).toEqual(['H-BIN-R', 'H-SWAP-R'])
  })

  it('reads OpenLR firstDirection plus oppositeDirection as both directions', async () => {
    const both = `<loc:openlrLinear><loc:firstDirection>${v3Lrp(50, 7.999, 1150)}${v3Lrp(50, 8.015, undefined, true)}</loc:firstDirection><loc:oppositeDirection>${v3Lrp(50, 8.015, 1150)}${v3Lrp(50, 7.999, undefined, true)}</loc:oppositeDirection></loc:openlrLinear>`
    const alertCBoth = `<loc:alertCLinear xsi:type="loc:AlertCMethod4Linear"><loc:alertCDirection><loc:alertCDirectionCoded>positive</loc:alertCDirectionCoded><loc:alertCAffectedDirection>both</loc:alertCAffectedDirection></loc:alertCDirection></loc:alertCLinear>`
    const r = await run(v3Doc(v3Situation('B-1', v3Record('B-1-R', gml(LINE_E) + both + alertCBoth))))
    expect(criterion(r, 'plannedRoadworks', 'direction').distribution).toEqual([{ label: 'unambiguous', count: 1 }])
    expect(rules(r).has('RTTI-DIR-03')).toBe(false)
  })
})
