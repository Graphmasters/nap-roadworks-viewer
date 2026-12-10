# Limitations

What the viewer does not do should be as clear as what it does.

!!! warning "In short"
    - **One file, no history.** No statement on update cycle, timeliness or availability.
    - **Ceilings, not ratings.** RTTI star levels are upper bounds from selected criteria, not an
      official TISA rating.
    - **Scores rank.** Matching scores rank candidates; they are not probabilities.
    - **Review, not verdict.** A flagged contradiction calls for review; it proves no error.

## Location referencing

A `gmlLineString` (v2 `linearExtension`, v3 `LinearLocation`) in WGS 84 degrees is drawn as a line.
A `gmlLineString` in ETRS89 / UTM zone 32N or 33N (`srsName` EPSG:25832 or EPSG:25833, metres) is
reprojected to WGS 84 and drawn the same way. ETRS89 and WGS 84 differ by less than a metre, so the
result is taken as WGS 84. Other projected coordinate systems are not reprojected: such a line is
counted as a polyline for RTTI but not drawn, and its direction and accuracy are not checked.
Some publishers, the Hamburg feed among them, write the same coordinates as a plain `lat lon` list in
the text of a v2 `linearExtension` instead of a `posList`; those are drawn as a line too.
A record without one is drawn from the `LinearElementByPoints` of a linear location: a line through
its points, cut to `fromPoint`/`toPoint`, with distances measured along the points. A
`LinearElementByPoints` in a `pointAlongLinearElement` is not drawn as a line, because the point along
it is not computed; its points are drawn as points when the record has no line. ALERT-C, TPEG and coded linear-element references
are listed, not decoded. A DATEX II v3 `gmlMultiPolygon` (`AreaLocation`) is drawn as an area; it is
not matched to OSM roads and does not count as a polyline for RTTI. See [Map](usage.md#map) for the
full order.

Structured OpenLR lines and points are decoded, and their points are marked for the selected record.
OpenLR areas are only recognised. OpenLR carries no road shape between its points: a decoder finds the
shortest path in its own map. The viewer has no such decoder, so a record with no other line is drawn
as straight segments between the points of one OpenLR line whose points are valid WGS 84 positions,
trimmed by its offsets. That line cuts
corners, and road matching runs against it as it is. The geometry is chosen before the checks run, so
a record whose OpenLR fails `OLR-003` or `OLR-004` but has correct point coordinates is still drawn as
the OpenLR line. Binary OpenLR is not decoded.

OpenLR road classes (FRC, LFRCNP) are shown as published and not mapped to OSM road classes, because
publishers define them against different map data.

For the [RTTI indicators](rtti.md), only a `gmlLineString` or a structured OpenLR line counts as a
polyline ([conditions](rtti.md#criteria-checked-in-the-file)). A line drawn from a
`LinearElementByPoints` does not count.

The `posList` axis order is "lat lon" per EPSG:4326. "lon lat" files are detected from explicit
latitude/longitude points of the same records, or can be set by hand in the report.

## Profile checks are heuristic

They come from the profile documentation and observed feeds. They are no conformance test. Use
[XSD validation](usage.md#xsd-validation) for schema conformance.

## OSM ids from tiles

OpenFreeMap tiles are built with planetiler, which encodes `osmId × 10 + type`. Features merged from
several ways are common even at zoom 14, and their id names only the first way. For those, the viewer
looks up the clicked way by location, and matching splits them into their ways
([details](matching-lanes.md#merged-tile-features)).

## Matching

Matching uses the z14 tile geometries along the record, up to 150 tiles. The score ranks candidates;
it is not a calibrated probability. If all lookups for the individual ways of a merged feature fail, the
merged feature is kept and marked as such.

## Lanes

OSM lane tags describe the usual layout and DATEX II a temporary one. A difference is a hint, not an
error. The direction mapping between DATEX II and OSM is not verified.

The XSD of the German roadworks profile leaves the meaning of a lane status code to an agreement. The
viewer follows the MDM profile as `lane-status-viewer` decodes it, and reads `w` as a reversible
lane that both directions use in turn.

DATEX II v3 has no lane status. For a v3 record the viewer reads only the lane counts of the impact
([details](passability.md#lane-counts-datex-ii-v3)). Its lane numbers and `laneUsage` values are
shown and checked against the reference profile, but they are not compared with OSM lanes and do not
decide passability: a lane named in a works record is affected, not necessarily closed.

## Overall record of a situation

The German roadworks profiles may add an `overallSituation` to a situation (`situationExtension/situationExtended`).
It is a situation record of its own. The viewer reads it like a record and shows it in the inspector, with its
location highlighted on the map while it is open ([usage](usage.md#overall-record-of-a-situation)). It is not
listed, not drawn with the records, not counted by the RTTI indicators and not checked: it has no
passability, and a cause link to it is reported as `REF-004`, not judged.

## Vehicles and validity

- **Weights as published.** The German roadworks profiles define `maxVehicleWeight` in tonnes, but
  some feeds publish kilograms (`12000.0` next to a text that says 12 t). The viewer shows the number
  as published and assumes no unit.
- **Closure plus weight limit is an inference.** A closure together with a weight limit for the whole
  carriageway (`laneRestriction` with `allLanesCompleteCarriageway`) is read as a
  [restriction](passability.md#restrictions) for the vehicles above the limit. The profile schema
  documents no such combination; the reading comes from published feeds that pair the two with a
  text like "closed for vehicles over 12 t". The weight does not replace
  `forVehiclesWithCharacteristicsOf`: when the lane status keeps all lanes open (or lanes open in both
  directions), such a closure gets `DQ-RW-002`.
- **Lane restrictions do not change a closure.** A weight or width limit for a single lane is a
  [lane restriction](passability.md#lane-restrictions). It does not make a closure a restriction.
  The residual height (the largest height that can pass) and the vehicles involved in an incident
  are shown, but do not make a restriction either.
- **Closed lanes with a stated passage are only flagged.** A lane status that closes all lanes next
  to a residual road width or a maximum vehicle weight above zero is reported as
  [`DQ-RW-003`](passability.md#dq-rw-003-closed-lanes-with-a-stated-passage). The viewer reads the
  width and the weight as a statement that vehicles can pass. Some publishers may copy the limits of
  a construction phase into a phase that closes the road, so the closed lanes can be the correct
  statement; the viewer cannot tell and asks for a manual review. It compares the statements of the
  record that shows the closed lanes and of the closure record, not those of other records in the
  situation, and it does not read other fields, such as the remaining capacity, as a passage.
- **A weight limit for the whole carriageway is a restriction, but a closed lane wins.** Without a
  closure, the limit applies to every lane, so no heavier vehicle can use the road: the record is a
  [restriction](passability.md#record-type). That reading rests on the profile's description of
  `allLanesCompleteCarriageway` as a general restriction for the whole carriageway. A record that
  already has a partial-closure management type or closes lanes keeps its type (a full closure
  stays a full closure, a partial closure stays a partial closure); the weight is shown next to it
  and the Restriction filter keeps the record. A partial closure with such a weight is still
  blocked for the heavier vehicles, because the limit holds on the lanes that stay open. Several
  such limits on one record: the smallest counts. A width limit for the whole carriageway is a lane
  restriction.
- **Unread selectors still count.** A `forVehiclesWithCharacteristicsOf` with content the viewer
  does not read (for example DATEX II v3 `emissions`, or only extensions) still makes the closure a
  restriction. Its summary line ends with "criteria not interpreted", and the inspector shows the
  row "Vehicle criteria: not interpreted".
- **Recurring times are not compared.** `DQ-RW-001`, and the test whether a cause's open lanes count
  for `DQ-RW-002`, compare the overall windows and the explicit periods of two records. Recurring
  times of day, recurring days, weeks or months, special days and exception periods are not
  compared; the times are assumed to overlap.
- **Passability has no clock.** The classification does not depend on the current time. Only the
  **active now** filter and the badge in the Validity block evaluate the validity at the current time.
- **Week of month is approximate.** The week of the month is the day of the month divided by 7,
  rounded up (days 1 to 7 are the first week), not a calendar week.
- **Offsets.** A recurring time of day without a UTC offset uses the offset of its period's start or
  end, else that of the overall window. Without any offset, the schedule is not evaluated
  ("Schedule not evaluated"). Recurring times that pass midnight (22:00–06:00) count the hours after
  midnight to the previous day when days, weeks or months are given.
- **One offset per recurring time.** A recurring time is evaluated in one fixed UTC offset, taken
  from the time itself, its period or the overall window. Across a change to or from daylight saving
  time, it can be one hour off in the **active now** filter and the Validity block.
- **Times without an offset.** A date-time written without a UTC offset (an overall window or a
  period) is read in the local time zone of the machine that runs the analysis, as the viewer did
  for the overall window before version 2.0.
- **Some recurrences are not evaluated.** `recurringSpecialDay` and the DATEX II v3
  `applicableInstanceOfDayWithinMonth` and `applicableCalenderWeekWithinMonth` are read but not
  evaluated. They make a record scheduled. When only they could decide whether the record is in
  force, the **active now** answer is unknown and the record stays visible. The inspector shows them
  as "… (not evaluated)".
- **Special days.** `recurringSpecialDay` is read in valid and exception periods: in the period
  itself (DATEX II v3) or in `periodExtension/periodExtended` (v2.3). With
  `intersectWithApplicableDays` true (or `1`), the special day narrows every day, week and month
  recurrence of its period: for "Mondays that are public holidays", the **active now** answer is
  unknown on a Monday and no on other days. With `false` (or `0`), the special day is an
  alternative of its own, so inside the period's dates and times of day the answer is unknown unless
  another recurrence of the period applies. When the flag is missing or not a boolean, which the
  schemas do not allow, both readings apply and the answer is unknown wherever the special day could
  matter.

## Size

Files are streamed in a Web Worker. A 209 MB (16 MB gzipped) feed with 61,000 records works but needs
several hundred MB of memory. XSD validation loads the whole document (max 400 MB).
