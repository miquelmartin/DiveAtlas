# DiveAtlas

DiveAtlas is a static, privacy-focused dive log for Shearwater-style UDDF 3.2 exports. It imports hundreds of dive files and a Location/Site coordinate table, persists a normalized library in IndexedDB, maps matched sites, and renders interactive depth profiles without uploading dive data.

## Features

- Incremental, cancellable multi-file import with SHA-256 source hashing and worker-assisted file processing
- Stable dive identities, exact duplicate skipping, and conflict reporting without silent overwrite
- Searchable, selectable dive and coordinate tables with atomic dependent-data removal
- Case-insensitive Location/Site matching, actionable unmatched-site reporting, and additive coordinate imports where the newest matching row wins
- Dense exploration dashboard with a clustered satellite map, optional street/seamark layers, viewport and date-range filtering, a flat sortable dive table with muted out-of-map reveal, and overlaid native SVG profiles with metadata tooltips
- System-aware light/dark theme with an on-device user override
- Versioned JSON backup with validated merge or transactional replace restore
- Local storage usage and persistence status, installable shell, offline application assets, and GitHub Pages deployment

## Run locally

The application uses browser modules and service workers. For static-shell development, serve it over HTTP rather than opening `index.html` directly:

```sh
npx serve .
```

Then open the printed local URL. The cloud library requires the same-origin Functions API and configured Microsoft identity; authenticated local development and deployment are documented in [Azure Functions operations](infra/README.md). To run the release checks:

```sh
npm ci
npm run check
```

`npm run check` includes focused Vitest and server coverage plus real Chrome picker/drop import flows through the strict CSP and service worker. Node.js 24 is used for Azure and CI. Current Chromium, Firefox, and Safari releases with IndexedDB, Web Crypto, Web Workers, DOMParser, SVG, and ES module support are targeted. Persistent-storage behavior and install prompts vary by browser.

## Import workflow

The [`samples`](samples) folder contains two sanitized, synthetic UDDF dive profiles and the matching four-column coordinate CSV. They can be used to try the complete import and map workflow without personal dive data.

1. Open **Data → Import dives** and use the visible native file picker (mobile or desktop), or drop one or hundreds of `.uddf` files. The selected count and names appear immediately and import starts automatically.
2. Use the separate native **Import coordinates** picker, or drop one `.csv`; it merges immediately, adding new sites and replacing matching stored coordinates with the newest row.
3. Dive files are read one at a time, the page yields between files, and cancellation stops before the next file.
4. Review every file result and any duplicate, invalid, or conflict details. A bad file does not block valid files.
5. Inspect unmatched sites, then use **View** to filter by minimum depth, duration, date range, or map viewport; click dive markers or rows to compare profiles.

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

## Local storage and backups

Dives, profile samples, coordinate mappings, import history, and settings use a versioned IndexedDB schema. Profile samples live in a separate store so browsing and filtering hundreds of dives does not load every sample into memory. A dive deletion removes metadata, profile samples, and dependent import history in one transaction. **Clear all data** clears every application store in one transaction after confirmation.

Reloading the same origin and browser profile restores the library. Clearing browser site data removes it. Private browsing may be temporary, and storage eviction policy is browser-specific. Use **Request persistent storage** where supported.

Download versioned DiveAtlas backups regularly. Restore supports:

- **Merge:** add missing dives and mappings, report conflicts, retain stored records.
- **Replace:** validate first, then replace all stores transactionally.

Restoring a backup into empty storage reproduces normalized dives, profiles, mappings, and import history. Keep original UDDF files separately as the source-of-truth archive.

## Privacy and offline behavior

DiveAtlas has no cookies, accounts, backend, upload endpoint, or remote dive-data persistence. Imported files, normalized records, and backups are not transmitted. Aggregate, cookie-free page views are measured with GoatCounter. See [PRIVACY.md](PRIVACY.md) for the complete disclosure.

GitHub Pages may log ordinary request information including IP addresses. GoatCounter receives page-view requests but never imported dive data. The map defaults to Esri satellite imagery and can switch to OpenStreetMap streets or add OpenSeaMap seamarks. A displayed layer's provider receives tile requests and IP address and can infer the viewed map area. No dive records are included in analytics or tile requests. GoatCounter and the configured tile providers are the only third-party runtime network dependencies.

The application shell and locally vendored Leaflet, clustering, and country-coder assets are cached by a service worker. Imported data remains in IndexedDB. Previously cached map tiles are not managed by DiveAtlas, so the map can require network access even while the rest of the shell works offline.

## Azure Functions deployment

The website and protected cloud API are hosted together on Linux Azure Functions Flex Consumption at `dive.miquelmartin.org`. [Azure Functions operations](infra/README.md) covers provisioning, explicit owner configuration, Microsoft app registration, private storage, manual DNS prerequisites and the frontend API.

`.github/workflows/verify.yml` verifies changes; `.github/workflows/deploy.yml` deploys only when manually requested from `main`, through the protected `production` environment and Azure OIDC. No automatic GitHub Pages publication remains. Hosting creation alone does not configure sign-in, publish the integrated application, or bind the custom domain.

## UDDF support and limitations

The parser targets sanitized Shearwater-style UDDF 3.2 documents and handles namespace prefixes by local element name. It imports explicit IDs when available, dive number/date, region/location/site, computer metadata, Buehlmann gradient factors, surface pressure, and waypoint time/depth/temperature/nodeco/GF/CNS/PPO2/mode fields. Decompression status is derived only from explicitly reported no-decompression values; older records or exports without that field display an unknown status rather than being guessed.

Unsupported UDDF versions, malformed XML, missing dive profiles, and profiles without valid time/depth samples are reported per file. Manufacturer-specific extensions outside those fields are ignored. DiveAtlas does not edit or export UDDF, synchronize between devices, fetch dive files from cloud services, or cache the global map for fully offline navigation.

## License

MIT
