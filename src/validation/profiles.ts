// Profile registry. A profile names the data model a feed is expected to follow and carries
// profile-specific checks. These checks are heuristics derived from observed feeds and the
// profile documentation: they are labelled as such and never presented as a full conformance test.

import type { FeedMeta, Finding, RoadEvent } from '../model'
import { notDegreePoints } from '../location/geometry'
import { utmZoneOf } from '../location/projection'
import { LINEAR_EXTENSION_TEXT } from '../records/normalise'

export interface ProfileContext {
  meta: FeedMeta
  events: RoadEvent[]
}

export interface Profile {
  id: string
  label: string
  datexVersion: '2' | '3' | 'any'
  description: string
  /** Score in [0, 1] for automatic selection. */
  detect(ctx: ProfileContext): number
  checks(ctx: ProfileContext): Finding[]
}

const WORKS = new Set(['MaintenanceWorks', 'ConstructionWorks', 'Roadworks'])

/**
 * True for a gmlLineString srsName the MDM profile allows: ETRS89 or WGS 84 as geodetic
 * coordinates, optionally with an EPSG code. Projected systems such as ETRS89 / UTM are not allowed.
 */
export function isGeodeticSrs(srsName: string): boolean {
  if (utmZoneOf(srsName)) return false
  return /ETRS\s*89|WGS\s*84|EPSG\s*:{0,2}\s*(4326|4258)\b/i.test(srsName)
}

const generic = (v: '2' | '3'): Profile => ({
  id: `datex2-v${v}`,
  label: `DATEX II v${v} (generic)`,
  datexVersion: v,
  description: `Generic DATEX II v${v} situation publication. No profile-specific rules.`,
  detect: ({ meta }) => (meta.datexVersion === v ? 0.1 : 0),
  checks: () => [],
})

