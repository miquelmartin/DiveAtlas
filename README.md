# DiveAtlas

DiveAtlas is a cloud-backed, private dive log for Shearwater-style UDDF 3.2 exports at `dive.miquelmartin.org`. Sign in with Microsoft and redeem an owner-issued invitation, then access the same private library across devices. There is no self-service access request or approval queue. The browser parses imports, saves normalized records to Azure, and keeps an unencrypted IndexedDB cache for offline viewing.

By default, DiveAtlas keeps this browser signed in for **365 days from Microsoft sign-in**; visiting again does not restart the clock. On a shared device, uncheck **Keep me signed in** before continuing to Microsoft for a browser session capped at eight hours. Use a private window or sign out online when finished to remove cached dives. Signing out, clearing cookies, switching browser profiles or server-side revocation can require a fresh sign-in sooner. This setting does not change Microsoft’s own sign-in policy or grant library access.

## Features

- **Getting things ready** stays on screen while DiveAtlas checks access and prepares your first map view. If signed out, choose **Sign in with Microsoft**. If already signed in but not yet admitted, redeem your invitation.
- Field Atlas opens on your own mapped sites. A survey flag marks a site at the foot of its stem. Where flags overlap, a double pennant represents several sites; its number is their total **dives**, not sites. Click, tap or keyboard-activate any flag to add all its dives to your selection without leaving the map. A ring marks a flag with selected dives. Use **Find dives** to select or deselect individual records, including unmapped dives, and **Explore** to see the selected profiles and facts.
- Choose **My location** below the zoom buttons to request a single position from your browser. The chart centres at zoom 6 and marks the fix with a blue dot. Tap again to refresh it, or use **Fit mapped dives** below it to return to your sites.
- **Find dives → Filter & sort** narrows results by date, minimum depth and minimum duration. Search and thresholds also narrow the map flags while Find is open. **In map view** restricts results to the visible flags. Sort by date, dive number, site, location or country. **Select results** adds matches to your selection.
- **Explore** shows the recorded Location and Site even without coordinates, plus the date and time, computer, dive type, decompression model, gradient factors and recorded measurements. Tap or point at a profile to inspect a sample, or focus it and use the arrow keys. For four or more dives, switch from the range to individual profiles to inspect them.
- In **Explore → Side by side**, tap or click a row to pin its profile and recorded stops above the table. Tap another row to switch, or the same row to unpin. Hovering a row or focusing its dive name temporarily previews that dive without changing the pin, range or median. Choose **Details** to inspect just that dive. Select a column heading to sort, then select it again to reverse. Pale bars compare depth, duration, and temperature within the selection; negative temperatures extend left of zero. Missing readings have no bar and sort last in either direction. Sorting the table does not reorder the profiles.
- **Deco** means a mandatory decompression stop was recorded at some point in the dive. Red steps show the deepest **recorded stop depth** in metres at each waypoint, not a calculated ascent limit. Light red shading extends from the surface to each recorded run. An isolated reading appears as a vertical line without any assumed duration. Safety stops and zero or missing no-decompression time do not count. **No** means no mandatory stop was recorded in the checked profile; **—** or **Unknown** means stop data is unavailable.
- Open **Library statistics** from Find or Explore to compare selection and library totals, monthly activity, decompression dives, depth, duration, temperature, CNS and GF99. Choose a bar or segment to select its dives and fit their mapped sites. A depth-versus-duration point selects one dive without moving the map.
- Keyboard navigation uses filled controls, underlined labels, and map or chart markers instead of focus borders. Clicking or tapping does not draw a focus ring.
- Selected map flags use fuchsia ink and a ring. Selection controls and primary actions keep their Lagoon teal. For up to three profiles the legend follows each line’s solid, dashed or dotted pattern; for larger selections the pale teal band shows the depth range and the dark line shows the median.
- Field Atlas draws with WebGL 2 (MapLibre GL). Online, it loads the visible NOAA ETOPO 2022 ocean grid and finer coastal grids where available, with an OpenStreetMap ocean mask. Offline, the world land overview and cached dive locations remain available; detailed basemaps and depths require a connection. The chart identifies the grid, datum and limits; it is **not for navigation**. Without WebGL, Find, profiles, imports and Settings still work.
- The centre crosshair shows approximate depth (≈−120 m) or land elevation (≈+450 m). **Settings → About → At map centre** identifies the source and vertical datum. Unsupported inland water and missing or conflicting samples give no reading.
- **Find dives** lists the number, site and month of each dive. **Explore** opens beside the list on desktop. On phones, use **‹ Dive list** to return to the same results, filters and selection.
- Open **Layers** at the bottom centre. It starts on **Colours** and reopens the last group you used in this tab, even after a reload. Find and Explore resize above the drawer. The bar has quick switches for **Contour lines**, **Hillshading** and **Highest & lowest**. Choose **Colours** for the land and water palettes, ranges and fits, **Land** for land overlays, **Sea** for undersea landmarks and wrecks, or **Geology** for tectonic plates, volcanoes and earthquakes. Press ↑ on a group to focus its first available control. Close the tray to keep the quick switches, or use **Layers** or Escape to hide the bar. Fitting continues with the tray or bar closed.
- **Hillshading** lights land and seabed from the northwest using the same NOAA samples, including cached grids offline. It starts off and remembers your choice. At simulated sea levels, the lighting follows the original grid on both sides of the moving waterline. Light and shadow show slope, not additional depth or elevation data. Readings, contour lines and colour limits are unchanged.
- **Geology** switches are independent, remembered and initially off. Select a boundary, triangle or circle for its source and details, or focus the map and press Enter at the crosshair. **Earthquakes** shows USGS events since 1900. Auto raises the minimum magnitude as needed to keep at most 300 circles in view. Zoom in for smaller events. Enter a stricter minimum in 0.1 steps or clear it for Auto. The two year rings change only the colours, from cool for older events to warm for newer ones. Larger circles indicate stronger earthquakes. [Sources and coverage](chart/README.md#geology).
- In **Colours**, **Fit to view** maps the shallowest and deepest visible water to the ends of the colour scale. It starts off. When switched on, the grayscale slider is locked at both rail ends until you switch fit off, then you can adjust the current limits. **Contour lines** independently adds labelled depth lines from the same grids. Neither setting changes the crosshair reading.
- **Sea → Undersea landmarks** labels named seafloor features. Approximate negative metres come from the loaded NOAA grid at the label point, not the deepest or highest part of the feature. It is off by default. Names and positions: IHO-IOC GEBCO Gazetteer of Undersea Feature Names, [www.gebco.net](https://www.gebco.net/data-products/undersea-feature-names).
- **Sea → Sea surface temperature** starts off. Enabling it or choosing **Latest** selects the newest complete Monday–Sunday average in the [NOAA archive](chart/README.md#sea-surface-temperature). Use **Year** and **Week of year** to explore earlier weeks from September 1981. The blue-to-red overlay and °C beside depth are surface estimates, not live conditions, forecasts or temperatures at dive depth. Recent weeks can be preliminary; incomplete weeks, land and some coastal cells have no reading. Online only; pauses during sea level simulation.
- **History** maps the grid cell containing the crosshair and compares all years. Drag the graph or use ← → for dates, ↑ ↓ for year. Adjust **Fade older years** or compare **Current** with **Stronger** (default). Tap the chart icon beside the date to follow that week across years. The exact dates change with the highlighted year. The dashed line shows the linear trend in °C per decade over all available years for that week. It skips missing observations and does not refit when you zoom. **All weeks** returns to the seasonal view. Use **+** and **−** below either plot to zoom and automatically rescale temperatures.
- **Sea → Wrecks** shows public wreck-associated locations worldwide. A numbered liner counts nearby records; zoom in to separate them or inspect the members. Select a wreck for the point type and source. Positions may be historical, deliberately generalised, or a dive entry or mooring. Not for navigation, confirmation of remains or permission to dive. [Catalogue downloads and credits](chart/wreck-dives/v13-20261215/credits.html).
- Land is always coloured where valid elevations are available. **Land colours** starts at 0–5,000 m. Drag either handle or use the arrow keys, just as for depth. **Fit land to view** follows the lowest and highest visible elevations. Turn it off to adjust those limits. **Contour lines** adds elevation lines (labelled with a `+`) alongside depth lines; changing the colours never changes their values.
- **Sea → Sea level** starts off. Switch it on to drag from all land (−12,000 m) to all water (+9,000 m), or enter whole metres such as −120 or 10. **Reset** or switching it off restores today’s 0 m map and scale settings. This is a grid-height comparison, not a flood model. Colours and fits follow the simulated level; readings, contours and markers keep their original values. Grey means no displayed grid. [Data limits and inland water](chart/BATHYMETRY.md#sea-level).
- **Roads** starts off and keeps your previous terrain setting. **Rivers** starts on. Both switches remember your choice. Rivers shows mapped river areas and, from zoom 9, waterway lines including streams and canals. Zoomed-out coverage is partial. Hiding rivers does not remove lakes, change the ocean mask or turn riverbeds into elevation samples.
- **Ferry routes** is a separate, remembered switch, off by default. From zoom 3, dashed plum lines show [mapped OpenStreetMap crossings](chart/README.md#optional-ferry-routes), not traffic, schedules or confirmation of service. Visited regions can be reused offline.
- **Highest & lowest** compares [recorded summits and surveyed deeps](chart/BATHYMETRY.md#highest--lowest) with visible NOAA samples. Named readings point to the source location; ≈ marks a grid estimate. Coverage is partial. It starts off and remembers your choice independently of colours, contours and labels.
- **Mountain names** is an independent, remembered switch, off by default. It labels [selected regional summits](chart/README.md#optional-mountain-names) from zoom 6 and switches to local OpenStreetMap names at zoom 10. Heights appear in metres when available; ≈ marks model estimates. Labels yield to place names.
- **Layers → Colours → Satellite** blends [Esri World Imagery](infra/README.md#optional-field-atlas-imagery) over the chart, including building footprints. Turn it on for a 50% blend, then drag **Photo opacity** from 0% (chart) to 100% (photography). Overlays and readings stay on top. Photos show present-day geography, not simulated coastlines. Satellite starts off, needs a connection and is not saved for offline use.
- Zoom to **22**. Beside the scale, **Topo grid** shows the approximate north–south spacing of elevation or depth samples. **Satellite** shows metres per pixel of the delivered tile at map centre. Red text with a factor such as **x4** means the map is magnifying that tile because finer imagery is unavailable. Hover for the separate display scale in metres per CSS pixel. Neither scale indicates sensor resolution or positional accuracy.
- This browser also remembers whether **Contour lines**, **Undersea landmarks** and **Wrecks** are on. All three default off. Fit switches start off each time you open Field Atlas; manual limits are not saved.
- Incremental, cancellable multi-file import with SHA-256 source hashing and worker-assisted file processing
- Stable dive identities, exact duplicate skipping, and conflict reporting without silent overwrite
- Searchable, selectable dive and coordinate tables with atomic dependent-data removal
- Case-insensitive Location/Site matching, actionable unmatched-site reporting, and additive coordinate imports where the newest matching row wins
- System-aware light/dark theme with an on-device user override
- Versioned JSON backup with validated merge or transactional replace restore
- Microsoft sign-in, owner-issued invitations and revocation, private per-user cloud libraries
- Revision-checked changes, unencrypted offline viewing cache, storage health and installable public shell

## Run locally

The application uses browser modules and service workers. For static-shell development, serve it over HTTP rather than opening `index.html` directly:

```sh
npx serve .
```

Then open the printed local URL. The cloud library requires the same-origin Functions API and configured Microsoft identity; authenticated local development and deployment are documented in [Azure Functions operations](infra/README.md).

### Tests

Use Node.js 24 and run `npm ci` after checkout. While iterating, run the tests for the feature you changed, for example:

```sh
npm test -- tests/parser.test.js
node --test server/tests/api.node.mjs
npx playwright install chromium
npm run test:browser -- tests/browser/settings-import.spec.js
```

`npm run check:fast` runs all Vitest, server and static checks without a browser. `npm run check` adds the entire Chromium suite; install Chromium once per Playwright version (`npx playwright install --with-deps chromium` on a fresh Linux runner). Use **Verify DiveAtlas → Run workflow** for a full CI run on demand.

Ready PRs targeting `main` run the fast checks against GitHub's merge commit. The [browser selector](scripts/ci/browser-scope.mjs) adds matching specs for isolated dive chart, import, wreck or contour changes and changed browser specs. Known documentation-only edits need no Chromium. Shared files (including the service worker), CI or dependency changes, multiple feature areas, deletions/renames and unknown or unreadable diffs run the full suite. Feature-branch pushes and draft PRs do not start test runners; a newer PR update supersedes the older run.

Current Chromium, Firefox, and Safari releases with IndexedDB, Web Crypto, Web Workers, DOMParser, SVG, and ES module support are targeted. Persistent-storage behavior and install prompts vary by browser.

## Import workflow

The [`samples`](samples) folder contains two sanitized, synthetic UDDF dive profiles and the matching four-column coordinate CSV. They can be used to try the complete import and map workflow without personal dive data.

1. Sign in with Microsoft, redeem an owner-issued invitation, and refresh your library while connected. Open **Settings → Import UDDF files**. Drop `.uddf` files onto the dialog or use its file picker (up to 64 MiB per file). Upload starts immediately; the bar shows the current file transfer. The total counts every saved dive, including unmapped dives.
2. Open **Settings → Manage locations** to review saved sites and their coordinates. **Add locations** lets you drop or choose a CSV, adding new sites and updating matching coordinates. **Remove** deletes only the selected site mapping, not its dives. When offline, cached locations remain available to browse.
3. Before parsing each file, DiveAtlas saves its original bytes in your private Azure archive. A file that fails to upload is not parsed. Malformed files and files without dives remain archived; cancellation stops before the next file.
4. Wait for the save confirmation and review each file result, including any duplicate, invalid, or conflicting records. A bad file does not block valid files. A retained UDDF original does not mean its parsed dives were saved: if the library save is not confirmed, refresh and check before retrying.
5. Use **Find dives → Filter & sort** to narrow your results, then **Explore** to compare selected dives or **Library statistics** to explore the whole logbook.

Exact source reimports are skipped by SHA-256. A global dive identity uses canonical dive number/date/location/site metadata; the document-scoped UDDF ID is retained only as provenance, so unrelated files can reuse local IDs and re-exports can change them safely. Existing v1 browser libraries migrate to these keys atomically. All valid dives from one UDDF source are reconciled and written in one transaction, and deleting any constituent dive invalidates that source's completion marker so it can be reimported. Same-source identity collisions are reported and isolated before storage so unrelated valid dives still import. A different source containing the same normalized dive is skipped when content is identical. Changed content with the same stable identity is retained as a conflict for review; DiveAtlas never silently overwrites the stored dive.

## Coordinate CSV contract

The header row must contain:

| Header | Requirement |
| --- | --- |
| `Location` | Required, non-empty display text |
| `Site` | Required, non-empty display text |
| `Latitude` | Required number from -90 through 90 |
| `Longitude` | Required number from -180 through 180 |
| `Confidence` | Optional; blank or absent defaults to `Exact` |

Additional columns are accepted and ignored. Header and field whitespace is trimmed. Matching uses trimmed, whitespace-normalized, case-insensitive `Location + Site` keys while preserving display text. Duplicate or conflicting rows within one CSV are reported. On import, a matching stored key is explicitly reported and replaced by the newest valid CSV row. DiveAtlas infers an English country name from the coordinates using a locally bundled, approximate country-boundary dataset and stores it with the mapping. Offshore points outside that dataset are labeled `International waters / unassigned`.

```csv
Location,Site,Latitude,Longitude,Confidence,Notes
"Example Island, Test Region",Blue Wall,28.12345,-17.54321,Surveyed,Optional note
"Example Island, Test Region",Second Site,28.10000,-17.50000,,Defaults to Exact
```

## Cloud library, offline viewing, and backups

Dives, profiles, mappings, import history, and settings are saved as a validated versioned snapshot in your private cloud library. Coordinate CSV imports and location removals send only changed mappings or removed keys, without uploading dive profiles. Unchanged or invalid-only CSVs do not trigger a save. Dive changes and restores use isolated temporary IndexedDB storage. A successful revision-checked cloud save updates the last-account cache; failed or stale writes do not change it. A dive deletion removes metadata, profiles, and dependent import history together. **Clear all data** deletes your cloud library across devices after explicit confirmation.

The map stays covered and makes no tile requests while DiveAtlas verifies access. Sign in with an invited Microsoft account; if you have a token, redeem it in Account. Settings and navigation remain available while the map is locked. The chart opens on the first useful visible depths (or a confirmed view without depth), without waiting for labels or other layers. Panning and zooming do not bring back the opening screen.

The logbook can preview the last library bound to this browser's cache, read-only, while it contacts the server. Cached dives do not prove a Microsoft identity or grant owner access. Once the server verifies the same approved account, the map can use its saved viewport while the app checks for a newer library revision. A different or denied account loses the previous view. If the browser is offline, the last approved account can view saved depth tiles on that device. A failed verification while connected does not unlock the map. Account identifies the cached account and save time. Changes require a connection and approval, and no changes are queued offline. If another device changes the revision, refresh, review the latest library, then repeat your change; the app never automatically retries a stale snapshot.

The cache is not encrypted. Sign out on shared devices: this removes the cloud cache and invalidates other tabs. Observed revocation, authentication loss, or account switching also removes cached data. Offline revocation cannot be detected until reconnecting. Clearing browser site data removes the cache and local sign-in cookie, not your cloud library; **Clear all data** removes the cloud library. Private browsing may be temporary; **Request persistent storage** can reduce cache eviction.

Download versioned DiveAtlas backups regularly. Restore supports:

- **Merge:** add missing dives and mappings, report conflicts, retain stored records.
- **Replace:** validate first, then replace all stores transactionally.

Restoring a backup into empty storage reproduces normalized dives, profiles, mappings, and import history. Keep original UDDF files separately as the source-of-truth archive.

Originals are separate from routine library reads, offline caches and JSON backups. Removing a normalized dive or restoring a backup does not remove its source file (one source can contain several dives). **Clear all data** removes all originals as well as normalized records. Older imports have no archived original unless you upload the actual file again; doing so archives it even when its normalized data is already present.

### Moving from GitHub Pages

Open the old GitHub Pages app in the browser where your original dives are stored, and use **Download backup** to export its current versioned JSON file. On `dive.miquelmartin.org`, sign in, obtain approval, and restore the file using **Merge**. Existing cloud conflicts are retained. **Replace** is a separate, confirmed destructive choice. Browser origins cannot share IndexedDB; no legacy library is silently uploaded. If legacy data exists on the new origin, **Download legacy JSON backup** exports it without changing either library.

## Privacy and offline behavior

DiveAtlas uses Microsoft authentication, a server session cookie, same-origin CSRF-protected APIs, and Azure cloud storage for private per-account dive data. Aggregate, cookie-free page views are measured with GoatCounter under the fixed path `/diveatlas`. Only the production app entry is counted, not sign-in callbacks or in-app activity. See [PRIVACY.md](PRIVACY.md#network-connections) for details and the browser opt-out.

GoatCounter receives page-view requests but never imported dive data. Map requests to VersaTiles, NOAA and, when enabled, USGS and Esri can reveal the viewed area and IP address. No dive records are included in analytics or map requests. See the [privacy notice](PRIVACY.md).

Only explicitly listed public shell assets and locally vendored dependencies are cached by the service worker. Authentication routes, API responses, and arbitrary protected pages are never put in the shell cache. The last account's library is cached separately in IndexedDB. Field Atlas keeps visited public map tiles on this device for up to 365 days from download (128 MiB cache budget). If the opening area has no usable cached chart, reconnect and choose **Try again**. **Settings → Library data & backups → Clear saved map tiles** removes these local copies without changing your library.

## Azure Functions deployment

The website and protected cloud API are hosted together on Linux Azure Functions Flex Consumption at `dive.miquelmartin.org`. [Azure Functions operations](infra/README.md) covers provisioning, explicit owner configuration, Microsoft app registration, private storage, manual DNS prerequisites and the frontend API.

Every `main` push verifies the release contents or reuses matching trusted verification. A known failed check blocks release until a fix or a deliberate full **Verify DiveAtlas** run on `main`; an older green PR cannot override it. Deployment remains manual, from `main`, through the protected `production` environment and Azure OIDC. [Release verification and deployment](infra/README.md#code-deployment) describes the gate. No automatic GitHub Pages publication remains. Hosting creation alone does not configure sign-in, publish the integrated application, or bind the custom domain.

## UDDF support and limitations

The parser targets sanitized Shearwater-style UDDF 3.2 documents and handles namespace prefixes by local element name. It imports explicit IDs when available, dive number/date, region/location/site, computer metadata, Buehlmann gradient factors, surface pressure, and waypoint time/depth/temperature/nodeco/GF/CNS/PPO2/mode fields. Mandatory stops use the positive `decodepth` of a [UDDF `decostop`](https://www.streit.cc/resources/UDDF/v3.2.3/en/decostop.html) with `kind="mandatory"`, not its duration.

When online, Field Atlas checks older profiles against retained UDDF originals using the signed-in account's import history. Matching stop data is available offline after recovery. No reupload or automatic cloud save is required. Profiles without a matching original or reliable sample alignment remain unknown.

Unsupported UDDF versions, malformed XML, missing dive profiles, and profiles without valid time/depth samples are reported per file. Manufacturer-specific extensions outside those fields are ignored. DiveAtlas does not edit or export UDDF, fetch dive files from external cloud services, accept offline edits, or cache the global map for fully offline navigation.

## License

Application code: MIT. Bundled libraries retain their notices in `vendor`. Cartography uses public-domain Natural Earth world land, OpenStreetMap data under ODbL 1.0, and NOAA NCEI bathymetry and sea surface temperature analyses. **Settings → About** lists map credits, layer guidance and original sources even when the layers are off. With Satellite active, **Map data** also shows the current Esri World Imagery contributors.
