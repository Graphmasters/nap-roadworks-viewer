import { describe, expect, it } from 'vitest'
import { analyseDatex, sourceFromBytes, type AnalysisResult } from '../src/index'
import {
  gml,
  LINE_C,
  LINE_E,
  V2_LORRY_OVER_12,
  CARRIAGEWAY_WEIGHT_IMPACT,
  V2_WEIGHT_CLOSURE,
  v2ClosureRec,
  v2Doc,
  v2Impact,
  v2LaneRestriction,
  v2Period,
  v2Rec,
  v2Situation,
  v3Doc,
  v3Record,
  v3Situation,
} from './fixtures'

const run = (xml: string) => analyseDatex(sourceFromBytes(xml))
const event = (r: AnalysisResult, id: string) => r.events.find((e) => e.id === id)!

describe('vehicle scope', () => {
  it('reads a whole-carriageway weight of the German roadworks profiles as a vehicle limit', async () => {
    const r = await run(V2_WEIGHT_CLOSURE)
    const e = event(r, 'W-1-C')
    // A closure limited by the weight is a restriction, not a full closure.
    expect(e).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
    expect(e.vehicleScope).toMatchObject({
      limited: true,
      sources: ['laneRestriction'],
      carriagewayMaxWeight: 12000,
      // The lane entries without a weight or width are left out.
      laneRestrictions: [{ lane: 'allLanesCompleteCarriageway', maxVehicleWeight: 12000 }],
      summary: ['whole carriageway: max weight 12000'],
    })
    expect(e.vehicleScope!.xmlPath).toMatch(/laneRestriction/)
  })

  it('reads a v2 selector with vehicle type and gross weight', async () => {
    const r = await run(v2Doc(v2Situation('W-2', v2ClosureRec('W-2-C', LINE_C, { vehicles: V2_LORRY_OVER_12 }))))
    const scope = event(r, 'W-2-C').vehicleScope!
    expect(scope).toMatchObject({
      limited: true,
      sources: ['forVehiclesWithCharacteristicsOf'],
      vehicleTypes: ['lorry'],
      criteria: [{ name: 'grossVehicleWeight', operator: 'greaterThan', value: '12' }],
      laneRestrictions: [],
    })
    expect(scope.summary.join(' ')).toContain('> 12')
  })

  it('reads a v3 selector with vehicle type, load type and gross weight', async () => {
    const vehicles = `<sit:forVehiclesWithCharacteristicsOf><vehicleType>lorry</vehicleType><loadType>hazardousMaterials</loadType><grossWeightCharacteristic><comparisonOperator>greaterThan</comparisonOperator><grossVehicleWeight>12</grossVehicleWeight></grossWeightCharacteristic></sit:forVehiclesWithCharacteristicsOf>`
    const r = await run(
      v3Doc(
        v3Situation(
          'W-3',
          v3Record('W-3-C', gml(LINE_E), {
            type: 'RoadOrCarriagewayOrLaneManagement',
            after: `<sit:complianceOption>mandatory</sit:complianceOption>${vehicles}<sit:roadOrCarriagewayOrLaneManagementType>roadClosed</sit:roadOrCarriagewayOrLaneManagementType>`,
          }),
        ),
      ),
    )
    const scope = event(r, 'W-3-C').vehicleScope!
    expect(scope).toMatchObject({ limited: true, vehicleTypes: ['lorry'], loadTypes: ['hazardousMaterials'] })
    expect(scope.criteria).toEqual([{ name: 'grossVehicleWeight', operator: 'greaterThan', value: '12' }])
    expect(scope.summary[0]).toBe('lorry; load hazardousMaterials; grossVehicleWeight > 12')
    // The selector lines stand apart from the limits and the vehicles involved.
    expect(scope.selectors).toEqual(['lorry; load hazardousMaterials; grossVehicleWeight > 12'])
  })

  it('does not limit a record by an empty selector', async () => {
    const r = await run(v2Doc(v2Situation('W-4', v2ClosureRec('W-4-C', LINE_C, { vehicles: '<forVehiclesWithCharacteristicsOf/>' }))))
    expect(event(r, 'W-4-C').vehicleScope).toBeUndefined()
    expect(r.recordPassability['W-4-C']).toMatchObject({ classification: 'closed', routingAction: 'block' })
  })

  it('shows a single-lane weight and the residual height without limiting the closure', async () => {
    const impact = v2Impact(undefined, v2LaneRestriction('lane1', '7500.0', '3.0') + '<residualHeight>3.8</residualHeight>')
    const r = await run(v2Doc(v2Situation('W-5', v2ClosureRec('W-5-C', LINE_C, { impact }))))
    const scope = event(r, 'W-5-C').vehicleScope!
    expect(scope).toMatchObject({
      limited: false,
      sources: ['laneRestriction', 'residualHeight'],
      laneRestrictions: [{ lane: 'lane1', maxVehicleWeight: 7500, minLaneWidth: 3 }],
      residualHeight: 3.8,
    })
    expect(scope.carriagewayMaxWeight).toBeUndefined()
    // Unscoped: the closure applies to all traffic. A single-lane weight does not make it a lane restriction.
    expect(event(r, 'W-5-C')).toMatchObject({ type: 'fullClosure', typeBasis: 'managementType' })
    expect(r.recordPassability['W-5-C']).toMatchObject({ classification: 'closed', routingAction: 'block', laneEvidence: 'absent' })
    expect(r.recordPassability['W-5-C']!.vehicleScope).toEqual(scope)
  })

  it('lists vehicles involved in an obstruction, but never limits the record by them', async () => {
    const after = `
        <obstructingVehicle><vehicleCharacteristics><vehicleType>lorry</vehicleType><grossWeightCharacteristic><comparisonOperator>greaterThan</comparisonOperator><grossVehicleWeight>7.5</grossVehicleWeight></grossWeightCharacteristic></vehicleCharacteristics></obstructingVehicle>
        <vehicleObstructionType>brokenDownVehicle</vehicleObstructionType>`
    const r = await run(v2Doc(v2Situation('W-6', v2Rec('W-6-O', LINE_C, { type: 'VehicleObstruction', after }))))
    const scope = event(r, 'W-6-O').vehicleScope!
    expect(scope.limited).toBe(false)
    expect(scope.sources).toEqual(['vehicleCharacteristics'])
    expect(scope.summary).toEqual(['involved: lorry; grossVehicleWeight > 7.5'])
    // A selector is the vehicles a record applies to; vehicles involved are not.
    expect(scope.vehicleTypes).toEqual([])
  })

  it('leaves the scope out when a record says nothing about vehicles', async () => {
    const r = await run(v2Doc(v2Situation('W-7', v2ClosureRec('W-7-C', LINE_C, { impact: v2Impact('x2x', v2LaneRestriction('lane1')) }))))
    expect(event(r, 'W-7-C').vehicleScope).toBeUndefined()
  })
})

