# Worldwide Field Atlas bathymetry

The worldwide layer is an on-demand visualization of **numeric seabed grids**, not a nautical chart, surveyed sounding, tide-corrected water depth, or dive-planning tool. Depths require an online source in every region. Only the [world land overview](README.md) is bundled.

## Data and terms

* **Global:** NOAA National Centers for Environmental Information (NCEI), [ETOPO 2022 15 Arc-Second Global Relief Model](https://doi.org/10.25921/fd45-gt74), ice-surface elevation. Metres relative to the EGM2008 geoid. The [metadata](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem:etopo_2022) specify CC0-1.0 and exclude navigational use. These are compiled/modelled elevations, not necessarily direct measurements. Mapped extent is limited by Web Mercator (±85.05113°).
* **Finer coastal models:** NOAA NCEI, [Coastal Relief Models](https://doi.org/10.25921/5ZN5-KN44), 2023 volumes 1–5, 9 and 10; 2025 volumes 7 and 8. Also NOAA NGDC, [Southern California v2](https://doi.org/10.7289/V5V985ZM). All are 1 arc-second. [Source guide and regional coverage](https://www.ncei.noaa.gov/products/coastal-relief-model). The actual NetCDF headers take precedence over two transposed ImageServer catalog datum labels: [Western Gulf](https://www.ngdc.noaa.gov/thredds/dodsC/crm/cudem/crm_vol5_2023.nc.das) specifies EGM2008 and [Hawaii](https://www.ngdc.noaa.gov/thredds/dodsC/crm/cudem/crm_vol10_2023.nc.das) specifies local mean sea level. Puerto Rico and Southern California v2 also use mean sea level; the remaining selected CRM volumes use EGM2008.
* **Finer coastal DEMs:** NOAA NGDC [Monterey ⅓ arc-second MHW](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem:3545) and [Guam ⅓ arc-second MHW](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem:586). Mean high water is **not** LAT or MSL.
* The [CRM metadata](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem:999901) and regional DEM metadata describe NOAA-produced data not subject to copyright protection in the US. No warranty; not for navigation. The data are reprojected, masked and coloured by DiveAtlas; this is not an official or NOAA-endorsed product. Access checked 2026-12-08.
* **Coastlines/ocean mask:** OpenStreetMap contributors via the [VersaTiles Shortbread service](https://tiles.versatiles.org/tiles/osm-vector/tiles.json), [ODbL 1.0](https://www.openstreetmap.org/copyright). Only the `ocean` polygon layer is wet; `water_polygons` (including lakes) and land are not substitutes. Polygon generalization and coastal DEM dates can differ.

## Registration, transport and limits

The publisher's [public NOAA ArcGIS item](https://www.arcgis.com/home/item.html?id=c876e3c96a8642ab8557646a3b4fa0ff) points to the [NCEI numeric ImageServer](https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer). Its default mosaic contains overviews and **mixed, unharmonized** vertical datums. DiveAtlas does **not** report the default mosaic as one datum. A bounded catalog query verifies the named primary grids and their spacing and resolves current object IDs; each [exportImage](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/) locks to one raster. No API key, account, private proxy, hosted infrastructure, preload of an entire ocean, remote JavaScript or paid plan.

* Each XYZ tile corresponds to the outer edges of a 256×256 EPSG:3857 image. Float32 signed elevation in metres is fetched as BIP with a trailing MSB-first validity bit per pixel (**270,336 bytes**). Samples are pixel-centred, west-to-east, north-to-south. The server reprojects/subsamples; nearest-neighbour export avoids inventing detail when zoomed in. Small-scale overviews can be much coarser than the source grid. A valid negative elevation becomes a positive depth below its *own* datum; zero, positive elevation, invalid/sentinel values and unavailable sources do not become depths.
* In the MapLibre 512-pixel tile convention, the 256 exported samples provide a half-display-resolution thematic overlay. Numeric **source** XYZ caps: ETOPO **9**, CRMs **13**, Monterey/Guam **14**. These are chosen from the source's native angular spacing, respectively ~463 m, ~31 m and ~10 m north–south; east–west spacing decreases with latitude. At higher zoom, previously fetched numeric parents are reused, **not** re-requested at fictional resolution. Ocean geometry can still refine up to Shortbread z14; broad raster context disappears three levels past its numeric cap rather than covering the screen indefinitely with one enlarged cell. A readout can still identify the nearest available datum-labelled grid cell (`beyondDisplay: true`). No claim of survey accuracy follows from cell spacing.
* The rectangular envelopes, display thresholds and source names are defined in `bathymetryGrids` in `src/field-bathymetry.js`. The BIP validity mask, not the rectangle, determines coverage. Display tiles start with the finest eligible grid and request coarser grids **only for unresolved cells**. Valid dry cells stay transparent. The renderer returns the finished tile, not a preliminary coarse estimate; the centre readout independently resolves its target cell and datum, never the depth from the previous camera position. **Negative elevation alone does not establish ocean:** display tiles are additionally clipped against actual vector ocean polygons, including islands/holes, and the same mask vetoes centre samples. An unavailable mask fails closed.
* The online worldwide layer starts its fixed, location-independent NOAA catalog lookup alongside the first ocean masks. It sends a numeric footprint only after confirming a tile has an ocean polygon. The basemap and ocean mask share the same original Shortbread response; the paper background is added only to the basemap copy. Numeric and vector caches each hold at most 40 entries per chart; the map and the readout share six cancellable download slots.
* Third parties see the IP and requested chart area: only ordinary XYZ tile indices, deterministic tile-edge bounding boxes and a fixed catalog query. Never private logbook points, exact centre coordinates, individual site IDs or profile samples. Cross-origin fetches omit credentials and referrers. No third-party tiles are stored by the service worker or in the offline library.
* A separate device-local IndexedDB keeps licensed public source copies for **365 days from fetch**: original Shortbread basemap/mask bytes, complete validated NOAA registrations, and numeric BIP bytes. Hits verify a SHA-256 digest and decode the source, without revalidation over HTTP. Keys distinguish the service, format/recipe, named dataset, spacing, datum, registered ID and canonical XYZ. Saved catalog IDs identify saved bytes only: to fetch new numeric data the app checks a live catalog registration (shared for ten minutes). Errors, incomplete catalogs and explicitly private/no-store responses are not persisted. No rendered images, account data or unvisited-area downloads. [VersaTiles usage terms](https://versatiles.org/terms/) apply; the browser talks directly to the existing providers on misses.
* The public cache has a 128 MiB accounted budget (payload plus estimated metadata), at most 4,096 entries, and tries to leave 32 MiB of origin quota free. Expired entries and then least-recently-used entries are removed in batches. Quota or access failures do not block live data. The browser may evict the cache; a revisit is not guaranteed. **Settings → Library data & backups → Clear saved map tiles** removes its durable contents independently of signed-in or offline dive records. The chart still disables detailed layers in offline mode.

## Integration and verification

`createBathymetryProvider({addProtocol, removeProtocol})` supplies a `sources` object and `layers` array (source/layer ID `field-bathymetry`). Insert above the opaque OSM ocean fill and below streets and markers. Remove the map before calling `destroy()`. The provider is not a background downloader; disable it offline. The centre guard `sample({lng,lat}, mapZoom, {ocean?, signal?})` returns `depth`, `not-ocean`, `no-data` or `unavailable` as `state`. An optional `ocean:false` vetoes the request. When `state === "depth"`, `depth` is positive metres, `datum` and `resolution` specify the native grid, `sampleSpacingM` is the approximate horizontal output pixel spacing, and `beyondDisplay` indicates the chart is past that grid's display limit.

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
