/// <reference types="node" />
// The XML examples in docs/examples/ are published with the documentation and quoted in its
// pages. These tests keep them honest: each file must produce the main results the pages describe
// (classification, routing action, how each line is drawn, the findings named), and every excerpt a
// page marks with `<!-- example: <file> -->` must match whole lines of that file (indentation ignored).
//
// Schema validity is checked by hand, not here (the schemas are not part of the repository):
// lane-closure-v2.xml, lane-restriction-v2.xml and closure-with-passage-v2.xml against the MDM roadworks
// profile 04-00-00 XSD,
// extended-lane-status-v2.xml against it without its extendedLaneStatusCoded elements,
// vehicle-restricted-closure-v2.xml against the MDM roadworks profile 04-03-00 XSD (situation EX-5
// also against 04-00-00; the vehicle selector of EX-6 exists only in 04-03-00), locations-v3.xml
// against the DATEX II v3.5 schemas (DATEXII_3_D2Payload.xsd).

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyseDatex, sourceFromBytes } from '../src/index'

const DOCS = join(__dirname, '..', 'docs')
const EXAMPLES = join(DOCS, 'examples')

const load = (file: string) => analyseDatex(sourceFromBytes(readFileSync(join(EXAMPLES, file))))
const event = (r: Awaited<ReturnType<typeof load>>, id: string) => {
  const e = r.events.find((x) => x.id === id)
  if (!e) throw new Error(`record ${id} not found`)
  return e
}