describe('vehicle scope: when it limits a record', () => {
  const ALL = 'allLanesCompleteCarriageway'
  // A record that narrows the lanes, without a closure claim.
  const narrow = (vehicles = '') => `
        <complianceOption>mandatory</complianceOption>${vehicles}
        <roadOrCarriagewayOrLaneManagementType>narrowLanes</roadOrCarriagewayOrLaneManagementType>`

  it('limits a record without a closure by a whole-carriageway weight: no heavier vehicle can use the road', async () => {
    const r = await run(
      v2Doc(
        v2Situation('L-1', v2Rec('L-1-W', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT })),
        v2Situation('L-2', v2Rec('L-2-N', LINE_C, { type: 'RoadOrCarriagewayOrLaneManagement', impact: CARRIAGEWAY_WEIGHT_IMPACT, after: narrow() })),
      ),
    )
    for (const id of ['L-1-W', 'L-2-N']) {
      const scope = event(r, id).vehicleScope!
      expect(scope).toMatchObject({ limited: true, sources: ['laneRestriction'], carriagewayMaxWeight: 12000, summary: ['whole carriageway: max weight 12000'] })
      expect(r.recordPassability[id]!.vehicleScope?.limited).toBe(true)
    }
    // Lanes uu2oo are all open and nothing is closed: a restriction for the vehicles above the weight, no closure.
    expect(event(r, 'L-1-W')).toMatchObject({ type: 'restriction', typeBasis: 'weightLimit' })
    expect(r.recordPassability['L-1-W']).toMatchObject({
      classification: 'restricted',
      routingAction: 'block_for_vehicles',
      reportedClosure: false,
      laneEvidence: 'open',
      reasons: ['Restricted for vehicles with characteristics of whole carriageway: max weight 12000.', 'All driving lanes open according to the lane status.'],
    })
    // A record that already narrows the lanes keeps that type; its weight limit is the second badge,
    // and still keeps the heavier vehicles off the road.
    expect(event(r, 'L-2-N')).toMatchObject({ type: 'partialClosure', typeBasis: 'managementType' })
    expect(r.recordPassability['L-2-N']).toMatchObject({
      classification: 'restricted',
      routingAction: 'block_for_vehicles',
      reportedClosure: false,
      reasons: ['Management type narrowLanes.', 'Restricted for vehicles with characteristics of whole carriageway: max weight 12000.'],
    })
    // Neither claims a closure, so neither can contradict its lane status.
    expect(r.findings.filter((f) => f.ruleId === 'DQ-RW-001' || f.ruleId === 'DQ-RW-002')).toEqual([])

    // The same impact on a roadClosed record limits the closure: it is a restriction too.
    const closed = await run(V2_WEIGHT_CLOSURE)
    expect(event(closed, 'W-1-C').vehicleScope!.limited).toBe(true)
    expect(event(closed, 'W-1-C')).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
  })

  it('lets a weight limit for the whole carriageway apply only at the times the record is in force', async () => {
    const periods = v2Period('2026-06-10T22:00:00+02:00', '2026-06-11T05:00:00+02:00')
    const r = await run(v2Doc(v2Situation('L-8', v2Rec('L-8-W', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT, periods }))))
    expect(event(r, 'L-8-W')).toMatchObject({ type: 'restriction', typeBasis: 'weightLimit' })
    expect(r.recordPassability['L-8-W']).toMatchObject({ classification: 'conditional', routingAction: 'manual_review', reportedClosure: false })
  })

  it.each([
    ['H2H', 'parking_stopping_only', 'Only stopping/parking restrictions. A stopping ban is not a driving ban.'],
    ['Z', 'unknown', 'Lane status contains unknown codes.'],
  ])('names the lane status %s next to the weight limit of a record without a closure', async (lanes, evidence, sentence) => {
    const r = await run(v2Doc(v2Situation('P-1', v2Rec('P-1-W', LINE_C, { impact: v2Impact(lanes, v2LaneRestriction(ALL, '7.5')) }))))
    expect(r.recordPassability['P-1-W']).toMatchObject({
      classification: 'restricted',
      routingAction: 'block_for_vehicles',
      reportedClosure: false,
      laneEvidence: evidence,
      reasons: ['Restricted for vehicles with characteristics of whole carriageway: max weight 7.5.', sentence],
    })
    expect(r.findings.filter((f) => f.ruleId === 'DQ-RW-001' || f.ruleId === 'DQ-RW-002')).toEqual([])
  })

  it('gives the reasons of a weight limit without a closure: the selector when there is one, and no lane-status sentence without a lane status', async () => {
    const r = await run(
      v2Doc(
        v2Situation('S-1', v2Rec('S-1-W', LINE_C, { impact: v2Impact('uu2oo', v2LaneRestriction(ALL, '7.5')), after: V2_LORRY_OVER_12 })),
        v2Situation('S-2', v2Rec('S-2-W', LINE_C, { impact: v2Impact(undefined, v2LaneRestriction(ALL, '7.5')) })),
      ),
    )
    expect(event(r, 'S-1-W')).toMatchObject({ type: 'restriction', typeBasis: 'weightLimit' })
    expect(r.recordPassability['S-1-W']).toMatchObject({
      classification: 'restricted',
      routingAction: 'block_for_vehicles',
      reasons: ['Restricted for vehicles with characteristics of lorry; grossVehicleWeight > 12; whole carriageway: max weight 7.5.', 'All driving lanes open according to the lane status.'],
    })
    expect(r.recordPassability['S-2-W']).toMatchObject({
      classification: 'restricted',
      routingAction: 'block_for_vehicles',
      reportedClosure: false,
      laneEvidence: 'absent',
      reasons: ['Restricted for vehicles with characteristics of whole carriageway: max weight 7.5.'],
    })
  })

  it('keeps heavier vehicles off a partial closure with a whole-carriageway weight, and only then', async () => {
    const periods = v2Period('2026-06-10T22:00:00+02:00', '2026-06-11T05:00:00+02:00')
    const r = await run(
      v2Doc(
        v2Situation('B-1', v2Rec('B-1-P', LINE_C, { impact: v2Impact('xu2oo', v2LaneRestriction(ALL, '7.5')) })),
        v2Situation('B-2', v2Rec('B-2-P', LINE_C, { impact: v2Impact('xu2oo', v2LaneRestriction(ALL, '7.5')), periods })),
        v2Situation('B-3', v2Rec('B-3-P', LINE_C, { impact: v2Impact('xu2oo', v2LaneRestriction('lane1', '7.5')) })),
        v2Situation('B-4', v2Rec('B-4-P', LINE_C, { impact: v2Impact('xu2oo'), after: V2_LORRY_OVER_12 })),
        v2Situation('B-5', v2Rec('B-5-P', LINE_C, { impact: v2Impact('x2x', v2LaneRestriction(ALL, '7.5')) })),
        v2Situation('B-6', v2Rec('B-6-P', LINE_C, { impact: v2Impact('xu2oo', v2LaneRestriction(ALL, '7.5')), after: V2_LORRY_OVER_12 })),
      ),
    )
    for (const id of ['B-1-P', 'B-2-P', 'B-3-P', 'B-4-P']) expect(event(r, id)).toMatchObject({ type: 'partialClosure', typeBasis: 'laneStatus' })
    expect(r.recordPassability['B-1-P']).toMatchObject({
      classification: 'restricted',
      routingAction: 'block_for_vehicles',
      reportedClosure: false,
      laneEvidence: 'partial',
      reasons: ['Some lanes closed.', 'Restricted for vehicles with characteristics of whole carriageway: max weight 7.5.'],
    })
    // At certain times only: to be reviewed, not blocked.
    expect(r.recordPassability['B-2-P']).toMatchObject({
      classification: 'conditional',
      routingAction: 'manual_review',
      reportedClosure: false,
      laneEvidence: 'partial',
      reasons: [
        'Some lanes closed.',
        'Restricted for vehicles with characteristics of whole carriageway: max weight 7.5.',
        'Validity uses restricted periods: applies only at certain times.',
      ],
    })
    // A weight for a single lane, or a selector, does not say that heavier vehicles cannot use the open lanes.
    expect(r.recordPassability['B-3-P']).toMatchObject({ classification: 'restricted', routingAction: 'do_not_block', reasons: ['Some lanes closed.'] })
    expect(r.recordPassability['B-4-P']).toMatchObject({ classification: 'restricted', routingAction: 'do_not_block', reasons: ['Some lanes closed.'] })
    // A selector next to the weight is named in the reason, as it is for a record without closed lanes.
    expect(event(r, 'B-6-P')).toMatchObject({ type: 'partialClosure', typeBasis: 'laneStatus' })
    expect(r.recordPassability['B-6-P']).toMatchObject({
      classification: 'restricted',
      routingAction: 'block_for_vehicles',
      reasons: ['Some lanes closed.', 'Restricted for vehicles with characteristics of lorry; grossVehicleWeight > 12; whole carriageway: max weight 7.5.'],
    })
    // All lanes closed: the type and the routing follow the lane status. The weight, which lets vehicles
    // up to it pass, contradicts the closed lanes (DQ-RW-003), so the record is to be reviewed.
    expect(event(r, 'B-5-P')).toMatchObject({ type: 'fullClosure', typeBasis: 'laneStatus' })
    expect(r.recordPassability['B-5-P']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
    expect(r.passability.map((f) => [f.ruleId, f.recordIds])).toEqual([['DQ-RW-003', ['B-5-P']]])
  })

  it('limits a record without a closure by a vehicle selector', async () => {
    const r = await run(v2Doc(v2Situation('L-3', v2Rec('L-3-N', LINE_C, { type: 'RoadOrCarriagewayOrLaneManagement', after: narrow(V2_LORRY_OVER_12) }))))
    const e = event(r, 'L-3-N')
    expect(e.vehicleScope).toMatchObject({ limited: true, sources: ['forVehiclesWithCharacteristicsOf'], vehicleTypes: ['lorry'] })
    // A restriction needs a closure: without one the record keeps its type.
    expect(e).toMatchObject({ type: 'partialClosure', typeBasis: 'managementType' })
    expect(r.recordPassability['L-3-N']!.routingAction).toBe('do_not_block')

    const closure = await run(v2Doc(v2Situation('L-4', v2ClosureRec('L-4-C', LINE_C, { vehicles: V2_LORRY_OVER_12 }))))
    expect(event(closure, 'L-4-C')).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
    // A closure without any vehicle scope is a full closure.
    const plain = await run(v2Doc(v2Situation('L-5', v2ClosureRec('L-5-C', LINE_C))))
    expect(event(plain, 'L-5-C')).toMatchObject({ type: 'fullClosure', typeBasis: 'managementType' })
  })

  it('does not limit a closure by a whole-carriageway width alone', async () => {
    const r = await run(v2Doc(v2Situation('L-6', v2ClosureRec('L-6-C', LINE_C, { impact: v2Impact(undefined, v2LaneRestriction(ALL, undefined, '3.25')) }))))
    const scope = event(r, 'L-6-C').vehicleScope!
    expect(scope).toMatchObject({ limited: false, sources: ['laneRestriction'], laneRestrictions: [{ lane: ALL, minLaneWidth: 3.25 }], summary: ['whole carriageway: min width 3.25 m'] })
    expect(scope.carriagewayMaxWeight).toBeUndefined()
    expect(event(r, 'L-6-C').type).toBe('fullClosure')
    expect(r.recordPassability['L-6-C']).toMatchObject({ classification: 'closed', routingAction: 'block' })
  })

  it('takes the strictest of several whole-carriageway weights', async () => {
    const impact = v2Impact(undefined, v2LaneRestriction(ALL, '12000.0') + v2LaneRestriction(ALL, '7500.0') + v2LaneRestriction(ALL, '40000.0'))
    const r = await run(v2Doc(v2Situation('L-7', v2ClosureRec('L-7-C', LINE_C, { impact }))))
    const scope = event(r, 'L-7-C').vehicleScope!
    expect(scope.carriagewayMaxWeight).toBe(7500)
    expect(scope.laneRestrictions.map((l) => l.maxVehicleWeight)).toEqual([12000, 7500, 40000])
    expect(scope.limited).toBe(true)
    expect(event(r, 'L-7-C').type).toBe('restriction')
  })
})

