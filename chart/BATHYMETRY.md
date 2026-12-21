# Worldwide Field Atlas bathymetry

The worldwide layer is an on-demand visualization of **numeric seabed grids**, not a nautical chart, surveyed sounding, tide-corrected water depth, or dive-planning tool. Depths require an online source in every region. Only the [world land overview](README.md) is bundled.

## Data and terms

* **Global:** NOAA National Centers for Environmental Information (NCEI), [ETOPO 2022 15 Arc-Second Global Relief Model](https://doi.org/10.25921/fd45-gt74), ice-surface elevation. Metres relative to the EGM2008 geoid. The [metadata](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem:etopo_2022) specify CC0-1.0 and exclude navigational use. These are compiled/modelled elevations, not necessarily direct measurements. Mapped extent is limited by Web Mercator (±85.05113°).
* **Finer coastal models:** NOAA NCEI, [Coastal Relief Models](https://doi.org/10.25921/5ZN5-KN44), 2023 volumes 1–5, 9 and 10; 2025 volumes 7 and 8. Also NOAA NGDC, [Southern California v2](https://doi.org/10.7289/V5V985ZM). All are 1 arc-second. [Source guide and regional coverage](https://www.ncei.noaa.gov/products/coastal-relief-model). The actual NetCDF headers take precedence over two transposed ImageServer catalog datum labels: [Western Gulf](https://www.ngdc.noaa.gov/thredds/dodsC/crm/cudem/crm_vol5_2023.nc.das) specifies EGM2008 and [Hawaii](https://www.ngdc.noaa.gov/thredds/dodsC/crm/cudem/crm_vol10_2023.nc.das) specifies local mean sea level. Puerto Rico and Southern California v2 also use mean sea level; the remaining selected CRM volumes use EGM2008.
* **Finer coastal DEMs:** NOAA NGDC [Monterey ⅓ arc-second MHW](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem:3545) and [Guam ⅓ arc-second MHW](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem:586). Mean high water is **not** LAT or MSL.
* The [CRM metadata](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem:999901) and regional DEM metadata describe NOAA-produced data not subject to copyright protection in the US. No warranty; not for navigation. The data are reprojected, masked and coloured by DiveAtlas; this is not an official or NOAA-endorsed product. Access checked 2026-12-08.
* **Water masks:** OpenStreetMap contributors via the [VersaTiles Shortbread service](https://tiles.versatiles.org/tiles/osm-vector/tiles.json), [ODbL 1.0](https://www.openstreetmap.org/copyright). Marine depths use `ocean`; lake depths require a specifically identified `water_polygons` feature. Polygon generalization and DEM dates can differ.

### Lake depths from ETOPO

[ETOPO Table 3](https://essd.copernicus.org/articles/17/1835/2025/index.html#Ch1.T3) names twelve waterbodies for which NOAA used GEBCO lake-bed elevations and HydroLAKES outlines. Most other inland waters in ETOPO are flat water surfaces, **not beds**. DiveAtlas does not treat them as bathymetry. It uses the same cached ETOPO BIP and Shortbread tiles as before. No lake service, additional tile type or live water-level request is needed.

Fixed reference heights are 2022 observed water-level medians, rounded to the nearest metre in **EGM2008**, not nautical chart datums or current water levels. Seven use [Karina Nielsen’s C2Lake v3 monthly series](https://doi.org/10.11583/DTU.30209359.v3), observation status 1; the Caspian uses [NASA Global Water Monitor target 270](https://earth.gsfc.nasa.gov/gwm/lake/270), [archived EGM2008 observations](https://doi.org/10.5281/zenodo.21290442). Do not substitute Great Lakes IGLD low-water datums without a vertical transformation.

| Lake | Reference (m EGM2008) | Water-level series ID | Example bed → estimated depth (m), at Table 3 centre, XYZ 9 |
|---|---:|---|---:|
| Superior | 182 | 7250202733 | −55 → 237 |
| Huron | 175 | 7250113933 | +77 → 98 |
| Michigan | 175 | 7250080513 | +7 → 168 |
| Erie | 173 | 7250092313 | +152 → 21 |
| Ontario | 74 | 7250160143 | −110 → 184 |
| Baikal | 455 | 3220495563 | −1,162 → 1,617 |
| Caspian Sea | −28 | NASA 000270 | −653 → 625 |
| Baker Lake (Nunavut) | 0 | 8322578083 | −24 → 24 |

Depth is the reference height minus a valid ETOPO bed height, only when positive and inside the identified lake. Contours cannot join across different lake references. Today’s water fit uses depth **relative to the lake**, not the bed's global elevation. The centre details also quote the bed height in EGM2008. Shoreline islands, omitted features, invalid cells, and points where a native cell centre falls outside the lake do not supply lake readings. Shortbread omits the named polygons at world overview zooms; the Caspian’s duplicate `ocean` geometry is not a substitute. Survey epochs, coarse cells, changing water levels and shoreline disagreement all limit accuracy.

The other four Table 3 entries were checked against actual XYZ 9 tiles. **Lake Melville, Bras d’Or and Selawik** already have `ocean` coverage at the listed centres (ETOPO elevations −177, −11 and −3 m); the ordinary marine datum and clipping are retained, not relabelled as verified lake levels. **Laguna Merín/Mirim** is withheld: its near-sea-level surface and shallow-lagoon setting do not reconcile with the grid (−34 m at the table centre; the fifth percentile of eligible sampled elevations in that tile was −43 m). A listed waterbody is not by itself proof that its depths are reliable.

## Registration, transport and limits

The chart clips each valid seabed cell against the vector ocean shoreline at
the current render resolution, including island holes. Depth colours still use
nearest-neighbour samples. Where a **valid dry** NOAA cell overlaps mapped
ocean, the chart can carry a neighbouring wet cell's colour to the coast. It
only bridges a continuous strip of mapped ocean, at most two
numeric export cells wide, at native zoom or closer. The donor must belong to
the same grid. True no-data, offshore holes and larger gaps stay unshaded.
This cosmetic estimate never supplies a centre depth, a contour or a fitted
range endpoint. Previously saved public source tiles need no re-download.

**Layers → Colours → Depth colours** spreads the chart palette between the two displayed
depths in metres. **Fit to view** starts off: when switched on, the disabled handles
stay at the physical ends of a grayscale slider. The map colours and displayed limits follow
the shallowest and deepest valid water cells currently displayed, even as the map
moves or more tiles arrive. A uniform view has one depth and one colour; a
view with no valid water has no measured range. Turn the switch off to unlock
the current limits. Drag either handle or use its arrow keys; the metre limits
then stay fixed across pans, zooms and tile loads. Shallower water keeps the
lightest colour; deeper water keeps the darkest. Neither mode changes the
centre depth, grid spacing, land mask, or source data.

**Layers → Colours → Land colours** always colours valid non-negative
heights outside both Shortbread `ocean` and `water_polygons`, initially
from 0 to 5,000+ metres above each source's datum. Below-datum land, gaps and
cells where the grid and shoreline disagree get no terrain tint. Water
features omitted or simplified by the basemap at a given zoom cannot be
masked precisely. The same numeric tiles, native zoom caps and cache apply,
including wholly inland tiles across the viewport. No terrain value enters
the independent depth slider.

### Highest & lowest

Triangles mark the best available high and low **inside the viewport**. A
recorded summit must equal or exceed the highest valid NOAA cell centre; a
surveyed deep must equal or exceed the deepest valid depth. Otherwise **≈**
marks the grid reading at its own cell centre, never a nearby feature name.
Comparison precedes rounding and uses each source's own datum; the values
are not corrected to a common vertical reference. One marker represents a
uniform grid. With no grid, only available recorded extrema are shown.
Markers hide during movement and update as data arrive. Neither the colour
fit nor the centre sounding uses these records.

* **Summits:** 37,354 recorded heights from the [regional GeoNames selection](README.md#optional-mountain-names)
  (CC BY 4.0), excluding DEM-only values. These are gazetteer records, not
  necessarily modern surveys. At the GeoNames position of Mount Everest
  (27.98791° N, 86.92529° E), the [2020 Nepal–China announcement](https://ir.china-embassy.gov.cn/eng/zyxw/202012/t20201210_1926302.htm)
  gives 8,848.86 m rather than 8,848 m. The map compares visible cell winners
  from a small index, loading regional files only for clipped cells that
  could beat them. It shares the mountain layer's cache, not its visibility,
  zoom limits or collisions.
* **Challenger Deep:** [Greenaway et al., submersible transects](https://repository.library.noaa.gov/view/noaa/33477/noaa_33477_DS1.pdf),
  11°22.4′ N, 142°35.6′ E, 10,935 m below mean sea level (±6 m at 95% confidence).
* **Seven other survey sites:** positions and EM 124 depths selected from
  [Bongiovanni, Stewart & Jamieson, Table 1](https://doi.org/10.1002/gdj3.122)
  ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), converted to
  signed decimal coordinates and negative metres. Depths in metres:
  Horizon Deep 10,816 ±16; Brownson Deep 8,378 ±5; Meteor Deep 8,265 ±13;
  Dordrecht Deep 7,019 ±17; Molloy Hole 5,551 ±14; and unnamed deeps in the
  South Sandwich Trench 7,432 ±13 and Java Trench 7,187 ±13, labelled by trench.

This is not a complete inventory. Missing tiles, zoom and survey dates can
change which record wins. The eight ocean locations are independent of the
GEBCO Gazetteer: its representative points are never used to infer extrema.

### Colour fitting

**Fit land to view** starts off. When on, it maps the lowest and highest
valid visible land cells to the ends of the same palette, with equal elevation
steps between colours. The key follows the viewport as it moves and tiles
arrive. A flat view shows one colour and height; a view without valid land
shows no elevation range. As with depth, switching fit off unlocks the current
limits for dragging or keyboard adjustment. Until first fitted, the terrain
scale retains its closer lowland colour stops. Neither independent fit changes
contour levels, source resolution or the other surface's colours.

### Sea level

At 0 m the chart uses today's water masks and the scale settings described
above. Drag **Sea level**, use the arrow keys or enter whole metres. **Reset**
restores 0 m and the original scale settings. Reloading also starts at 0 m.

Away from zero, a cell below the selected level uses the depth ramp; other
cells use the land ramp. Each scale now measures metres from that level.
Moving the waterline resets manual limits to the new span; enabled fits keep
following the visible grid, even with Layers folded. At −12,000 m the entire
range uses the land ramp; at +9,000 m it uses the depth ramp. These rounded
limits bracket the surveyed extremes, not new measurements.

This is not a flood prediction. There is no test for ocean connectivity,
tides, barriers or drainage. Source datums and sampling intervals differ.
Today's shoreline, rivers and land fills are hidden; grey denotes missing,
loading or out-of-scale grid coverage. The comparison uses unmodified grid
heights, including below-datum land and lake beds where available. Many
inland waters have only a surface height, so draining them cannot reveal
unknown relief. Crosshair readings, contours, records and other overlays
retain their original values and masks. No simulated depth becomes a reading.

While panning the world overview (XYZ 0–1), the chart can reuse a full-density
image of each visible depth tile, including its shore mask, contours and metre
labels. Wrapped copies share the image. Changing the colour band or contour
switch updates the moving image; symbol placement and soundings still use the
live map. This GPU cache stays in memory only (up to 32 MiB). Zooms, closer
views, views exceeding the cache budget, and the final stationary frame draw
directly from the original tiles.

**Contour lines** is independent and off by default. It draws depth contours
and brown terrain contours with `+` metre labels. Lines interpolate
only between valid cells of the same surface, named source and datum. The
interval is 1,000 m at regional XYZ levels below 6, then 500 m at 6–7, 250 m at
8–9, 100 m at 10–11, 50 m at 12–13, and 20 m from 14. A coarser native grid
keeps its own interval and cell spacing when enlarged. Bends are rounded within
that surface; turns that could meet another contour or cross a mask boundary
retain their original geometry. A marine stroke starts around 30%
opacity and chooses between a deeper teal ink and a pale seafoam ink by which
post-blend result contrasts more against the **actual local** depth fill. In
near-tie middle tones, contour-sample luma keeps the chosen light/dark polarity
stable so nearby fragments do not flicker between both inks. The chosen blend
follows the current colour band without retracing geometry. Ordinary
strokes are 0.625 CSS px wide. Every fifth contour uses that same fine stroke
through camera zoom 9. As the view narrows from zoom 9 to 11, it smoothly
thickens to 1.5 CSS px and stays at that width closer in. The emphasis changes
width, not ink colour, and follows the camera even on an enlarged native grid.
Sparse labels give metres.
Only small, fully closed loops surrounded by valid cells fade with zoom.
Their conservative on-screen diameter (bounding-box diagonal) minus their
stroke width leaves an estimated opening: at 2 CSS px or less the loop and
its label are hidden, and by 6 CSS px they are fully visible. Open, branched,
coastal and tile-clipped contours keep their normal ink.
Contours stop at holes and source boundaries
and disappear with the source shading beyond mapped detail. They are model
isolines, not surveyed or navigational soundings.

The publisher's [public NOAA ArcGIS item](https://www.arcgis.com/home/item.html?id=c876e3c96a8642ab8557646a3b4fa0ff) points to the [NCEI numeric ImageServer](https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer). Its default mosaic contains overviews and **mixed, unharmonized** vertical datums. DiveAtlas does **not** report the default mosaic as one datum. A bounded catalog query verifies the named primary grids and their spacing and resolves current object IDs; each [exportImage](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/) locks to one raster. No API key, account, private proxy, hosted infrastructure, preload of an entire ocean, remote JavaScript or paid plan.

* Each XYZ tile corresponds to the outer edges of a 256×256 EPSG:3857 image. Float32 signed elevation in metres is fetched as BIP with a trailing MSB-first validity bit per pixel (**270,336 bytes**). Samples are pixel-centred, west-to-east, north-to-south. The server reprojects/subsamples; nearest-neighbour export avoids inventing detail when zoomed in. Small-scale overviews can be much coarser than the source grid. A valid negative elevation becomes a positive depth below its *own* datum; zero, positive elevation, invalid/sentinel values and unavailable sources do not become depths.
* In the MapLibre 512-pixel tile convention, the 256 exported samples provide a half-display-resolution thematic overlay. Numeric **source** XYZ caps: ETOPO **9**, CRMs **13**, Monterey/Guam **14**. These are chosen from the source's native angular spacing, respectively ~463 m, ~31 m and ~10 m north–south; east–west spacing decreases with latitude. At higher zoom, previously fetched numeric parents are reused, **not** re-requested at fictional resolution. Ocean geometry can still refine up to Shortbread z14; broad raster context disappears three levels past its numeric cap rather than covering the screen indefinitely with one enlarged cell. A readout can still identify the nearest available datum-labelled grid cell (`beyondDisplay: true`). No claim of survey accuracy follows from cell spacing.
* Raster XYZ rounds the camera zoom to the nearest integer (halves round up). At rest, ETOPO shading stops at camera **11.5**; where covered, the 1″ coastal grids shade from **6.5 to below 15.5**, and the ⅓″ Monterey/Guam grids from **10.5 to below 16.5**. The centre readout can still report a real native grid cell beyond those cutoffs, labelled **beyond mapped detail**.
* **Grid ≈…** beside the metric scale reports approximate north–south native cell spacing at the map centre (15″ ≈460 m, 1″ ≈31 m, ⅓″ ≈10 m). It uses the grid that supplied the valid centre reading, including a coarser fallback in a source hole. Hover or read its accessible description for the source, angular spacing and overview/overzoom context. It disappears while moving or without a valid centre cell. It is not survey accuracy, water depth, a screen pixel measurement, or a claim about the whole viewport.
* The number **below the crosshair** shows modelled metres relative to the source datum: **≈−120 m** for a bed (relative to the lake surface in supported lakes), **≈+450 m** for land and **≈0 m** for valid zero on land. Sub-metre magnitudes retain the sign and **<1 m**; **· coarse** means the grid is beyond its shading limit. Unsupported inland water, missing data and shoreline disagreements have no reading. See **Settings → About → At map centre** for the source and vertical datum.
* During a drag or its glide the crosshair stays fixed. **Last:** shows the most recently verified sample along the pan, updated from loaded tiles at most ten times per second; **—** means no reading. Moving probes do not fetch tiles; a pause over an uncached cell can request the actual centre even while the pointer is down. On settling, the readout returns to the exact centre cell.
* The rectangular envelopes, display thresholds and source names are defined in `bathymetryGrids` in `src/field-bathymetry.js`. The BIP validity mask, not the rectangle, determines coverage. Display tiles start with the finest eligible grid and request coarser grids **only for unresolved cells**. Valid dry cells never supply depths. The renderer returns the finished tile, not a preliminary coarse estimate; the centre readout independently resolves its target cell and datum, never the depth from the previous camera position. A small ring beside the metric scale indicates that tiles for the current view are still loading, not that the centre reading or the logbook is pending. **Negative elevation alone does not establish ocean:** display tiles are additionally clipped against actual vector ocean polygons, including islands/holes, and the same mask vetoes centre samples. An unavailable mask fails closed.
* The online worldwide layer starts its fixed, location-independent NOAA catalog lookup alongside the first water masks. Outside ocean and supported lake tiles, only the centre readout, land elevation and extrema need numeric data. The basemap and water masks share the same original Shortbread response; the paper background is added only to the basemap copy. Numeric and vector caches each hold at most 40 entries per chart; the map and the readout share six cancellable download slots.
* Catalogue, mask, basemap and numeric downloads share the same retry policy. A network failure, 20-second attempt timeout, or HTTP 408/429/500/502/503/504 gets up to **three retries**, about 1, 2 and 4 seconds apart with jitter. A provider's `Retry-After` takes precedence when longer; a 429 without a usable header pauses that origin for at least 60 seconds. Waits do not occupy download slots and stop when their last consumer leaves. Valid land/no-data, malformed payloads and permanent HTTP failures are not retried. Recovering a request repaints the current view without a pan; after the budget runs out the chart reports unavailable data rather than polling indefinitely.
* Third parties see the IP and requested chart area: only ordinary XYZ tile indices, deterministic tile-edge bounding boxes and a fixed catalog query. Never private logbook points, exact centre coordinates, individual site IDs or profile samples. Cross-origin fetches omit credentials and referrers. No third-party tiles are stored by the service worker or in the offline library.
* A separate device-local IndexedDB keeps licensed public source copies for **365 days from fetch**: original Shortbread basemap/mask bytes, complete validated NOAA registrations, and numeric BIP bytes. Hits verify a SHA-256 digest and decode the source, without revalidation over HTTP. Keys distinguish the service, format/recipe, named dataset, spacing, datum, registered ID and canonical XYZ. Saved catalog IDs identify saved bytes only: to fetch new numeric data the app checks a live catalog registration (shared for ten minutes). Errors, incomplete catalogs and explicitly private/no-store responses are not persisted. No rendered images, account data or unvisited-area downloads. [VersaTiles usage terms](https://versatiles.org/terms/) apply; the browser talks directly to the existing providers on misses.
* The public cache has a 128 MiB accounted budget (payload plus estimated metadata), at most 4,096 entries, and tries to leave 32 MiB of origin quota free. Expired entries and then least-recently-used entries are removed in batches. Quota or access failures do not block live data. The browser may evict the cache; a revisit is not guaranteed. **Settings → Library data & backups → Clear saved map tiles** removes its durable contents independently of signed-in or offline dive records. Offline startup requires a bound approved library and usable cached coverage, not just the shell overview.

## Integration and verification

`createBathymetryProvider({addProtocol, removeProtocol})` supplies `depthTile` (grid values, ocean coverage and source IDs) to the Field Atlas WebGL layer `field-bathymetry`, above the opaque OSM ocean fill and below streets and markers. The provider also exposes standard raster `sources` and `layers` for standalone charts. Remove the map before calling `destroy()`. Offline downloads stop at the device cache.

`sample({lng,lat}, mapZoom, {ocean?, includeLand?, signal?, memoryOnly?})` returns `depth` (positive metres below datum) or, with `includeLand:true`, `elevation` (non-negative metres above datum). Other states are `not-ocean`, `inland-water`, `no-data` and `unavailable`. With `memoryOnly:true`, a missing validated tile or catalog returns `pending` without disk or network I/O. An optional `ocean:false` vetoes the request. For either reading, `datum` and `resolution` specify the native grid, `sampleSpacingM` is the approximate horizontal output pixel spacing, and `beyondDisplay` indicates the chart is past that grid's display limit.

`npm test -- --run tests/field-bathymetry.test.js` runs the deterministic regressions. `node scripts/verify-field-bathymetry.mjs` runs a separate, opt-in Chromium check against **public fixed fixtures**, including an independent NOAA `getSamples` comparison at the *exported pixel centres*. The application never calls `getSamples` or `identify`. No service credentials are needed; a configured Playwright Chromium is required. Observed 2026-12-08:

| Basin / region | Native spacing | XYZ tile | Modelled depth below datum |
|---|---:|---|---:|
| South Atlantic | 15″ | 9/256/273 | 5348.785 m EGM2008 |
| North Pacific | 15″ | 9/64/238 | 4855 m EGM2008 |
| Indian Ocean | 15″ | 9/355/271 | 2937 m EGM2008 |
| Puerto Rico | 1″ | 13/2594/3667 | 56.663 m MSL |
| Monterey | ⅓″ | 14/2635/6388 | 201.021 m MHW |
| Guam | ⅓″ | 14/14775/7571 | 1210.998 m MHW |

All six matched the independent native sample within 0.001 m (agreement, **not accuracy**). On the *same* Puerto Rico footprint the coarse ETOPO export had 132 distinct negative heights, the CRM 23,349. A Dutch polder cell at −4.227 m had alpha 0, while the adjacent North Sea had alpha 255. A partial Puerto Rico edge tile transitioned from −9.691 m to an invalid mask bit instead of zero depth. Actual browser CORS reads from both services succeeded from loopback; the NOAA export also returned `Access-Control-Allow-Origin: *` for the production origin. A fresh request in browser offline mode returned `unavailable`.

### Measuring loading, not camera animation

**Approved startup, December 2026.** `BENCH_RELOADS=2 node scripts/bench-field-navigation.mjs world` (also `Atlantic`) measured a new 960×640 Chromium/SwiftShader profile followed by two ordinary reloads. The app and approved account were local fixtures; the world logbook was empty (10 ms simulated delay per API), and the Atlantic logbook fitted two public fixture locations (300 ms per API). The tiles were real provider responses. “First depth” is a chart-palette pixel in a scanline of the **uncovered** WebGL frame, not the first land outline, centre reading or disappearance of the notice. “Full” means all visible target depth tiles. These are navigation-relative milliseconds, not production percentiles.

| View / first or repeat visit | First depth before → after verified-cache change | Full depth before → after | Provider requests after |
|---|---:|---:|---:|
| World, fresh | 1653 → 1421 | 1798 → 1663 | 9 |
| World, two reloads | 276–321 → 252–296 | 383–421 → 400–468 | 0 |
| Atlantic, fresh | 2427 → 2415 | 2935 → 2772 | 13 |
| Atlantic, two reloads | 829–835 → 503–533 | 963–982 → 750–823 | 0 |

| Fresh, after change | HTML first byte | Session done | Library done | Mask requests | Registration | Numeric requests | Decode / tile preparation CPU |
|---|---:|---:|---:|---:|---:|---:|---:|
| World | 27 | 140 | 172 | 257–389 | 258–632 | 637–1602 | 42 ms |
| Atlantic | 26 | 439 | 752 | 850–957 | 853–1508 | 1513–2686 | 30 ms |

The CPU column sums instrumented catalogue/mask/BIP decode, cell painting and viewport indexing; it excludes GPU work. On warm Atlantic starts the server approved the account at 347–367 ms, library reconciliation finished at 664–683 ms, and the first visible depth now **preceded** that response. The app starts the saved view only after checking both current approval and the account binding. It needs no external catalogue, mask or numeric request on a complete hit. Cold starts still wait for the real fitted viewport rather than downloading a guessed one. Live cold differences between runs are not evidence of a cold speedup.

For cold starts here the provider lookup and numeric transfers, not decoding or optional labels, dominate after HTML. A small versioned, attributed, first-party coarse world preview could avoid those round trips at overview zoom, but it would need separate resolution/coverage labelling, no inferred soundings, and a handover to measured tiles. It would not give a meaningful local chart, so it is not shipped with this change. A prior production guest observation below spent 6.64 s before the first HTML byte: no browser tile optimization can recover that interval. Compare fresh production document timing separately before changing hosting.

`node scripts/bench-field-loading.mjs restart` compares each cold public viewport to a new Chromium process at the same origin with the same profile. Both visits disable the HTTP cache and block service workers; the reopened visit also blocks provider requests. It checks final coverage, identical numeric depth/datum and zero provider requests on reopen, then removes its temporary profiles.

One live 960×640 run, first visible depth / full target detail in milliseconds (network and GPU times vary):

| View | Cold → restarted first / full | Cold catalog + numeric + vector requests | Cold provider body bytes → restarted |
|---|---|---:|---:|
| Atlantic z8, 4,035 m EGM2008 | 1557 / 2496 → 208 / 416 | 1 + 9 + 9 | 2,435,981 → 0 |
| Monterey z11, 819.4113 m MHW | 1287 / 1988 → 363 / 483 | 1 + 6 + 6 | 1,640,400 → 0 |

Both restarts made **zero** provider requests, including masks and catalog. Exact numeric samples and their source/datums matched before and after restart.

`scripts/bench-field-loading.mjs` measures the first **visible depth colour** in sampled WebGL scanlines and the first frame with **every visible target XYZ** rendered (not just a settled request or an enlarged parent). It also records the centre readout, request/byte counts, aborts, and bitmap preparation. The fixed views are open Atlantic (−35.04°, −2.14°, z8) and Monterey (−122.09°, 36.78°, z11). Each starts with a fresh Chromium context and no online tiles, then pans, zooms, revisits, and interrupts an outstanding pan.

To compare this change to the released loader, set `BENCH_REV=bf74765` and run `node scripts/bench-field-loading.mjs record`, then `node scripts/bench-field-loading.mjs replay`. Unset `BENCH_REV` and replay again for the working tree. `live` measures current upstreams without writing response bodies. Recordings/traces are disposable under `node_modules/.cache/field-loading/`; no account or private coordinates are used.

Median milliseconds, three runs per revision, 960×640 Chromium WebGL2, identical recorded bodies, 120 ms vector/catalog and 300 ms export latency, shared 2 MiB/s link, no browser HTTP cache in replay. Warm rows can show already-rendered, geographically matching tiles before new target detail arrives.

| View | First depth: released → changed | Full target: released → changed | NOAA exports: released → changed |
|---|---:|---:|---:|
| Atlantic cold | 826 → 682 | 1796 → 1643 | 9 → 9 |
| Atlantic pan | 15 → 15 | 876 → 888 | 3 → 3 |
| Atlantic zoom | 24 → 24 | 1247 → 1261 | 6 → 6 |
| Monterey cold | 1128 → 677 | 2356 → 1259 | 13 → 6 |
| Monterey pan | 19 → 19 | 1013 → 796 | 4 → 2 |
| Monterey zoom | 19 → 20 | 2860 → 1694 | 18 → 9 |

Exact revisits used no network and completed in 16–17 ms. On the interrupted Atlantic pan, both loaders cancelled stale work; the changed loader cancelled nine pending reads instead of fifteen. Cold centre readouts arrived in 635 ms (Atlantic) and 637 ms (Monterey), versus 780 and 825 ms. Monterey's six fine tiles completely covered the cold viewport; the released loader waited for seven unused coarse exports. Bitmap preparation was under 50 ms summed across the cold tiles. There is no comparable redundant numeric layer in the open Atlantic: warm pan/zoom there is effectively unchanged.

A separate live pair with the normal browser cache measured cold first/full frames of **1523/2383 → 1282/2336 ms** (Atlantic) and **1888/2559 → 1275/2023 ms** (Monterey). Chromium already avoided duplicate basemap/mask **wire** transfers on the released loader. Monterey cold wire traffic fell from 3.54 MB to 1.64 MB primarily by avoiding numeric exports; Atlantic remained 2.44 MB. Live times vary with provider, network and cache conditions. Where a fine grid actually has holes, a further round trip can still be needed.

### Measuring a page refresh from navigation start

`node scripts/bench-field-navigation.mjs guest` opens the production site without credentials, waits for the sign-in cover (or first coverage on older releases) and the service worker, then performs four **ordinary page reloads** in the same disposable Chromium profile. The covered guest should request no provider tiles. The benchmark does not route requests, disable the HTTP cache, or clear IndexedDB. Times start at navigation, not camera movement. `world`, `Atlantic` and `Monterey` instead serve synthetic approved libraries from the working tree; the latter two fit two sites with a fixed 300 ms delay on each of the session and library responses. All chart data still comes from real providers on a miss. No real account or previously used browser profile is involved. The measurements below predate map admission.

The script reports shell/JS timing, DOMContentLoaded/load, FCP, session/library requests, first WebGL frame, first world/depth content, first visible depth colour, target bathymetry coverage, map idle, worker construction/first message, first/last shader compile, public IndexedDB opens/reads and chart traffic. A long first-to-last IDB read interval is **not** disk time: it includes intervening render work. `BENCH_RELOADS` sets the number of reloads. Optionally set `BENCH_CPU_RATE=4` for a controlled CPU slowdown, `BENCH_CPU=1` for a last-reload main-thread profile, `BENCH_NO_READPIXELS=1` to omit the GPU colour probe, `BENCH_HASH=1` for SHA-256s of entire delivered bathymetry tile pixels (separate from timing runs), or `BENCH_HARD=1` for a final Chromium ignore-cache reload.

At release `3f8262c`, four warm production guest navigations on the same default world view (960×640, Chromium/SwiftShader) received HTML from the shell in 2–3 ms, finished DOMContentLoaded/load in 44–90 ms, obtained the anonymous session in 10–13 ms, showed visible depth at 328–394 ms, and reached full detail at 659–714 ms. All nine public source entries were read locally; no tile/catalog requests or duplicate downloads. Cold was different: nine provider requests (~1.21 MB on the wire), with one cold navigation taking 9.29 s including 6.64 s before the first HTML byte. The earlier **391 ms** Atlantic figure started at camera change **after** chart initialization and is not a page-load time.

A separate warm production run with 4× CPU slowdown reproduced **2.68–2.78 s** to full detail with zero provider traffic. An unthrottled main-thread profile with GPU pixel sampling disabled attributed ~319 ms to `CanvasRenderingContext2D.closePath` in the worldwide ocean mask, versus ~3 ms to `digest`. Filling already closes each polygon subpath. Omitting the redundant closes in the local renderer left all ten tested world/Monterey target tiles byte-for-byte identical (RGBA, including island holes).

| Warm full navigation, same local fixture before → after the mask-only change | Full visible detail |
|---|---:|
| World, 4 normal reloads (median) | 722 → 404 ms |
| World, 2 reloads with 4× CPU slowdown | 2514–2808 → 1080–1300 ms |
| Atlantic fitted library (median) | 947 → 964 ms |
| Monterey fitted library (median) | 1122 → 1128 ms |

This improves complex worldwide masks, not every map or connection. The fitted fixtures had a different critical path: `/api/session` followed by `/api/library`, both **before** GPU startup, then a single camera fit directly to the correct sites. They did not first download the world view, and warm reloads made zero chart requests. Real signed-in response times, logbook sizes and hardware vary; the fixture delays are not production measurements.

### Owner startup and asset discovery

A supplied owner trace showed a different problem: the 1.12 MB MapLibre module was not discovered until +4.72 s, browser load fired at +6.22 s, then session, library and admin requests preceded worker creation (+7.50 s). The static files were network 200s, not shell hits; no evidence in that trace of a provider tile miss. Browser `load` and chart readiness are different milestones.

To reproduce the sequence without a real owner account, run `node scripts/bench-field-navigation.mjs owner` with `BENCH_RELOADS=3` and `BENCH_HARD=1`. The loopback HTTP/1.1 fixture gives static assets a 150 ms / 1.5 MiB/s link and delays session, library and owner access-list responses by 380, 534 and 404 ms respectively. It is not a replay of the user's network. The last reload bypasses the shell and HTTP cache, **not** IndexedDB.

| Navigation milestone | Normal reload before → after (2 runs) | Cache-bypassed reload before → after |
|---|---|---|
| Browser load event | 49–99 → 50–79 ms | 2820 → 1493 ms |
| First WebGL frame | 1458–1512 → 74–120 ms | 4220 → 1518 ms |
| Full fitted bathymetry | 1825–1892 → 1363–1401 ms | 4609 → 2813 ms |

On the bypassed reload, the MapLibre request started at **182 ms instead of 1528 ms**. The map worker started at 1490 ms while `/api/session` was still in flight (1474–1861 ms); previously it started after `/api/admin/access` finished. The first map is a bundled public world overview. No private records or detailed provider tiles are used before library resolution. Both versions ultimately fit the same six Monterey tiles, with zero chart-provider traffic on all reloads. Leaflet now loads when the advanced dashboard is opened, the help screenshot when shown, and country lookup only when a mapping needs inference. They remain part of the installable offline shell.

A second bypassed measurement recorded actual resource start/end times for the three HTML module preloads: MapLibre **180–1446 ms**, app **180–413 ms**, cartography **180–365 ms**. Sharing the same start time did not require a change to the host protocol. For a substantially slower real visit, the useful diagnostics are whether the navigation was service-worker-controlled, time of the browser load event versus first map/detail, and the durations (not contents) of session, library and admin requests.
