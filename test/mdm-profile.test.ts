import { describe, expect, it } from 'vitest'
import { analyseDatex, sourceFromBytes } from '../src/index'
import { isGeodeticSrs } from '../src/validation/profiles'
import { v2Doc, v2Record, v2Situation } from './fixtures'

// Projected metres in the latitude and longitude elements of a point (the MDM 04-00-00 profile
// requires ETRS89 decimal degrees there).
const metres = '<pointByCoordinates><pointCoordinates><latitude>5775922.173775276</latitude><longitude>565228.5374484508</longitude></pointCoordinates></pointByCoordinates>'
const degrees = '<pointByCoordinates><pointCoordinates><latitude>52.1299</latitude><longitude>9.9529</longitude></pointCoordinates></pointByCoordinates>'

const utmLine = (srs: string) =>
  `<linearExtension><linearExtended><gmlLineString><srsName>${srs}</srsName><posList>549204.149 5798836.788 549217.596 5798829.945 549246.988 5798816.131</posList></gmlLineString></linearExtended></linearExtension>`
const degreesLine = (srs: string) =>
  `<linearExtension><linearExtended><gmlLineString><srsName>${srs}</srsName><posList>52.1 9.9 52.2 10.0</posList></gmlLineString></linearExtended></linearExtension>`

async function analyse(location: string, profileId?: string) {
  const doc = v2Doc(v2Situation('P-1', v2Record('P-1-W', location)))
  return analyseDatex(sourceFromBytes(doc), profileId ? { profileId } : {})
}

describe('isGeodeticSrs', () => {
  it('accepts ETRS89 and WGS 84 names, with or without an EPSG geographic code', () => {
    for (const s of ['WGS84 EPSG 4326', 'WGS 84', 'EPSG:4326', 'urn:ogc:def:crs:EPSG::4326', 'ETRS89', 'ETRS89 EPSG 4258'])
      expect(isGeodeticSrs(s), s).toBe(true)
  })

  it('rejects projected systems, including ETRS89 / UTM, and other coordinate reference systems', () => {
    for (const s of ['EPSG:25832', 'ETRS89 EPSG 25832', 'EPSG:25833', 'urn:ogc:def:crs:EPSG::25832', 'EPSG:31467'])
      expect(isGeodeticSrs(s), s).toBe(false)
  })
})

describe('MDM profile check MDM-H03: point coordinates that are not decimal degrees', () => {
  it('flags projected metres and gives the reason on the record that is not drawn', async () => {
    const r = await analyse(metres)
    expect(r.profileId).toBe('de-mdm-roadworks-04-00-00')
    const h3 = r.findings.find((f) => f.ruleId === 'MDM-H03')!
    expect(h3.recordIds).toEqual(['P-1-W'])
    expect(h3.severity).toBe('warning')
    expect(h3.message).toContain('latitude 5775922.17')
    expect(h3.explanation).toContain('3.1.2')
    const loc = r.findings.find((f) => f.ruleId === 'LOC-001')!
    expect(loc.explanation).toContain('are not decimal degrees')
    expect(loc.explanation).toContain('This is an error in the feed.')
    expect(loc.explanation).not.toContain('limitation of the viewer')
    expect(r.events[0]!.geometry).toBeUndefined()
  })

  it('does not flag decimal degrees, which are drawn', async () => {
    const r = await analyse(degrees)
    expect(r.findings.some((f) => f.ruleId === 'MDM-H03')).toBe(false)
    expect(r.findings.some((f) => f.ruleId === 'LOC-001')).toBe(false)
    expect(r.events[0]!.geometry?.type).toBe('Point')
  })

  it('is not checked under a generic DATEX II profile', async () => {
    const r = await analyse(metres, 'datex2-v2')
    expect(r.profileId).toBe('datex2-v2')
    expect(r.findings.some((f) => f.ruleId === 'MDM-H03')).toBe(false)
  })
})

describe('MDM profile check MDM-H04: gmlLineString in a projected CRS', () => {
  it('flags an ETRS89 / UTM srsName and still draws the line', async () => {
    const r = await analyse(utmLine('EPSG:25832'))
    const h4 = r.findings.find((f) => f.ruleId === 'MDM-H04')!
    expect(h4.recordIds).toEqual(['P-1-W'])
    expect(h4.severity).toBe('warning')
    expect(h4.message).toContain('"EPSG:25832"')
    const ev = r.events[0]!
    expect(ev.gmlSrsNames).toEqual(['EPSG:25832'])
    expect(ev.geometrySource).toBe('gmlLineString')
    expect(ev.geometry).toBeDefined()
  })

  it('flags the label of a UTM zone written as ETRS89 EPSG code', async () => {
    const r = await analyse(utmLine('ETRS89 EPSG 25832'))
    expect(r.findings.find((f) => f.ruleId === 'MDM-H04')!.message).toContain('"ETRS89 EPSG 25832"')
  })

  it('does not flag a geodetic srsName', async () => {
    for (const srs of ['WGS84 EPSG 4326', 'ETRS89']) {
      const r = await analyse(degreesLine(srs))
      expect(r.findings.some((f) => f.ruleId === 'MDM-H04'), srs).toBe(false)
      expect(r.events[0]!.gmlSrsNames).toEqual([srs])
    }
  })

  it('does not flag a gmlLineString without srsName, which the profile leaves optional', async () => {
    const bare = '<linearExtension><linearExtended><gmlLineString><posList>52.1 9.9 52.2 10.0</posList></gmlLineString></linearExtended></linearExtension>'
    const r = await analyse(bare)
    expect(r.findings.some((f) => f.ruleId === 'MDM-H04')).toBe(false)
    expect(r.events[0]!.gmlSrsNames).toBeUndefined()
  })
})
