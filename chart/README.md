# Field Atlas map data

The startup map includes `world-land.json`: [Natural Earth 1:110m land](https://github.com/nvkelso/natural-earth-vector/blob/master/geojson/ne_110m_land.geojson), public domain. The online detailed basemap uses the [VersaTiles Shortbread feed](https://tiles.versatiles.org/tiles/osm-vector/tiles.json) (native z0–14), © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Field Atlas uses Web Mercator with wrapping at the date line; sites beyond 85.05° N/S remain available in Find. After `npm ci`, `node scripts/vendor-maplibre.mjs` reproduces the self-hosted MapLibre engine, module worker, CSS and BSD license. The separate ocean-mask/vector decoder is built with `node scripts/bundle-field-vector.mjs`; notices are in `vendor/field-vector-LICENSE.txt`. No remote scripts, fonts, glyphs or worker blobs are required for the chart.

Basemap place labels follow the browser's preferred languages in order, falling back to each place's default `name`. Translations vary by feature: the `place_labels` layer carries fields such as `name_en`, `name_sr-Latn`, `name_zh-Hans` and `name_zh-Hant`, not raw OSM `name:…` tags. Label selection uses the tile already on the device; it does not request translations or change private dive or site names.

The map shows the linked OpenStreetMap credit for at least five visible seconds at startup. **Settings → About & credits** always includes the contributors, licence, tile provider and chart details. See the [OSMF interactive map guidelines](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines#Interactive_maps) and [VersaTiles terms](https://versatiles.org/terms/).

At regional camera zooms **2 to below 4**, the map paints land and sea from the same Shortbread ocean polygons used to clip the depth colours. This brings bays, islands and headlands into the continental view without showing roads or labels, increasing NOAA resolution, or requesting finer child tiles. Regional and depth tiles both round the camera zoom to the nearest XYZ level. The land silhouette can appear before the depth grid arrives. Zoom 4 and above keeps the detailed vector basemap; the bundled Natural Earth overview remains underneath. A bound, approved offline library can open a previously visited area from cached tiles, but the overview alone is not evidence that depth coverage is ready.

Contour lines use the source grid's depth interval, not the selected colour limits. Before building a mesh, the chart checks the measured range across the tile and its loaded neighbours. If no contour level can be crossed, no worker job is needed. A newly loaded neighbour can still introduce a line across a tile edge.

### Optional undersea landmarks

IHO-IOC GEBCO Gazetteer of Undersea Feature Names, [www.gebco.net](https://www.gebco.net/data-products/undersea-feature-names). SCUFN maintains the names; GEBCO links to the [official NOAA/IHO DCDB FeatureServer](https://services2.arcgis.com/C8EMgrsFcRFL6LrL/arcgis/rest/services/Undersea_Features/FeatureServer). Its [item terms](https://noaa.maps.arcgis.com/home/item.html?id=f09d579c68b84c5184fef1ac69ea7b24) request the citation above when reproducing the data in products. The Gazetteer is not DiveAtlas code or the GEBCO bathymetric grid.

`undersea-landmarks.json` is a 2026-12-10 snapshot: 5,357 distinct feature IDs from the three geometry layers. To refresh, run `python scripts/build-undersea-landmarks.py` in a Python environment with Shapely 2. The generator requests only public records in WGS84 and applies the service's `NAME` + `TYPE` label rule. It keeps one label per ID: a supplied point where possible, otherwise the midpoint along the longest line part or a point inside the largest polygon part, accounting for the date line. For example, [feature 1870](https://services2.arcgis.com/C8EMgrsFcRFL6LrL/arcgis/rest/services/Undersea_Features/FeatureServer/1/query?where=FEATURE_ID%3D1870&outFields=NAME%2CTYPE%2CFEATURE_ID&outSR=4326&f=pjson) is `Mariana` + `Trench`, a 53-vertex line from 143.5° E, 24.5° N to 141.5° E, 11° N. Its label sits on that line near 147.81° E, 16.74° N, not at Challenger Deep. Labels are not extents, navigation aids, or claims of survey accuracy.

Long trenches, ridges and rises enter at z0 (at least 1,000 km of supplied line) or z2 (400 km). Other ridges and broad features enter at z4, seamounts and canyons at z6, smaller features at z7. MapLibre suppresses colliding names, including conflicts with basemap place labels. Only the switch requests the worldwide file, from DiveAtlas; it is not precached with the shell and does not require the Gazetteer service at runtime.

### Optional dive centres and access points

Two independent switches reveal **Dive centres** and **Shore entries & boat departures** from zoom 8. The [coverage, source notices and downloadable data](dive-facilities/v1-20261212/credits.html) distinguish OSM-tagged facilities from Wikivoyage waypoints. The map requests only an enabled layer's small index and occupied 2° cells in view. Versioned tiles share the public chart cache; they are not shell assets and never require a runtime query to an operator or directory.

To reproduce v1, download [Scuba Guide's licensed CSV](https://scuba.guide/spots/data/osm-dive-features.csv) and run `python scripts/build-dive-facilities.py <csv-path>`. The builder pins its SHA-256 and keeps only explicit centre tags and individually reviewed entry objects; the separate Cape Peninsula adaptations have permanent source links. Publish a new version when data change so offline tiles cannot change meaning.

### Optional wrecks

The [general wreck catalogue](wreck-dives/v7-20261213/credits.html) includes register-only and unnamed records, whether or not they are dive sites. Below zoom 8, versioned summary tiles count all plotted records in small screen-sized cells; singleton cells keep the wreck and its sources. From zoom 8 the map uses 1° detail tiles and groups overlapping symbols across tile boundaries. Groups anchor on actual observations, not averaged or inferred locations. Logbook flags never contribute.

Build a new immutable edition with `python scripts/build-wreck-dives.py <submersion-open.json> <scuba-guide.csv> --output <new-directory>`. The builder verifies the snapshot hashes, generates all detail tiles, and builds every summary tier from those same points. The active renderer, credits and shell must refer to the same edition. It does not substitute older tiles when the new edition is unavailable offline.

Vessel history, name, loss date, heritage or burial status, diving restrictions and permits are **not** publication vetoes. A pin requires a reusable observation of the wreck itself. A guide's entry, a mooring, the centre of an OSM way or a reported-loss area is not a hull point. Source withholding and actual hazards remain nonspatial. The two OSM extracts are not independent surveys. Shared feature IDs, documented vessel identities and compatible cross-register observations reconcile records. Identity or position disagreements are labelled when a usable observation remains.

The edition uses prior attributed observations, publicly documented visitor wrecks, vessel placements in reef inventories, and corroborated register observations. `scripts/review-wreck-surveys.py` reproduces the nonspatial EMODnet/UKHO attribute projection against the pinned Submersion snapshot: a matched loss year, vessel class, recorded cargo, named fix and diver/acoustic/video observation. The incomplete public extracts do not resolve every site's context. An unreviewed record is not a claim that the vessel is unsafe, private, missing or unmappable.

`types` preserves the full ordered array from Submersion whenever a site has a Submersion record. Only Scuba Guide-only records use `[kind]`. `typeSource` identifies the classification record; `positionSource` independently identifies the plotted coordinate record. Neither field adds candidates or changes duplicate matching.

Each mapped wreck gets the sinking ocean liner. It is not a promise of diving access, acceptable risk or survey accuracy.

**Scapa Flow, Orkney:** Each of the seven scheduled fleet wrecks uses a wreck-feature node, not a guide marker or designation area. Karlsruhe's additional dive-site observation is not a second hull. Markgraf's conflicting source loss date is labelled. The [harbour permit](https://www.orkneyharbours.com/documents/dive-permit-request) includes owner permission for **Brummer, Dresden and Cöln**; **Karlsruhe, Kronprinz Wilhelm, Markgraf and König** require separate owner permission. The [historic guide](https://scapaflowwrecks.com/wrecks/) is context, not a coordinate source.

Run `python tests/test_wreck_dives.py` to check the builder's classification precedence, including multi-type inputs not present in the screened release.

### Bathymetry

Worldwide depths are fetched on demand from NOAA NCEI in numeric tiles (nearest-neighbour float32 with validity mask), using named primary DEMs rather than blending an unknown vertical datum. ETOPO 2022 is a modelled 15-arc-second grid; selected coastal and local DEMs provide 1- or ⅓-arc-second cells. Both colour and the centre readout require a valid submerged sample and the OSM ocean mask. Source spacing is not positional or depth accuracy. A tile request can reveal the viewed area, but contains no logbook, marker or point query. The centre identifies the source and datum; regional and worldwide figures are not interchangeable. The display caps enlargement of each grid and labels out-of-scale readings instead of implying new detail.

For a repeatable public-service check, set `LIVE_OCEAN_TILES=1` and run `npx playwright test field-atlas.spec.js --grep "live NOAA"`. It reads pixels from the real WebGL context in the Atlantic (including the Canary Islands), Pacific, Indian Ocean and Monterey, using no logbook. `node scripts/bench-field-zoom.mjs` replays wheel/button/pinch gestures against a local 252-dive fixture.

### Zoom while the chart is moving

Notched-wheel zoom uses MapLibre's native handler with a faster wheel rate; small trackpad events retain their existing sensitivity. On displays at 1.5× density or higher, two successive animation frames of at least 48 ms during a zoom mark a slow interaction. Subsequent wheel or trackpad bursts within ten seconds use one drawing-buffer pixel per CSS pixel **only during movement**. The first gesture measures at native density, and each completed gesture returns to the current display's full density. Neither the camera, marker positions, source tile resolution nor the depth readout uses this temporary display scale. It does not create another tile cache or download a second resolution.

To measure the gesture rather than navigation, run `node scripts/bench-field-zoom.mjs --coastal --record` to collect only the public tiles visited by the fixed Monterey fixture. Omit `--record` to replay the same bytes from `node_modules/.cache/coastal-zoom/` (120 ms vector/catalog and 300 ms numeric response delays). The browser sends native input to a 960×640 chart with 63 synthetic site markers: two inward gestures and two outward, then two immediate repeats. Each wheel burst sends six 120-pixel ticks at 75 ms intervals; a trackpad burst sends 32 three-pixel deltas at 12 ms intervals. `--half-wheel` compares approximately the same travel using three faster ticks; `--profile` samples the warm main thread. `BENCH_DPR=2` uses a high-density drawing buffer; `BENCH_REV=6d30440` substitutes the released cartography module. When adding a new viewport or revising the gesture, record any missing public responses before replaying.

Warm medians from eight gestures in Chromium WebGL2 on Windows/ANGLE **SwiftShader**, released → changed. Sharp detail is a rendered frame at the final camera, with all visible target XYZs present **and the native drawing-buffer width restored**.

| Input and display | First camera movement | p95 gap between moving frames | Sharp final detail |
|---|---:|---:|---:|
| Wheel, 1×, about one level (6 → 3 ticks) | 76 → 85 ms | 24 → 24 ms | 635 → 416 ms |
| Wheel, 2×, about one level (6 → 3 ticks) | 78 → 83 ms | 67 → 24 ms | 762 → 642 ms |
| Trackpad, 2×, identical input | 29 → 38 ms | 70 → 27 ms | 1134 → 682 ms |

With **identical six-tick input** at 1×, the camera crossed one level at 517 → 311 ms, travelling about 1.07 → 2.12 levels in total. First movement did not materially improve. At 2× the same six ticks reached the farther endpoint with smoother motion (67 → 26 ms p95), but the native-sharp frame came at 762 → 867 ms: the chart restores its full density at MapLibre's `zoomend`, not on the last wheel event. The matching-range 2× wheel and trackpad had median counts of 11 → 0 and 18 → 0 moving-frame gaps over 50 ms respectively. Fast 1× rendering did not take the adaptive path.

The immediate repeats on the same levels created **zero bathymetry bitmaps**; occasional edge-vector requests were started/cancelled as the viewport changed. Main-thread samples showed map/marker transforms and WebGL draw setup, not repeated numeric colouring. First visits still need source data: the comparable new z13 view needed six vectors and six numeric tiles in both versions, with full detail at 1.65 → 1.88 s (1×) and 2.81 → 2.08 s (2×) in these replays. The final fixed z13 WebGL frame was byte-identical between revisions at each density, including land, ocean and labels. These are measurements of this renderer and fixture, not timings for a particular user's hardware or connection.

When updating MapLibre, keep the exact versioned worker URL in `sw.js` in sync: offline rendering needs the same URL the engine requests, not just the unversioned worker file.

See [Worldwide Field Atlas bathymetry](BATHYMETRY.md) for grid registrations, licensing, masks, native zoom caps, independent numeric checks and coverage limits. **Not for navigation or safety at sea.**