describe('docs/examples', () => {
  it('lane-closure-v2.xml: one closed lane is restricted, not closed', async () => {
    const r = await load('lane-closure-v2.xml')
    expect(r.wellFormed.ok).toBe(true)
    expect(r.meta.datexVersion).toBe('2')
    expect(r.profileId).toBe('de-mdm-roadworks-04-00-00')
    expect(r.recordPassability['EX-1-W']).toMatchObject({ classification: 'restricted', routingAction: 'do_not_block' })
    expect(event(r, 'EX-1-W').geometrySource).toBe('gmlLineString')
  })

  it('extended-lane-status-v2.xml: cycle-path works stay passable, the closure conflicts with its cause', async () => {
    const r = await load('extended-lane-status-v2.xml')
    expect(r.recordPassability['EX-2-W']).toMatchObject({ classification: 'passable', routingAction: 'do_not_block' })
    expect(r.recordPassability['EX-3-W']).toMatchObject({ classification: 'passable', routingAction: 'do_not_block' })
    expect(r.recordPassability['EX-3-C']).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review' })
    const dq = r.passability.filter((f) => f.ruleId === 'DQ-RW-001')
    expect(dq).toHaveLength(1)
    expect(dq[0]!.recordIds).toEqual(['EX-3-C', 'EX-3-W'])
  })

  it('locations-v3.xml: each record is drawn from its own location method', async () => {
    const r = await load('locations-v3.xml')
    expect(r.meta.datexVersion).toBe('3')
    expect(event(r, 'EX-4-GML')).toMatchObject({ geometrySource: 'gmlLineString', geometryConfidence: 'direct' })
    const points = event(r, 'EX-4-POINTS')
    expect(points).toMatchObject({ geometrySource: 'linearElementByPoints', geometryConfidence: 'direct' })
    expect(points.geometryNote).toContain('Cut to 50 m–350 m of 410 m')
    const olr = event(r, 'EX-4-OPENLR')
    expect(olr).toMatchObject({ geometrySource: 'openlr', geometryConfidence: 'approximate' })
    expect(olr.openlr[0]!.lrps).toHaveLength(2)
    expect(olr.geometryNote).toContain('Offsets 60 m / 60 m applied in proportion')
    const loc002 = r.findings.filter((f) => f.ruleId === 'LOC-002').flatMap((f) => f.recordIds ?? [])
    expect(loc002).toEqual(['EX-4-OPENLR'])
    // A line drawn from a LinearElementByPoints is not an RTTI polyline.
    const lin = r.findings.filter((f) => f.ruleId === 'RTTI-LIN-01').flatMap((f) => f.recordIds ?? [])
    expect(lin).toEqual(['EX-4-POINTS'])
  })

  it('vehicle-restricted-closure-v2.xml: a weight limit alone does not name the vehicles, a selector does', async () => {
    const r = await load('vehicle-restricted-closure-v2.xml')
    expect(r.profileId).toBe('de-mdm-roadworks-04-00-00')

    // EX-5-C: roadClosed, open lanes and only a weight limit for the whole carriageway.
    const weightOnly = event(r, 'EX-5-C')
    expect(weightOnly).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
    // Two validPeriod entries that follow each other are no schedule.
    expect(weightOnly.validity.periods).toHaveLength(2)
    expect(weightOnly.validity.schedule).toBe('continuous')
    const p5 = r.recordPassability['EX-5-C']!
    expect(p5).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'open' })
    expect(p5.vehicleScope).toMatchObject({ limited: true, carriagewayMaxWeight: 12000 })
    // Open lanes and no forVehiclesWithCharacteristicsOf: a contradiction.
    const dq = r.passability.filter((f) => f.ruleId.startsWith('DQ-RW-'))
    expect(dq).toHaveLength(1)
    expect(dq[0]).toMatchObject({ ruleId: 'DQ-RW-002', recordIds: ['EX-5-C'] })
    expect(dq[0]!.message).toBe(
      'Closure with a weight limit reported, but the linked lane status keeps all lanes open and forVehiclesWithCharacteristicsOf does not name the vehicles.',
    )
    expect(dq[0]!.evidence.map((e) => e.interpretation)).toContain(
      'forVehiclesWithCharacteristicsOf names no vehicles: the weight limit alone does not say which vehicles the closure applies to.',
    )

    // EX-6-C: the same closure, with the vehicles named in forVehiclesWithCharacteristicsOf.
    const named = event(r, 'EX-6-C')
    expect(named).toMatchObject({ type: 'restriction', typeBasis: 'vehicleScope' })
    expect(named.vehicleScope).toMatchObject({ limited: true, vehicleTypes: ['lorry'], summary: ['lorry', 'whole carriageway: max weight 12000'] })
    const p6 = r.recordPassability['EX-6-C']!
    expect(p6).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', laneEvidence: 'open' })
    expect(p6.reasons).toContain('Restricted for vehicles with characteristics of lorry; whole carriageway: max weight 12000.')
    // Lanes stay open for other vehicles: no contradiction.
    expect(dq.flatMap((f) => f.recordIds)).not.toContain('EX-6-C')
  })

  it('lane-restriction-v2.xml: a weight limit on one lane is a lane restriction, on the whole carriageway a restriction, never a closure', async () => {
    const r = await load('lane-restriction-v2.xml')
    expect(r.profileId).toBe('de-mdm-roadworks-04-00-00')
    const e = event(r, 'EX-7-W')
    expect(e).toMatchObject({ type: 'laneRestriction', typeBasis: 'laneRestriction' })
    expect(e.vehicleScope).toMatchObject({ limited: false, laneRestrictions: [{ lane: 'lane2', maxVehicleWeight: 3.5 }] })
    const p = r.recordPassability['EX-7-W']!
    expect(p).toMatchObject({ classification: 'restricted', routingAction: 'do_not_block', reportedClosure: false })
    expect(p.reasons).toEqual(['Lane restrictions: lane2 max weight 3.5.'])

    // The same roadworks with the limit for the whole carriageway: no lane is left for the heavier vehicles.
    const w = event(r, 'EX-8-W')
    expect(w).toMatchObject({ type: 'restriction', typeBasis: 'weightLimit' })
    expect(w.vehicleScope).toMatchObject({ limited: true, carriagewayMaxWeight: 7.5 })
    const q = r.recordPassability['EX-8-W']!
    expect(q).toMatchObject({ classification: 'restricted', routingAction: 'block_for_vehicles', reportedClosure: false })
    expect(q.reasons).toEqual(['Restricted for vehicles with characteristics of whole carriageway: max weight 7.5.', 'All driving lanes open according to the lane status.'])
    // Neither claims a closure, so nothing contradicts anything.
    expect(r.passability).toHaveLength(0)
  })

  it('closure-with-passage-v2.xml: closed lanes next to a residual width and a weight limit conflict, the same closure without them does not', async () => {
    const r = await load('closure-with-passage-v2.xml')
    expect(r.profileId).toBe('de-mdm-roadworks-04-00-00')
    expect(event(r, 'EX-9-W')).toMatchObject({ type: 'fullClosure', typeBasis: 'laneStatus', laneDetail: { residualRoadWidth: 3.5 } })
    expect(event(r, 'EX-9-W').vehicleScope).toMatchObject({ limited: true, carriagewayMaxWeight: 3.5 })
    for (const id of ['EX-9-W', 'EX-9-C']) expect(r.recordPassability[id], id).toMatchObject({ classification: 'conflicting', routingAction: 'manual_review', laneEvidence: 'closure' })
    const dq = r.passability.filter((f) => f.ruleId === 'DQ-RW-003')
    expect(dq).toHaveLength(1)
    expect(dq[0]).toMatchObject({ recordIds: ['EX-9-W', 'EX-9-C'], classification: 'conflicting', routingAction: 'manual_review' })

    // Without the width and the weight, the lane status confirms the closure.
    expect(r.recordPassability['EX-10-C']).toMatchObject({ classification: 'closed', routingAction: 'block', laneEvidence: 'closure' })
    expect(r.recordPassability['EX-10-W']).toMatchObject({ classification: 'closed', routingAction: 'manual_review' })
    expect(r.passability.filter((f) => f.recordIds.some((id) => id.startsWith('EX-10')))).toEqual([])
  })

  it('every example quoted in the docs matches whole lines of its file', () => {
    const files = new Set(readdirSync(EXAMPLES))
    const marker = /<!-- example: ([\w.-]+) -->\s*\n\s*```xml\n([\s\S]*?)\n\s*```/g
    const lines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    let quoted = 0
    for (const page of readdirSync(DOCS).filter((f) => f.endsWith('.md'))) {
      const md = readFileSync(join(DOCS, page), 'utf8')
      const matches = [...md.matchAll(marker)]
      // A marker whose block does not match the pattern would otherwise be skipped silently.
      expect(matches.length, `${page}: every <!-- example: … --> marker needs a \`\`\`xml block`).toBe(md.split('<!-- example:').length - 1)
      for (const [, file, body] of matches) {
        expect(files.has(file!), `${page} quotes missing ${file}`).toBe(true)
        const source = `\n${lines(readFileSync(join(EXAMPLES, file!), 'utf8')).join('\n')}\n`
        const excerpt = `\n${lines(body!).join('\n')}\n`
        expect(source.includes(excerpt), `${page}: excerpt from ${file} does not match the file`).toBe(true)
        quoted++
      }
    }
    expect(quoted).toBeGreaterThan(0)
  })
})
