// DATEX II v3 records: the managedCause link, the lane counts of the impact, alternating traffic and
// contraflow under the road-closure terminology check, and gmlMultiPolygon areas. The documents are
// synthetic.

import { describe, expect, it } from 'vitest'
import { analyseDatex, sourceFromBytes, type AnalysisResult } from '../src/index'
import { LINE_E, gml, v2Doc, v2Impact, v2Rec, v2Situation, v3Doc, v3Record, v3Situation, LINE_C } from './fixtures'

const run = (xml: string) => analyseDatex(sourceFromBytes(xml))
const event = (r: AnalysisResult, id: string) => r.events.find((e) => e.id === id)!
const recordsWith = (r: AnalysisResult, rule: string) => r.findings.filter((f) => f.ruleId === rule).map((f) => f.recordIds?.[0])

const managedCause = (id: string) =>
  `<sit:cause><sit:managedCause><sit:objectReference id="${id}" version="1" targetClass="sit:SituationRecord"/></sit:managedCause></sit:cause>`
const impact = (restricted?: number, operational?: number, original?: number) =>
  `<sit:impact>${restricted !== undefined ? `<sit:numberOfLanesRestricted>${restricted}</sit:numberOfLanesRestricted>` : ''}${
    operational !== undefined ? `<sit:numberOfOperationalLanes>${operational}</sit:numberOfOperationalLanes>` : ''
  }${original !== undefined ? `<sit:originalNumberOfLanes>${original}</sit:originalNumberOfLanes>` : ''}</sit:impact>`
const management = (type: string) =>
  `<sit:complianceOption>mandatory</sit:complianceOption><sit:roadOrCarriagewayOrLaneManagementType>${type}</sit:roadOrCarriagewayOrLaneManagementType>`
const works = (id: string, before = '') => v3Record(id, gml(LINE_E), { before, after: `<sit:roadMaintenanceType>roadworks</sit:roadMaintenanceType>` })
const derived = (id: string, cause: string, type: string) =>
  v3Record(id, gml(LINE_E), { type: 'RoadOrCarriagewayOrLaneManagement', before: managedCause(cause), after: management(type) })

describe('v3 managedCause', () => {
  it('reads the cause record id from the objectReference of managedCause', async () => {
    const r = await run(v3Doc(v3Situation('C-1', works('C-1-W'), derived('C-1-L', 'C-1-W', 'laneClosures'))))
    expect(event(r, 'C-1-L').causeRecordIds).toEqual(['C-1-W'])
    // The link resolves, so neither "no managedCause link" nor "cause not in the file" is reported.
    expect(recordsWith(r, 'MDM-H02')).not.toContain('C-1-L')
    expect(recordsWith(r, 'REF-001')).toEqual([])
  })

  it('reports a v3 cause that is not in the file', async () => {
    const r = await run(v3Doc(v3Situation('C-2', derived('C-2-L', 'C-2-X', 'laneClosures'))))
    expect(event(r, 'C-2-L').causeRecordIds).toEqual(['C-2-X'])
    expect(recordsWith(r, 'REF-001')).toEqual(['C-2-L'])
  })
})