describe('record type', () => {
  const ALL = 'allLanesCompleteCarriageway'
  const mgmt = (type: string, vehicles = '') => `
        <complianceOption>mandatory</complianceOption>${vehicles}
        <roadOrCarriagewayOrLaneManagementType>${type}</roadOrCarriagewayOrLaneManagementType>`
  /** The type and basis of a single record. */
  const typeOf = async (rec: string, id: string) => {
    const e = event(await run(v2Doc(v2Situation('Y', rec))), id)
    return { type: e.type, typeBasis: e.typeBasis }
  }

  it('1: a closure management type with a vehicle selector is a restriction', async () => {
    expect(await typeOf(v2ClosureRec('Y-1', LINE_C, { vehicles: V2_LORRY_OVER_12 }), 'Y-1')).toEqual({ type: 'restriction', typeBasis: 'vehicleScope' })
    const carriageway = v2Rec('Y-2', LINE_C, { type: 'RoadOrCarriagewayOrLaneManagement', after: mgmt('carriagewayClosures', V2_LORRY_OVER_12) })
    expect(await typeOf(carriageway, 'Y-2')).toEqual({ type: 'restriction', typeBasis: 'vehicleScope' })
    // A whole-carriageway weight next to the closure limits it too.
    expect(await typeOf(v2ClosureRec('Y-3', LINE_C, { impact: v2Impact(undefined, v2LaneRestriction(ALL, '12000.0')) }), 'Y-3')).toEqual({ type: 'restriction', typeBasis: 'vehicleScope' })
    // v3 selector.
    const v3 = await run(
      v3Doc(
        v3Situation(
          'Y-4',
          v3Record('Y-4-C', gml(LINE_E), {
            type: 'RoadOrCarriagewayOrLaneManagement',
            after: `<sit:complianceOption>mandatory</sit:complianceOption><sit:forVehiclesWithCharacteristicsOf><vehicleType>lorry</vehicleType></sit:forVehiclesWithCharacteristicsOf><sit:roadOrCarriagewayOrLaneManagementType>roadClosed</sit:roadOrCarriagewayOrLaneManagementType>`,
          }),
        ),
      ),
    )
    expect(event(v3, 'Y-4-C')).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
  })

  it('2: a closure management type without a vehicle limit is a full closure', async () => {
    expect(await typeOf(v2ClosureRec('Y-5', LINE_C), 'Y-5')).toEqual({ type: 'fullClosure', typeBasis: 'managementType' })
    // Single-lane weights and widths do not limit the closure, nor make it a lane restriction.
    const lanes = v2Impact(undefined, v2LaneRestriction('lane1', '3.5') + v2LaneRestriction('lane2', undefined, '2.75'))
    expect(await typeOf(v2ClosureRec('Y-6', LINE_C, { impact: lanes }), 'Y-6')).toEqual({ type: 'fullClosure', typeBasis: 'managementType' })
  })

  it('3: a partial-closure management type is a partial closure, also with a single-lane weight', async () => {
    expect(await typeOf(v2Rec('Y-7', LINE_C, { type: 'RoadOrCarriagewayOrLaneManagement', after: mgmt('laneClosures') }), 'Y-7')).toEqual({ type: 'partialClosure', typeBasis: 'managementType' })
    const impact = v2Impact(undefined, v2LaneRestriction('lane1', '3.5'))
    expect(await typeOf(v2Rec('Y-8', LINE_C, { type: 'RoadOrCarriagewayOrLaneManagement', impact, after: mgmt('narrowLanes') }), 'Y-8')).toEqual({
      type: 'partialClosure',
      typeBasis: 'managementType',
    })
  })

  it('4: lane status that closes all lanes is a full closure, even with a vehicle selector', async () => {
    expect(await typeOf(v2Rec('Y-9', LINE_C, { impact: v2Impact('x2x') }), 'Y-9')).toEqual({ type: 'fullClosure', typeBasis: 'laneStatus' })
    // The restriction needs a closure management type; closed lanes alone do not make one.
    expect(await typeOf(v2Rec('Y-10', LINE_C, { impact: v2Impact('x2x'), after: V2_LORRY_OVER_12 }), 'Y-10')).toEqual({ type: 'fullClosure', typeBasis: 'laneStatus' })
  })

  it('5: lane status that closes some lanes is a partial closure, also with a single-lane weight', async () => {
    expect(await typeOf(v2Rec('Y-11', LINE_C, { impact: v2Impact('xu2xo') }), 'Y-11')).toEqual({ type: 'partialClosure', typeBasis: 'laneStatus' })
    expect(await typeOf(v2Rec('Y-12', LINE_C, { impact: v2Impact('xu2xo', v2LaneRestriction('lane1', '3.5')) }), 'Y-12')).toEqual({ type: 'partialClosure', typeBasis: 'laneStatus' })
  })

  it('6: a weight or width for a single lane, or a width for the whole carriageway, is a lane restriction', async () => {
    expect(await typeOf(v2Rec('Y-13', LINE_C, { impact: v2Impact('uu2oo', v2LaneRestriction('lane1', '3.5')) }), 'Y-13')).toEqual({ type: 'laneRestriction', typeBasis: 'laneRestriction' })
    expect(await typeOf(v2Rec('Y-14', LINE_C, { impact: v2Impact(undefined, v2LaneRestriction('lane2', undefined, '2.75')) }), 'Y-14')).toEqual({ type: 'laneRestriction', typeBasis: 'laneRestriction' })
    // Not only on works records.
    expect(await typeOf(v2Rec('Y-15', LINE_C, { type: 'AbnormalTraffic', impact: v2Impact(undefined, v2LaneRestriction('lane1', '3.5')) }), 'Y-15')).toEqual({ type: 'laneRestriction', typeBasis: 'laneRestriction' })
    // An entry with neither a weight nor a width carries nothing.
    expect(await typeOf(v2Rec('Y-16', LINE_C, { impact: v2Impact('uu2oo', v2LaneRestriction('lane1') + v2LaneRestriction('lane2')) }), 'Y-16')).toEqual({ type: 'roadworks', typeBasis: 'recordType' })
    // A width for the whole carriageway narrows the lanes; it names no weight, so it is no restriction.
    expect(await typeOf(v2Rec('Y-17', LINE_C, { impact: v2Impact(undefined, v2LaneRestriction(ALL, undefined, '3.25')) }), 'Y-17')).toEqual({ type: 'laneRestriction', typeBasis: 'laneRestriction' })
  })

  it('6b: a weight limit for the whole carriageway is a restriction, with or without a closure', async () => {
    // It applies to every lane, so no vehicle above the weight can use the road: not a lane restriction.
    expect(await typeOf(v2Rec('Y-22', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT }), 'Y-22')).toEqual({ type: 'restriction', typeBasis: 'weightLimit' })
    // Not only on works records.
    expect(await typeOf(v2Rec('Y-23', LINE_C, { type: 'AbnormalTraffic', impact: CARRIAGEWAY_WEIGHT_IMPACT }), 'Y-23')).toEqual({ type: 'restriction', typeBasis: 'weightLimit' })
    // Next to a limit for one lane, the weight for the whole carriageway decides.
    const both = v2Impact('uu2oo', v2LaneRestriction('lane1', '3.5') + v2LaneRestriction(ALL, '7.5'))
    expect(await typeOf(v2Rec('Y-24', LINE_C, { impact: both }), 'Y-24')).toEqual({ type: 'restriction', typeBasis: 'weightLimit' })
    // The strictest of several weights is the limit; any weight makes the restriction.
    expect(await typeOf(v2Rec('Y-25', LINE_C, { impact: v2Impact('uu2oo', v2LaneRestriction(ALL, '40.0') + v2LaneRestriction(ALL, '7.5')) }), 'Y-25')).toEqual({ type: 'restriction', typeBasis: 'weightLimit' })
  })

  it('6c: a record that closes lanes keeps its type, with the weight limit as vehicle scope', async () => {
    const check = async (rec: string, id: string, expected: { type: string; typeBasis: string }) => {
      const e = event(await run(v2Doc(v2Situation('Y', rec))), id)
      expect({ type: e.type, typeBasis: e.typeBasis }).toEqual(expected)
      expect(e.vehicleScope).toMatchObject({ limited: true, carriagewayMaxWeight: 12000 })
    }
    const weight = (lanes: string) => v2Impact(lanes, v2LaneRestriction(ALL, '12000.0'))
    // Some lanes closed: a partial closure. All lanes closed: nothing passes, the weight changes nothing.
    await check(v2Rec('Y-26', LINE_C, { impact: weight('xu2xo') }), 'Y-26', { type: 'partialClosure', typeBasis: 'laneStatus' })
    await check(v2Rec('Y-27', LINE_C, { impact: weight('x2x') }), 'Y-27', { type: 'fullClosure', typeBasis: 'laneStatus' })
    await check(v2Rec('Y-28', LINE_C, { type: 'RoadOrCarriagewayOrLaneManagement', impact: weight('uu2oo'), after: mgmt('narrowLanes') }), 'Y-28', { type: 'partialClosure', typeBasis: 'managementType' })
  })

  it('7: otherwise a works record is roadworks and anything else is unknown', async () => {
    expect(await typeOf(v2Rec('Y-18', LINE_C), 'Y-18')).toEqual({ type: 'roadworks', typeBasis: 'recordType' })
    expect(await typeOf(v2Rec('Y-19', LINE_C, { type: 'AbnormalTraffic' }), 'Y-19')).toEqual({ type: 'unknown', typeBasis: 'none' })
    // A residual height alone is a clearance, not a restriction for vehicles.
    expect(await typeOf(v2Rec('Y-20', LINE_C, { type: 'AbnormalTraffic', impact: v2Impact(undefined, '<residualHeight>3.8</residualHeight>') }), 'Y-20')).toEqual({ type: 'unknown', typeBasis: 'none' })
    // A vehicle selector without a closure does not make a restriction.
    expect(await typeOf(v2Rec('Y-21', LINE_C, { after: V2_LORRY_OVER_12 }), 'Y-21')).toEqual({ type: 'roadworks', typeBasis: 'recordType' })
  })
})

