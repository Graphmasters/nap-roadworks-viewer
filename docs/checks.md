# Checks

The viewer works through a file in layers. Each layer reports on its own, so you can tell an XML error
from a schema error, a profile deviation or a contradiction in the content.

## XML

The file is read as a stream in a Web Worker, so even large feeds open quickly; a feed with 61,000
records and 209 MB of XML (16 MB gzipped) works in the browser. If the XML is not well-formed, the
viewer reports the first error with line and column (`XML-001`) and shows the situations it read before
that point. DTDs and external entities are never resolved; a `DOCTYPE` is reported (`XML-002`).

## DATEX II detection

- Version (v2 or v3) and `modelBaseVersion`.
- Publication type, publication time and creator.
- Whether the payload is wrapped in a SOAP envelope.
- `DTX-001`: no DATEX II namespace; `DTX-002`: a publication type the viewer does not extract records
  from; `DTX-003`: a publication without situations.

## XSD validation

Real schema validation with libxml2 (WebAssembly) against XSD files you select; see
[XSD validation](usage.md#xsd-validation). Until you run it, the report says "not performed" instead of
pretending the file is valid.

## Profile checks

Profile detection with heuristic rules for:

- the German roadworks profile (MDM roadworks profile 04-00-00, *Baustellenprofil*), for example
  records without `laneStatusCoded` (`MDM-H01`) or traffic-management records without a
  `managedCause` link (`MDM-H02`). Two checks follow the profile's georeferencing rules: a point whose
  latitude or longitude is not in decimal degrees, e.g. projected metres (`MDM-H03`, warning), and a
  `gmlLineString` whose srsName is not ETRS89 or WGS 84, e.g. `EPSG:25832` (`MDM-H04`, warning). The
  profile requires geodetic coordinates (sections 3.1.2, 3.1.4, 3.2.2, 3.3.3 and annex A.6). The schema
  accepts both cases, so XSD validation does not report them;
- Dutch situation feeds (DATEX II v3), for example records with an ALERT-C location but no
  `gmlLineString` (`NDW-H01`, information);
- the German traffic-message profile (MDM Verkehrsmeldungen 01-00-00). It is never detected
  automatically, so pick it in the report. A linear location whose coordinates are plain text in a
  `linearExtension` is flagged (`VM-H01`), because that profile's georeferencing table marks no
  coordinate-based method for linear locations.

Other feeds get a generic DATEX II v2 or v3 profile without profile-specific checks.

They come from the profile documentation and observed feeds and are labelled as heuristics. They are
no conformance test; use XSD validation for schema conformance.

## Extensions

The official DATEX II extension mechanisms (v2 `…Extension`, v3 `_…Extension`) are listed apart from
other namespaces, with element counts.

## Records

Every `situationRecord` is normalised to one model: type, validity, management type, cause links,
lane status and location methods. Checks on this level include:

| Rule | Checks |
|---|---|
| `SEM-001`, `SEM-005` | Record id used twice in a situation, or in several situations |
| `SEM-002`, `SEM-003`, `SEM-004` | End before start, record ended before the publication time, missing start time |
| `LOC-001` | *Location not drawable*. The note says why, e.g. a location method the viewer does not decode (ALERT-C, TPEG, a coded linear element, an area without a `gmlMultiPolygon`, a point along a linear element, binary OpenLR), an OpenLR point or area location, an OpenLR line with fewer than two points, invalid WGS 84 points or all points at one position, a `LinearElementByPoints` in which no point has valid coordinates, or no location reference with coordinates at all |
| `LOC-002` | *Approximate location*: point coordinates or a display point only, a straight line through OpenLR points, or a zero-length `gmlLineString` drawn as a point |
| `LOC-003` | *Location warnings*, e.g. a `LinearElementByPoints` without a valid start or end point, or with `fromPoint`/`toPoint` outside the element |
| `LOC-004` | `gmlLineString` positions read as "lon lat": one finding for the whole file, because the axis order is decided once per file (also raised when you set "lon lat" by hand) |
| `LOC-005` | `gmlLineString` labelled EPSG:25832 or EPSG:25833 whose coordinates are degrees, not metres. The label contradicts the values, so the line is neither drawn nor checked for RTTI indicators |
| `LANE-001` … `LANE-003` | Unknown lane-status symbols, basic and extended lane status disagree, more lanes restricted than exist |
| `REF-001` … `REF-004` | `managedCause` link (v2: its `id`, v3: the `id` of its `objectReference`) not in the file, cyclic cause links, cause in another situation, cause that is the `overallSituation` of a situation (information: the link resolves, and the viewer shows that record but does not analyse it) |
| `DQ-RW-001`, `DQ-RW-002` | Closures that contradict their lane evidence: a closure whose cause only bans stopping or parking, or a closure whose lane status keeps all lanes open, or lanes open in both directions, without a `forVehiclesWithCharacteristicsOf` that names the vehicles. A restriction with `forVehiclesWithCharacteristicsOf` is not checked; a restriction that reports a closure and has only a weight limit for the whole carriageway is checked like any closure; a weight limit without a closure claims nothing to check ([details](passability.md#contradictions)) |
| `DQ-RW-003` | Closed lanes that the same record contradicts: the lane status closes all lanes, but a residual road width or a maximum vehicle weight above zero says that vehicles can pass. Marks the lane status record and the closures it confirms as conflicting ([details](passability.md#dq-rw-003-closed-lanes-with-a-stated-passage)) |

## OpenLR

The viewer reports whether the feed carries OpenLR, per record and in total. Structured OpenLR is
decoded: DATEX II v3 `openlrLinear` and `openlrPointLocationReference`, v2 `openlrExtendedLinear` and
`openlrExtendedPoint`. The inspector lists the location reference points with coordinates, FRC, form of
way, bearing, lowest FRC to next point, distance to next point and offsets; the map marks them for the
selected record. When a record has no `gmlLineString` or `LinearElementByPoints` line, the map draws
one structured OpenLR line as straight segments between its points, if they are valid WGS 84 positions
and not all at one position (see [Map](usage.md#map)). That line is marked approximate (`LOC-002`) and
is also used for road matching. OpenLR point locations are only marked.

The road classes (FRC, LFRCNP) are shown as published. What each FRC covers depends on the map data the
publisher encoded against, so the viewer does not map them to OSM road classes; the inspector lists the
OSM road class hierarchy next to them for comparison.

Structured OpenLR references are checked; `OLR-001` and `OLR-002` check the coordinates as WGS 84
decimal degrees:

| Rule | Checks |
|---|---|
| `OLR-001`, `OLR-002` | Latitude or longitude missing, not a number, 0/0 or not a WGS 84 position in decimal degrees (e.g. projected metres) |
| `OLR-003` | Points that fit the record's other geometry only with latitude and longitude swapped |
| `OLR-004` | A point farther from the record's other geometry than the OpenLR path length (at least 15 km) plus 1 km |
| `OLR-005` | Straight distance between two points more than 10 % plus 50 m longer than the stated distance to the next point |
| `OLR-006` | Incomplete or inconsistent reference |

"Other geometry" is the line the map draws from the record's `gmlLineString` or, without one, from its
`LinearElementByPoints` (cut to `fromPoint`/`toPoint`), plus the record's point coordinates and display
points. A zero-length `gmlLineString` and the line through the OpenLR points never count.

Binary OpenLR is detected, not decoded.

## RTTI 5-Star

Per criterion, the highest level of the TISA RTTI 5-Star Rating Specification the file allows. See
[RTTI 5-Star ceilings](rtti.md).
