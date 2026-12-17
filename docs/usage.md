# Using the viewer

Open [the viewer](https://graphmasters.github.io/nap-roadworks-viewer/) and drop a DATEX II file into
the window, or click **Open DATEX II file…**. Don't have a file yet? See
[Getting a DATEX II file](get-data.md).

## Layout

The window has three panes:

1. **Feed** (left): the report, the RTTI 5-Star panel and the record list with its filters.
2. **Map** (centre): record geometries, OpenStreetMap roads, lane arrows and OpenLR points.
3. **Inspector** (right): details of the selected record or OSM road, in tabs.

Below 900 px width, the layout shows one pane at a time; the **Feed**, **Map** and **Inspector**
buttons in the top bar switch between them.

## Report

The report keeps the layers of the analysis apart, so a problem in one does not hide in another:

1. **XML**: well-formed or the first error with line and column.
2. **DATEX II**: version, `modelBaseVersion`, publication type, publication time and creator, SOAP
   envelope, namespaces, and the axis order of `gmlLineString` positions (you can override it).
3. **XSD validation**: "not performed" until you select schema files (see [below](#xsd-validation)).
4. **Profile (heuristic)**: the detected profile, with a selector to re-run the checks with another.
5. **Extensions**, then the **findings**, grouped by layer (semantics, location, lanes, passability, …).

Each finding names its rule (for example `LOC-002` or `DQ-RW-001`) and links to the affected records.
Click it to select the record and open the right inspector tab. [Checks](checks.md) explains the rules.

## Record list and filters

Every `situationRecord` appears in the list. Only visible rows are rendered, so feeds with 60,000+
records stay fast. Filters:

- **Record type** chips with counts, coloured as on the map: full closure, restriction, partial
  closure, lane restrictions, roadworks and unknown (see [Record type](passability.md#record-type)).
- **Passability**: passable, restricted, closed, conditional, conflicting, unknown (see
  [Passability and contradictions](passability.md)).
- **Location**: on the map, not drawable, OpenLR present.
- **Restriction**: restriction or not, restriction, no restriction, weight or width limit.
  *Restriction* keeps every [restriction](passability.md#restrictions) and any other record that is
  limited to some vehicles: its `forVehiclesWithCharacteristicsOf` names vehicles, or it has a weight
  limit for the whole carriageway (a partial closure, for example, keeps its type); *no restriction*
  keeps all other records.
  *Weight or width limit* keeps every record with a weight or width limit for a lane or for the
  whole carriageway (`maxVehicleWeight` or `minLaneWidth` in a `laneRestriction`), whether the
  record is a restriction, a lane restriction or has another type. The residual height does not
  count.
- **Validity**: any validity, continuous, scheduled (see
  [Continuous or scheduled](passability.md#continuous-or-scheduled)).
- **active now**: records in force at the current time. The filter honours the validity periods,
  recurring times of day, recurring days, weeks and months, exception periods and the status
  `suspended`. A record whose schedule cannot be evaluated stays visible: for example a recurring
  time of day or day of the week when neither the time itself, nor its period's start or end, nor
  the overall window has a UTC offset, or a recurrence the viewer does not evaluate.
- **Lane configuration** (only for feeds with lane status codes): reversible lane, hard shoulder open or
  closed, narrowed or closed lane, parking lane and restrictions, cycleway and pedestrian path open or
  closed. The same icons mark records in the Situation section of the Record tab.
- **Search** over id, situation id, road number and name, description, record type and management
  types.

In the **Restriction** and **Validity** selects, each option except the first one shows how many
records it keeps. Rows carry small tags: **restriction** for a record the *restriction* option keeps,
**limit** for a record the *weight or width limit* option keeps, **schedule** for a scheduled
record. Hover a tag for details.

The filters stay as you set them when you open another file, and the controls show them. Only the
lane configuration chips are cleared, because the lane configurations differ from feed to feed.

Keyboard: ↑ / ↓ move through the list, Esc clears the selection.

## Map

The map shows the records that pass the list filters. Each record is drawn from the best location it
has, in this order:

1. a `gmlLineString`, drawn as a line (ETRS89 / UTM zone 32N or 33N is reprojected to WGS 84 first);
2. a `LinearElementByPoints` in a linear location (`linearWithinLinearElement`): a line through its
   points, cut to the section between its `fromPoint` and `toPoint` (distances measured along the
   points);
3. a `gmlMultiPolygon` (DATEX II v3 `AreaLocation`), drawn as an area: its `gmlPolygon` rings, the
   exterior and any interior rings (ETRS89 / UTM is reprojected; a ring that is not closed is closed
   for drawing, with a warning);
4. a structured OpenLR line whose location reference points are all valid WGS 84 positions (the
   `firstDirection` section first; one of zero length is skipped): straight segments between its
   points, trimmed by its offsets (scaled to that line; offsets that would leave nothing are ignored);
5. a `gmlLineString` whose positions are all the same point, drawn as a point;
6. point coordinates or a display point (`locationForDisplay`, `coordinatesForDisplay`), drawn as
   points. This includes the points of a `LinearElementByPoints` in a `pointAlongLinearElement`: the
   viewer does not compute the point along the element.

The Geometry row of the Record tab says which of these the drawn geometry comes from. It marks steps
4–6 *approximate*: OpenLR carries no road shape between its points, so its line cuts corners. On the
map, these look like any other line or point. OpenLR point locations are not drawn as lines. Records
with nothing to draw are listed with the reason (`LOC-001`). The [location examples](examples.md#locations-in-v3)
show steps 1, 2 and 4 in XML. An area is not matched to OSM roads.

- **Select record** mode (default): click a record on the map to select it. A record drawn as a line
  is matched to OSM roads by itself, and the best way is highlighted.
- **Select OSM road** mode: click a road (zoom ≥ 14) to look it up in OpenStreetMap; its tags appear in
  the inspector.
- Arrows along the selected record show the order of its points. Arrows along the highlighted OSM way
  show the direction it is shown in: the travel direction on a one-way road, otherwise the record's
  direction when that is known. The compass rose in the Lanes and OSM tabs points the same way.
- OpenLR location reference points are marked for the selected record: the first green, the last red,
  joined by a dashed line in their order.

The map position is kept in the URL (`#map=…`), so you can share a view. Nothing about your file is put
in the URL.

## Inspector tabs

| Tab | Shows |
|---|---|
| **Record** | Type, validity and restrictions ([below](#validity-and-restrictions)), management types, cause links, the RSA plan of the works as published (`roadworksLayout`, German roadworks profiles), situation with its other records, location methods, the drawn geometry with its source and confidence (*direct* or *approximate*), and OpenLR references: their points and road classes (FRC, LFRCNP) as published, with the OSM road class hierarchy for comparison. |
| **QA** | Which [RTTI criteria](rtti.md) this record holds down and why, then every finding about the record. |
| **XML** | The original XML of the record or of its whole situation, cut from the file. |
| **Lanes** | DATEX II lane status next to the OSM lane layout of the matched way ([details](matching-lanes.md#lanes)). |
| **Matching** | OSM road candidates with their score components ([details](matching-lanes.md#matching)). |
| **OSM** | Tags of the selected or matched OSM way, each linked to the OSM wiki. |

### Overall record of a situation

The German roadworks profiles may give a situation an `overallSituation` (`situationExtension/situationExtended`),
a record of its own that sums the situation up. It is not in the record list and not drawn with the records.
Open it from the **Situation** section of the Record tab (*Overall record*), or from a cause link that points
to it. The Record tab then shows it like a record, marked *overall record*, and the map highlights its
location with an orange band and fits to it. It has no passability and no checks, so the QA, Lanes and
Matching tabs say they are not available for it. Selecting a record, pressing Esc or opening another file removes the highlight.

### Validity and restrictions

The badge at the top of the **Record** tab shows the record type, for example **Restriction** or
**Lane restrictions** ([Record type](passability.md#record-type)). A record that is not a restriction but
is limited to some vehicles (`forVehiclesWithCharacteristicsOf` names vehicles, or it has a weight
limit for the whole carriageway), for example roadworks with a vehicle selector, a partial closure,
or a closure implied only by its lane status, gets a second badge, **restriction**. The tab then
shows two blocks.

**Restrictions** (when the record names vehicles or limits). For a
[restriction](passability.md#restrictions), the block shows "restricted for vehicles with
characteristics of" above the list of what the record says: vehicle types, load type, criteria such
as gross weight with its operator and, in DATEX II v3, its weight type (for example
`> 12 (maximumPermitted)`), and the weight limit for the whole carriageway. A restriction that
reports a closure and has only that weight limit gets the hint
**forVehiclesWithCharacteristicsOf names no vehicles** above that lead-in: they are read from the
weight limit, which does not name them. A closure
(`roadClosed`, `carriagewayClosures`) that is no restriction gets the badge **All traffic**. The block also shows the residual height and the
vehicles involved. A vehicle selector with content the viewer does not read, for example DATEX II v3
`emissions`, adds the row "Vehicle criteria: not interpreted"; the record is still a restriction.

Under the sub-heading **Weight and width limits**, a small table lists the limits by lane (lane or
whole carriageway, maximum weight, minimum width). The table leaves out a weight-only entry for the whole carriageway
when it is the only entry with a whole-carriageway weight, because the row "Max weight, whole
carriageway" already shows it; with several such weights, it lists all of them, because that row
shows only the smallest. Weights are shown as published, without a unit
([why](limitations.md#vehicles-and-validity)). Comments of the type `heavyDutyTransportRestriction`
or `additionalRestriction` appear in the block too.

**Validity**: the status in words, a badge **Continuous** or **Scheduled**, the overall window with
its duration, the explicit periods (merged where they touch or overlap), recurring periods, and
exceptions as "Except: …". A badge says whether the record is **In force now**, **Not in force
now**, or **Schedule not evaluated** when a time cannot be read, when a recurring time or day has
no UTC offset (neither its own, nor its period's, nor the overall window's), or when the answer
depends on a recurrence the viewer does not evaluate.

The overall window and the explicit periods are shown in UTC; hover one to see it as published.
Recurring times of day are shown as published, with their UTC offset when the feed writes one, for
example `Mon–Fri 22:00+02:00–06:00+02:00`. Recurrence elements the viewer reads but does not
evaluate are shown with "(not evaluated)", for example "special days (not evaluated)".

## XSD validation

Real schema validation runs in your browser with libxml2 compiled to WebAssembly. The viewer downloads
no schema by itself.

1. Get the XSD files of the DATEX II version or profile your feed uses (see
   [Schemas and profiles](get-data.md#schemas-and-profiles)) and unpack them.
2. In the report, section **3 · XSD validation**, click **Validate against XSD files…**.
3. Select the main schema **together with all files it imports or includes** (multi-select). The viewer
   takes the file that no other file references as the main schema.
4. The result shows *valid* or the number of errors with line numbers (the first 100 are listed), and
   which schema was used.

XSD validation loads the whole document into memory; files up to 400 MB are accepted.

## Dark mode, motion and privacy

Dark mode follows your system setting, and motion is reduced when your system asks for it. The map
credits link to the Impressum and to a **Privacy** dialog that lists every service your browser
contacts; see [Privacy](privacy.md).