export const PROFILES: Profile[] = [
  {
    id: 'de-mdm-roadworks-04-00-00',
    label: 'MDM roadworks profile 04-00-00 (DE)',
    datexVersion: '2',
    description:
      'German MDM "Datenmodell für Baustellen" 04-00-00 on DATEX II v2.3, with laneStatusCoded / extendedLaneStatusCoded in impactExtension. Checks are heuristic.',
    detect: ({ meta, events }) => {
      if (meta.datexVersion !== '2') return 0
      let s = 0
      if (/^DE-MDM/i.test(meta.nationalIdentifier ?? '')) s += 0.6
      if (events.some((e) => e.laneCodes.length)) s += 0.3
      if (meta.extensions.some((x) => x.container === 'impactExtension')) s += 0.1
      return s
    },
    checks: ({ events }) => {
      const out: Finding[] = []
      for (const e of events) {
        if (e.recordType && WORKS.has(e.recordType) && !e.laneCodes.length)
          out.push({
            ruleId: 'MDM-H01',
            severity: 'info',
            layer: 'profile',
            message: `${e.recordType} record without laneStatusCoded.`,
            explanation: 'Heuristic: in MDM roadworks feeds, works records usually describe the lane layout. Without it, lane closures cannot be compared.',
            situationId: e.situationId,
            recordIds: [e.id],
            xmlPath: e.xmlPath,
          })
        if (e.recordType === 'RoadOrCarriagewayOrLaneManagement' && !e.causeRecordIds.length)
          out.push({
            ruleId: 'MDM-H02',
            severity: 'info',
            layer: 'profile',
            message: 'Traffic management record without a managedCause link.',
            explanation: 'Heuristic: MDM closure records normally point to the works record that causes them. Without the link, the closure cannot be checked against the lane layout.',
            situationId: e.situationId,
            recordIds: [e.id],
            xmlPath: e.xmlPath,
          })
        const bad = notDegreePoints(e.referencePoints)
        if (bad.length)
          out.push({
            ruleId: 'MDM-H03',
            severity: 'warning',
            layer: 'profile',
            message: `Point coordinates are not decimal degrees, e.g. latitude ${bad[0]![0].toFixed(2)}, longitude ${bad[0]![1].toFixed(2)} (${bad.length} of ${e.referencePoints.length} points).`,
            explanation:
              'Profile requirement (MDM 04-00-00, sections 3.1.2, 3.2.2, 3.3.3 and annex A.6): the latitude and longitude of a point are geodetic ETRS89 decimal degrees, and projected coordinates must be converted first. Values outside ±90 / ±180 are projected metres. The schema accepts them, because it types latitude and longitude as float.',
            remedy: 'Publish latitude and longitude in decimal degrees (ETRS89, or WGS 84 without conversion).',
            situationId: e.situationId,
            recordIds: [e.id],
            xmlPath: e.xmlPath,
          })
        const srs = (e.gmlSrsNames ?? []).filter((s) => !isGeodeticSrs(s))
        if (srs.length)
          out.push({
            ruleId: 'MDM-H04',
            severity: 'warning',
            layer: 'profile',
            message: `gmlLineString srsName ${srs.map((s) => `"${s}"`).join(', ')} is not ETRS89 or WGS 84.`,
            explanation:
              'Profile requirement (MDM 04-00-00, section 3.1.4 and annex A.6): the srsName of a gmlLineString is ETRS89 or WGS84, optionally with an EPSG code, and its coordinates are geodetic. A projected system such as ETRS89 / UTM (EPSG:25832) is not allowed; the coordinates must be converted first. The viewer still reprojects and draws the line.',
            remedy: 'Publish the posList in ETRS89 or WGS 84 degrees (latitude, longitude) and set srsName to match.',
            situationId: e.situationId,
            recordIds: [e.id],
            xmlPath: e.xmlPath,
          })
      }
      return out
    },
  },
  {
    id: 'nl-ndw-v3',
    label: 'NDW situation feeds (NL, DATEX II v3)',
    datexVersion: '3',
    description: 'DATEX II v3 situation publications with NDW extensions (nlExtensions, nlxExtensions). Checks are heuristic.',
    detect: ({ meta }) => {
      if (meta.datexVersion !== '3') return 0
      let s = 0
      if (meta.nationalIdentifier === 'NDWNL') s += 0.6
      if (meta.namespaces.some((n) => /\/nlx?Extensions$/.test(n.uri))) s += 0.3
      return s
    },
    checks: ({ events }) =>
      events
        .filter((e) => !e.locationMethods.includes('gmlLineString') && e.locationMethods.some((m) => m.startsWith('alertC')))
        .map((e) => ({
          ruleId: 'NDW-H01',
          severity: 'info' as const,
          layer: 'profile' as const,
          message: 'Record has an AlertC location but no gmlLineString.',
          explanation: 'Heuristic: NDW situation feeds usually add a gmlLineString to every linear location. This record can only be located by decoding AlertC.',
          situationId: e.situationId,
          recordIds: [e.id],
          xmlPath: e.xmlPath,
        })),
  },
  {
    id: 'de-mdm-traffic-messages-01-00-00',
    label: 'MDM Verkehrsmeldungen 01-00-00 (DE)',
    datexVersion: '2',
    description:
      'German MDM "Datenmodell für Verkehrsmeldungen" 01-00-00 on DATEX II v2.1. Its georeferencing table is binding: a linear location may only use a method the table marks. Checks are heuristic. Selected by hand, never automatically: the feeds seen so far carry nothing that identifies this profile.',
    detect: () => 0,
    checks: ({ events }) =>
      events
        .filter((e) => e.locationMethods.includes(LINEAR_EXTENSION_TEXT))
        .map((e) => ({
          ruleId: 'VM-H01',
          severity: 'warning' as const,
          layer: 'profile' as const,
          message: 'Linear location given as coordinate text in linearExtension.',
          explanation:
            'Heuristic: the georeferencing table of this profile marks no coordinate-based method for linear locations, and its linearExtension defines only extendedLinear and openlrExtendedLinear. The schema accepts this text only through a wildcard that does not check its content. Points of a linear location belong in extendedLinear (ISO 19148, methodName ByPoints), as referents with coordinates.',
          situationId: e.situationId,
          recordIds: [e.id],
          xmlPath: e.xmlPath,
        })),
  },
  generic('2'),
  generic('3'),
]

export function detectProfile(ctx: ProfileContext): Profile {
  let best = PROFILES[PROFILES.length - 1]!
  let bestScore = -1
  for (const p of PROFILES) {
    const s = p.detect(ctx)
    if (s > bestScore) {
      best = p
      bestScore = s
    }
  }
  return best
}

export function profileById(id: string): Profile | undefined {
  return PROFILES.find((p) => p.id === id)
}
