import { describe, expect, it } from 'vitest'
import { analyseDatex, limitedToVehicles, sourceFromBytes, type AnalysisResult } from '../src/index'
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
    expect(e.type).toBe('fullClosure')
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
    // Unscoped: the closure applies to all traffic.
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

  it('shows a whole-carriageway weight on a record without a closure, but does not limit it', async () => {
    const r = await run(
      v2Doc(
        v2Situation('L-1', v2Rec('L-1-W', LINE_C, { impact: CARRIAGEWAY_WEIGHT_IMPACT })),
        v2Situation('L-2', v2Rec('L-2-N', LINE_C, { type: 'RoadOrCarriagewayOrLaneManagement', impact: CARRIAGEWAY_WEIGHT_IMPACT, after: narrow() })),
      ),
    )
    for (const id of ['L-1-W', 'L-2-N']) {
      const scope = event(r, id).vehicleScope!
      expect(scope).toMatchObject({ limited: false, sources: ['laneRestriction'], carriagewayMaxWeight: 12000, summary: ['whole carriageway: max weight 12000'] })
      const p = r.recordPassability[id]!
      expect(p.routingAction).toBe('do_not_block')
      expect(p.vehicleScope?.limited).toBe(false)
      expect(p.reasons.join(' ')).not.toContain('limited to some vehicles')
    }
    // Lanes uu2oo are all open: passable, as without the weight.
    expect(r.recordPassability['L-1-W']!.classification).toBe('passable')
    expect(event(r, 'L-2-N').type).toBe('partialClosure')

    // The same impact on a roadClosed record limits the closure.
    const closed = await run(V2_WEIGHT_CLOSURE)
    expect(event(closed, 'W-1-C').vehicleScope!.limited).toBe(true)
  })

  it('limits a record without a closure by a vehicle selector', async () => {
    const r = await run(v2Doc(v2Situation('L-3', v2Rec('L-3-N', LINE_C, { type: 'RoadOrCarriagewayOrLaneManagement', after: narrow(V2_LORRY_OVER_12) }))))
    const e = event(r, 'L-3-N')
    expect(e.vehicleScope).toMatchObject({ limited: true, sources: ['forVehiclesWithCharacteristicsOf'], vehicleTypes: ['lorry'] })
    // limitedToVehicles is about closures only.
    expect(limitedToVehicles(e)).toBe(false)
    expect(r.recordPassability['L-3-N']!.routingAction).toBe('do_not_block')

    const closure = await run(v2Doc(v2Situation('L-4', v2ClosureRec('L-4-C', LINE_C, { vehicles: V2_LORRY_OVER_12 }))))
    expect(limitedToVehicles(event(closure, 'L-4-C'))).toBe(true)
    // A closure without any vehicle scope is not limited either.
    const plain = await run(v2Doc(v2Situation('L-5', v2ClosureRec('L-5-C', LINE_C))))
    expect(limitedToVehicles(event(plain, 'L-5-C'))).toBe(false)
  })

  it('does not limit a closure by a whole-carriageway width alone', async () => {
    const r = await run(v2Doc(v2Situation('L-6', v2ClosureRec('L-6-C', LINE_C, { impact: v2Impact(undefined, v2LaneRestriction(ALL, undefined, '3.25')) }))))
    const scope = event(r, 'L-6-C').vehicleScope!
    expect(scope).toMatchObject({ limited: false, sources: ['laneRestriction'], laneRestrictions: [{ lane: ALL, minLaneWidth: 3.25 }], summary: ['whole carriageway: min width 3.25 m'] })
    expect(scope.carriagewayMaxWeight).toBeUndefined()
    expect(r.recordPassability['L-6-C']).toMatchObject({ classification: 'closed', routingAction: 'block' })
  })

  it('takes the strictest of several whole-carriageway weights', async () => {
    const impact = v2Impact(undefined, v2LaneRestriction(ALL, '12000.0') + v2LaneRestriction(ALL, '7500.0') + v2LaneRestriction(ALL, '40000.0'))
    const r = await run(v2Doc(v2Situation('L-7', v2ClosureRec('L-7-C', LINE_C, { impact }))))
    const scope = event(r, 'L-7-C').vehicleScope!
    expect(scope.carriagewayMaxWeight).toBe(7500)
    expect(scope.laneRestrictions.map((l) => l.maxVehicleWeight)).toEqual([12000, 7500, 40000])
    expect(scope.limited).toBe(true)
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