describe('vehicle scope: content the viewer does not read', () => {
  const EMISSIONS = `<emissions><emissionClassificationEuro>euro5</emissionClassificationEuro></emissions>`

  it('limits a v3 closure by a selector with emissions only, as criteria not interpreted', async () => {
    const r = await run(
      v3Doc(
        v3Situation(
          'U-1',
          v3Record('U-1-C', gml(LINE_E), {
            type: 'RoadOrCarriagewayOrLaneManagement',
            after: `<sit:complianceOption>mandatory</sit:complianceOption><sit:forVehiclesWithCharacteristicsOf>${EMISSIONS}</sit:forVehiclesWithCharacteristicsOf><sit:roadOrCarriagewayOrLaneManagementType>roadClosed</sit:roadOrCarriagewayOrLaneManagementType>`,
          }),
        ),
      ),
    )
    const scope = event(r, 'U-1-C').vehicleScope!
    expect(scope).toMatchObject({ limited: true, sources: ['forVehiclesWithCharacteristicsOf'], vehicleTypes: [], loadTypes: [], criteria: [], summary: ['criteria not interpreted'] })
    expect(scope.xmlPath).toMatch(/forVehiclesWithCharacteristicsOf/)
    expect(r.recordPassability['U-1-C']).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles' })
  })

  it('limits a v2 closure by a selector with only extension content', async () => {
    const vehicles = `<forVehiclesWithCharacteristicsOf><vehicleCharacteristicsExtension><vehicleClassExample>N3</vehicleClassExample></vehicleCharacteristicsExtension></forVehiclesWithCharacteristicsOf>`
    const r = await run(v2Doc(v2Situation('U-2', v2ClosureRec('U-2-C', LINE_C, { vehicles }))))
    expect(event(r, 'U-2-C').vehicleScope).toMatchObject({ limited: true, sources: ['forVehiclesWithCharacteristicsOf'], summary: ['criteria not interpreted'] })
    expect(r.recordPassability['U-2-C']).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles' })
  })

  it('still ignores a selector without any text', async () => {
    const vehicles = `<forVehiclesWithCharacteristicsOf><emissions/></forVehiclesWithCharacteristicsOf>`
    const r = await run(v2Doc(v2Situation('U-3', v2ClosureRec('U-3-C', LINE_C, { vehicles }))))
    expect(event(r, 'U-3-C').vehicleScope).toBeUndefined()
    expect(r.recordPassability['U-3-C']).toMatchObject({ classification: 'closed', routingAction: 'block' })
  })

  // A v3 closure whose selectors are given as written (inside `sit:forVehiclesWithCharacteristicsOf`).
  const v3Closure = (id: string, ...selectors: string[]) =>
    run(
      v3Doc(
        v3Situation(
          id,
          v3Record(`${id}-C`, gml(LINE_E), {
            type: 'RoadOrCarriagewayOrLaneManagement',
            after: `<sit:complianceOption>mandatory</sit:complianceOption>${selectors.map((s) => `<sit:forVehiclesWithCharacteristicsOf>${s}</sit:forVehiclesWithCharacteristicsOf>`).join('')}<sit:roadOrCarriagewayOrLaneManagementType>roadClosed</sit:roadOrCarriagewayOrLaneManagementType>`,
          }),
        ),
      ),
    )

  it('marks the scope as uninterpreted when one of several selectors cannot be read, in either order', async () => {
    const lorry = '<vehicleType>lorry</vehicleType>'
    const r = await v3Closure('U-5', lorry, EMISSIONS)
    expect(event(r, 'U-5-C').vehicleScope).toMatchObject({ limited: true, uninterpreted: true, vehicleTypes: ['lorry'], summary: ['lorry', 'criteria not interpreted'] })
    // The readable selector last does not clear the mark.
    const reversed = await v3Closure('U-6', EMISSIONS, lorry)
    expect(event(reversed, 'U-6-C').vehicleScope).toMatchObject({ uninterpreted: true, vehicleTypes: ['lorry'], summary: ['criteria not interpreted', 'lorry'] })
  })

  it('marks the scope as uninterpreted when a readable selector also holds unread content', async () => {
    const r = await v3Closure('U-7', `<vehicleType>lorry</vehicleType>${EMISSIONS}`)
    expect(event(r, 'U-7-C').vehicleScope).toMatchObject({ uninterpreted: true, vehicleTypes: ['lorry'], summary: ['lorry; criteria not interpreted'] })
  })

  it('marks a characteristic whose value cannot be read, or that carries more than the value, as uninterpreted', async () => {
    const lorry = '<vehicleType>lorry</vehicleType>'
    // An operator without a value: the limit is unknown.
    const operatorOnly = await v3Closure('U-11', `${lorry}<grossWeightCharacteristic><comparisonOperator>greaterThan</comparisonOperator></grossWeightCharacteristic>`)
    expect(event(operatorOnly, 'U-11-C').vehicleScope).toMatchObject({ limited: true, uninterpreted: true, criteria: [], summary: ['lorry; criteria not interpreted'] })
    // A characteristic without any text restricts nothing.
    const empty = await v3Closure('U-12', `${lorry}<grossWeightCharacteristic/>`)
    expect(event(empty, 'U-12-C').vehicleScope?.uninterpreted).toBeUndefined()
    expect(event(empty, 'U-12-C').vehicleScope?.summary).toEqual(['lorry'])
    // A value with something else next to it: the value is read, the rest is not.
    const qualified = await v3Closure('U-13', `<lengthCharacteristic><comparisonOperator>greaterThan</comparisonOperator><vehicleLength>10</vehicleLength><lengthQualifier><kind>trailer</kind></lengthQualifier></lengthCharacteristic>`)
    expect(event(qualified, 'U-13-C').vehicleScope).toMatchObject({ uninterpreted: true, criteria: [{ name: 'vehicleLength', operator: 'greaterThan', value: '10' }], summary: ['vehicleLength > 10; criteria not interpreted'] })
    // A second value is not read either; an extension next to the value is ignored as always.
    const second = await v3Closure('U-14', `<lengthCharacteristic><vehicleLength>10</vehicleLength><vehicleWidth>3</vehicleWidth></lengthCharacteristic>`)
    expect(event(second, 'U-14-C').vehicleScope).toMatchObject({ uninterpreted: true, summary: ['vehicleLength = 10; criteria not interpreted'] })
    const extended = await v3Closure('U-15', `<lengthCharacteristic><vehicleLength>10</vehicleLength><lengthCharacteristicExtension><x>1</x></lengthCharacteristicExtension></lengthCharacteristic>`)
    expect(event(extended, 'U-15-C').vehicleScope).toMatchObject({ limited: true, summary: ['vehicleLength = 10'] })
    expect(event(extended, 'U-15-C').vehicleScope?.uninterpreted).toBeUndefined()
    // Empty placeholder elements next to the value say nothing and are not flagged.
    const placeholder = await v3Closure('U-16', `<lengthCharacteristic><comparisonOperator>greaterThan</comparisonOperator><vehicleLength>10</vehicleLength><lengthQualifier/></lengthCharacteristic>`)
    expect(event(placeholder, 'U-16-C').vehicleScope).toMatchObject({ limited: true, summary: ['vehicleLength > 10'] })
    expect(event(placeholder, 'U-16-C').vehicleScope?.uninterpreted).toBeUndefined()
    // An extension is never the value, even when it comes first and holds text.
    const first = await v3Closure('U-17', `<grossWeightCharacteristic><grossWeightCharacteristicExtension>x</grossWeightCharacteristicExtension><comparisonOperator>greaterThan</comparisonOperator><grossVehicleWeight>12</grossVehicleWeight></grossWeightCharacteristic>`)
    expect(event(first, 'U-17-C').vehicleScope).toMatchObject({ limited: true, criteria: [{ name: 'grossVehicleWeight', operator: 'greaterThan', value: '12' }], summary: ['grossVehicleWeight > 12'] })
    expect(event(first, 'U-17-C').vehicleScope?.uninterpreted).toBeUndefined()
  })

  it('reads the weight type of a DATEX II v3 weight criterion and does not mark it as unread', async () => {
    const r = await v3Closure('U-18', `<vehicleType>lorry</vehicleType><grossWeightCharacteristic><comparisonOperator>greaterThan</comparisonOperator><grossVehicleWeight>12</grossVehicleWeight><typeOfWeight>maximumPermitted</typeOfWeight></grossWeightCharacteristic>`)
    const scope = event(r, 'U-18-C').vehicleScope!
    expect(scope.limited).toBe(true)
    expect(scope.uninterpreted).toBeUndefined()
    expect(scope.criteria).toEqual([{ name: 'grossVehicleWeight', operator: 'greaterThan', value: '12', typeOfWeight: 'maximumPermitted' }])
    expect(scope.summary).toEqual(['lorry; grossVehicleWeight > 12 (maximumPermitted)'])
    // Without a weight type the key is absent, and only the gross weight characteristic has one.
    const plain = await v3Closure('U-20', `<grossWeightCharacteristic><comparisonOperator>greaterThan</comparisonOperator><grossVehicleWeight>12</grossVehicleWeight></grossWeightCharacteristic>`)
    expect('typeOfWeight' in event(plain, 'U-20-C').vehicleScope!.criteria[0]!).toBe(false)
    const height = await v3Closure('U-21', `<heightCharacteristic><comparisonOperator>greaterThan</comparisonOperator><vehicleHeight>4</vehicleHeight><typeOfWeight>actual</typeOfWeight></heightCharacteristic>`)
    expect(event(height, 'U-21-C').vehicleScope).toMatchObject({ uninterpreted: true, summary: ['vehicleHeight > 4; criteria not interpreted'] })
    expect('typeOfWeight' in event(height, 'U-21-C').vehicleScope!.criteria[0]!).toBe(false)
    // A weight type without a value is no criterion: the characteristic is unread.
    const typeOnly = await v3Closure('U-19', `<grossWeightCharacteristic><typeOfWeight>actual</typeOfWeight></grossWeightCharacteristic>`)
    expect(event(typeOnly, 'U-19-C').vehicleScope).toMatchObject({ limited: true, uninterpreted: true, criteria: [], summary: ['criteria not interpreted'] })
  })

  it('marks a selector with only extension content as uninterpreted', async () => {
    const vehicles = `<forVehiclesWithCharacteristicsOf><vehicleCharacteristicsExtension><vehicleClassExample>N3</vehicleClassExample></vehicleCharacteristicsExtension></forVehiclesWithCharacteristicsOf>`
    const r = await run(v2Doc(v2Situation('U-8', v2ClosureRec('U-8-C', LINE_C, { vehicles }))))
    expect(event(r, 'U-8-C').vehicleScope).toMatchObject({ uninterpreted: true, summary: ['criteria not interpreted'] })
  })

  it('leaves the mark out for a fully readable selector and for unreadable vehicles involved', async () => {
    const readable = event(await run(v2Doc(v2Situation('U-9', v2ClosureRec('U-9-C', LINE_C, { vehicles: V2_LORRY_OVER_12 })))), 'U-9-C').vehicleScope!
    expect(readable.limited).toBe(true)
    expect(readable.uninterpreted).toBeUndefined()
    expect('uninterpreted' in readable).toBe(false)

    const after = `
        <obstructingVehicle><vehicleCharacteristics>${EMISSIONS}</vehicleCharacteristics></obstructingVehicle>
        <vehicleObstructionType>brokenDownVehicle</vehicleObstructionType>`
    const involved = event(await run(v2Doc(v2Situation('U-10', v2Rec('U-10-O', LINE_C, { type: 'VehicleObstruction', after })))), 'U-10-O').vehicleScope!
    expect(involved.summary).toEqual(['involved: criteria not interpreted'])
    expect(involved.uninterpreted).toBeUndefined()
  })

  it('lists involved vehicles with unreadable content, without limiting the record', async () => {
    const after = `
        <obstructingVehicle><vehicleCharacteristics>${EMISSIONS}</vehicleCharacteristics></obstructingVehicle>
        <vehicleObstructionType>brokenDownVehicle</vehicleObstructionType>`
    const r = await run(v2Doc(v2Situation('U-4', v2Rec('U-4-O', LINE_C, { type: 'VehicleObstruction', after }))))
    const scope = event(r, 'U-4-O').vehicleScope!
    expect(scope).toMatchObject({ limited: false, sources: ['vehicleCharacteristics'], summary: ['involved: criteria not interpreted'], vehicleTypes: [], criteria: [] })
  })
})