describe('v3 lane counts of the impact', () => {
  it('reads no operational lane as a closure implied by the impact', async () => {
    const r = await run(v3Doc(v3Situation('I-1', works('I-1-W', impact(2, 0, 2)))))
    expect(event(r, 'I-1-W')).toMatchObject({ type: 'fullClosure', typeBasis: 'laneImpact' })
    expect(r.recordPassability['I-1-W']).toMatchObject({ classification: 'closed', routingAction: 'manual_review' })
    // A closure that only the impact implies is a deviation from the reference profile, as one implied by lane status is.
    const spec = r.findings.find((f) => f.ruleId === 'RTTI-SPEC-01' && f.recordIds?.[0] === 'I-1-W')
    expect(spec?.explanation).toContain('implied by the lane counts of the impact')
  })

  it('reads fewer operational lanes than the road has as a partial closure', async () => {
    const r = await run(v3Doc(v3Situation('I-2', works('I-2-W', impact(1, 1, 2)))))
    expect(event(r, 'I-2-W')).toMatchObject({ type: 'partialClosure', typeBasis: 'laneImpact' })
    expect(r.recordPassability['I-2-W']).toMatchObject({ classification: 'restricted', routingAction: 'do_not_block' })
    expect(r.recordPassability['I-2-W']!.reasons.join(' ')).toContain('numberOfOperationalLanes 1, originalNumberOfLanes 2')
  })

  it('reads every lane operational and none restricted as passable', async () => {
    const r = await run(v3Doc(v3Situation('I-3', works('I-3-W', impact(0, 2, 2)))))
    expect(event(r, 'I-3-W')).toMatchObject({ type: 'roadworks', typeBasis: 'recordType' })
    expect(r.recordPassability['I-3-W']).toMatchObject({ classification: 'passable', routingAction: 'do_not_block' })
  })

  it('does not read restricted lanes alone as a closure', async () => {
    // A restricted lane may only be narrowed; without an operational count nothing says it is closed.
    const r = await run(v3Doc(v3Situation('I-4', works('I-4-W', impact(1, undefined, 2)), works('I-5-W', impact(1, 2, 2)))))
    expect(event(r, 'I-4-W')).toMatchObject({ type: 'roadworks', typeBasis: 'recordType' })
    expect(event(r, 'I-5-W')).toMatchObject({ type: 'roadworks', typeBasis: 'recordType' })
    expect(r.recordPassability['I-4-W']!.classification).toBe('unknown')
    expect(r.recordPassability['I-5-W']!.classification).toBe('unknown')
  })

  it('keeps lane status ahead of the impact', async () => {
    // v2Impact writes one restricted lane of two; the lane status keeps both open.
    const r = await run(v2Doc(v2Situation('I-6', v2Rec('I-6-W', LINE_C, { impact: v2Impact('2oo').replace('</originalNumberOfLanes>', '</originalNumberOfLanes><numberOfOperationalLanes>0</numberOfOperationalLanes>') }))))
    expect(event(r, 'I-6-W').typeBasis).not.toBe('laneImpact')
  })
})

describe('road closure terminology (RTTI-TERM-01) with alternating traffic and contraflow', () => {
  it('does not warn when an operational lane is left, although every original lane is restricted', async () => {
    // Alternating one-lane traffic: the direction's own lane is closed, the shared lane stays operational.
    const r = await run(v3Doc(v3Situation('T-1', works('T-1-W', impact(1, 1, 1)))))
    expect(recordsWith(r, 'RTTI-TERM-01')).toEqual([])
  })

  it('does not warn when a linked record reports alternating traffic or contraflow', async () => {
    const r = await run(
      v3Doc(
        v3Situation('T-2', works('T-2-W', impact(1, undefined, 1)), derived('T-2-A', 'T-2-W', 'singleAlternateLineTraffic')),
        v3Situation('T-3', works('T-3-W', impact(2, undefined, 2)), derived('T-3-C', 'T-3-W', 'contraflow')),
      ),
    )
    expect(recordsWith(r, 'RTTI-TERM-01')).toEqual([])
  })

  it('still warns when every lane is restricted and nothing keeps one open', async () => {
    const r = await run(v3Doc(v3Situation('T-4', works('T-4-W', impact(1, undefined, 1)), derived('T-4-S', 'T-4-W', 'narrowLanes'))))
    expect(recordsWith(r, 'RTTI-TERM-01')).toEqual(['T-4-W'])
  })
})

describe('laneUsage without laneNumber (RTTI-SPEC-01)', () => {
  const laneOf = (inner: string) =>
    `<loc:supplementaryPositionalDescription><loc:carriageway><loc:carriageway>mainCarriageway</loc:carriageway><loc:lane>${inner}</loc:lane></loc:carriageway></loc:supplementaryPositionalDescription>`
  const lanesRecord = (id: string, inner: string) => v3Record(id, laneOf(inner) + gml(LINE_E), { after: `<sit:roadMaintenanceType>roadworks</sit:roadMaintenanceType>` })
  const spec = (r: AnalysisResult, id: string) => r.findings.filter((f) => f.ruleId === 'RTTI-SPEC-01' && f.recordIds?.[0] === id).map((f) => f.explanation ?? '').join(' ')

  it('accepts the hard shoulder without a lane number', async () => {
    const r = await run(v3Doc(v3Situation('U-1', lanesRecord('U-1-W', '<loc:laneUsage>hardShoulder</loc:laneUsage>'))))
    expect(event(r, 'U-1-W').laneDetail).toMatchObject({ laneUsages: ['hardShoulder'], laneUsageWithoutNumber: false })
    expect(spec(r, 'U-1-W')).not.toContain('laneUsage without laneNumber')
  })

  it('still reports another lane usage without a lane number', async () => {
    const r = await run(v3Doc(v3Situation('U-2', lanesRecord('U-2-W', '<loc:laneUsage>busLane</loc:laneUsage>'))))
    expect(event(r, 'U-2-W').laneDetail.laneUsageWithoutNumber).toBe(true)
    expect(spec(r, 'U-2-W')).toContain('laneUsage without laneNumber')
  })
})

describe('v3 gmlMultiPolygon areas', () => {
  const polygon = (exterior: string, interior?: string, srs = 'EPSG:4326') =>
    `<loc:gmlPolygon><loc:exterior srsName="${srs}"><loc:posList>${exterior}</loc:posList></loc:exterior>${
      interior ? `<loc:interior srsName="${srs}"><loc:posList>${interior}</loc:posList></loc:interior>` : ''
    }</loc:gmlPolygon>`
  const area = (...polygons: string[]) => `<loc:gmlMultiPolygon>${polygons.join('')}</loc:gmlMultiPolygon>`
  const reroute = (id: string, location: string) =>
    v3Record(id, location, {
      type: 'ReroutingManagement',
      locType: 'AreaLocation',
      after: `<sit:complianceOption>advisory</sit:complianceOption><sit:reroutingManagementType>followDiversionSigns</sit:reroutingManagementType>`,
    })
  const SQUARE = '50.0 8.0 50.0 8.01 50.01 8.01 50.01 8.0 50.0 8.0'

  it('draws a gmlPolygon as a polygon, read lat lon, with its interior ring', async () => {
    const r = await run(v3Doc(v3Situation('P-1', reroute('P-1-R', area(polygon(SQUARE, '50.002 8.002 50.002 8.004 50.004 8.004 50.002 8.002'))))))
    const e = event(r, 'P-1-R')
    expect(e).toMatchObject({ geometrySource: 'gmlPolygon', geometryConfidence: 'direct', locationMethods: ['gmlMultiPolygon'] })
    expect(e.geometry).toEqual({
      type: 'Polygon',
      coordinates: [
        [[8, 50], [8.01, 50], [8.01, 50.01], [8, 50.01], [8, 50]],
        [[8.002, 50.002], [8.004, 50.002], [8.004, 50.004], [8.002, 50.002]],
      ],
    })
    expect(recordsWith(r, 'LOC-001')).toEqual([])
  })

  it('draws several gmlPolygons as a multipolygon and closes an open ring', async () => {
    const r = await run(v3Doc(v3Situation('P-2', reroute('P-2-R', area(polygon(SQUARE), polygon('50.1 8.1 50.1 8.11 50.11 8.11'))))))
    const e = event(r, 'P-2-R')
    expect(e.geometry?.type).toBe('MultiPolygon')
    const second = (e.geometry as { coordinates: number[][][][] }).coordinates[1]![0]!
    expect(second[0]).toEqual(second[second.length - 1])
    expect(e.warnings.join(' ')).toContain('not closed')
  })

  it('reprojects a ring in ETRS89 / UTM and drops one with fewer than three positions', async () => {
    // 500000 E / 5540000 N in zone 32 lies near 50.0 N, 9.0 E.
    const utm = '500000 5540000 501000 5540000 501000 5541000 500000 5541000 500000 5540000'
    const r = await run(v3Doc(v3Situation('P-3', reroute('P-3-R', area(polygon(utm, undefined, 'EPSG:25832'))), reroute('P-4-R', area(polygon('50.0 8.0 50.0 8.01 50.0 8.0'))))))
    const p3 = event(r, 'P-3-R')
    expect(p3.geometrySource).toBe('gmlPolygon')
    const [lon, lat] = (p3.geometry as { coordinates: number[][][] }).coordinates[0]![0]!
    expect(lon).toBeCloseTo(9.0, 1)
    expect(lat).toBeCloseTo(50.0, 1)
    expect(p3.geometryNote).toContain('reprojected from ETRS89 / UTM')
    const p4 = event(r, 'P-4-R')
    expect(p4.geometry).toBeUndefined()
    expect(p4.warnings.join(' ')).toContain('fewer than three distinct positions')
  })
})
