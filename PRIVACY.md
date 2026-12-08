# DiveAtlas privacy notice

DiveAtlas at `dive.miquelmartin.org` is a cloud-backed application with private per-user libraries. Microsoft handles account sign-in; anyone can sign in, but only users who redeem an owner-issued invitation can access a library. There is no self-service access request or approval queue. The owner manages invitations and revocation, not other users' dive libraries. Azure hosts the application and stores normalized dives, profile samples, coordinate mappings, import history, and settings for your account. Imports and restores send the resulting library to the same-origin API over HTTPS. Authentication uses a server session cookie and CSRF protection.

Uploading a UDDF in **Settings** also sends its exact original contents and filename to a private archive for your account, before parsing in your browser. This includes any information in the file that the parser does not display. Malformed files and files with no usable dives are retained too. The archive records the source hash and processing status, stays out of the offline cache and JSON backups, and is removed by **Clear all data**. Removing individual normalized dives or replacing the normalized library does not erase the original exports. Historical records and JSON restores do not create source files. Coordinate CSVs are parsed locally; only their normalized mappings are saved.

## Offline cache and local storage

The last successfully loaded account library is cached in IndexedDB for offline viewing. This cache is **not encrypted**. Anyone with access to your browser profile or device may be able to inspect it; do not retain it on a shared device. A refreshed offline app labels cached viewing explicitly and cannot authenticate a Microsoft identity. Imports, deletions, restores, and mapping changes require a verified connection; there is no offline change queue.

Sign-out, observed loss of access, and account switching remove the cloud cache and displayed library. Other open tabs receive account invalidation. Revocation cannot be detected while offline, so a previously cached copy may remain available until the next connection; sign out or clear site data to remove it immediately. Offline sign-out removes local data but cannot confirm server session termination until connected. Clearing browser data removes the cache, not your cloud library. The separate legacy local library is never silently uploaded or overwritten.

A light/dark theme override is stored locally in `localStorage`; System mode stores no override. Persistent-storage permission reduces automatic cache eviction risk but is not a backup. Keep original UDDF exports and download versioned backups regularly.

## Network connections

Microsoft and Azure receive authentication and ordinary web-request information such as IP addresses and user agents, governed by [Microsoft's Privacy Statement](https://privacy.microsoft.com/privacystatement). The old GitHub Pages origin may log ordinary request information under [GitHub's Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement); its browser storage is separate from the new hostname.

DiveAtlas uses [GoatCounter](https://www.goatcounter.com/) for aggregate website traffic statistics. The browser loads GoatCounter's `count.js` from `gc.zgo.at` and sends a page-view event to `miquelmartin.goatcounter.com`. GoatCounter does not use cookies, does not place visitor identifiers or analytics data in local storage, and does not store visitor IP addresses or full user-agent headers. Its optional self-exclusion toggle can store a `skipgc` preference in local storage. Its hosted service stores aggregate analytics on Hetzner infrastructure in Finland and Germany. To avoid counting repeat visits, GoatCounter temporarily holds a site, IP-address, and user-agent mapping in server memory for up to eight hours. Depending on the site's GoatCounter configuration, aggregate statistics can include page path, referrer, browser, operating system, country derived from the IP address, language, and screen-width category. GoatCounter never receives UDDF or CSV contents, normalized dives, profiles, mappings, backups, or IndexedDB data. See [GoatCounter's privacy policy](https://www.goatcounter.com/help/privacy).

Field Atlas serves its world overview and northern Fuerteventura vector/bathymetry extracts with the application. For online cartography it requests OpenStreetMap basemap and ocean-mask tiles from [VersaTiles](https://versatiles.org/) and numeric ocean tiles from [NOAA NCEI](https://www.ncei.noaa.gov/). NOAA receives a public dataset query and standard tile bounding boxes; the centre-depth readout samples these tiles locally and does not send an exact point. Tile coordinates can reveal the viewed area, including an area fitted to mapped dives. The providers see ordinary network information such as IP addresses. These requests omit credentials and referrers and never include dive records, profile samples, filenames or account identifiers. The app does not save these third-party tiles to its offline cache.

The separate Advanced dashboard defaults to Esri World Imagery. Esri receives requests for satellite tiles plus normal network information such as the visitor's IP address, and tile coordinates can reveal the geographic area being viewed. Esri's services are governed by the [Esri Products & Services Privacy Statement](https://www.esri.com/en-us/privacy/privacy-statements/privacy-statement).

The layer control can instead display OpenStreetMap streets and can add OpenSeaMap seamarks. A provider receives requests only while its layer is displayed. OpenStreetMap's services are governed by the [OSMF privacy policy](https://osmfoundation.org/wiki/Privacy_Policy), and OpenSeaMap publishes its [privacy policy](https://www.openseamap.org/index.php?id=privacy&L=1). These tile requests never include dive records, profile samples, imported file contents, coordinate rows, country-inference results, or backup data.

MapLibre GL and its worker, Leaflet, Leaflet.markercluster, and the country-boundary coder are served with DiveAtlas. Country inference runs locally and makes no geocoding request. The Content Security Policy limits application connections to the same-origin cloud API, GoatCounter and the configured tile hosts. Microsoft sign-in is a server-directed navigation, not a third-party browser data API. The service worker caches only explicitly listed public shell assets; it never caches API responses, authentication routes, or arbitrary protected pages.

## Backups

A downloaded backup contains normalized dive data, profile samples, coordinate mappings, and import history. Treat it as personal data and store it securely. Original UDDF files remain the authoritative archive.

To migrate from GitHub Pages, download the existing JSON backup on that origin, then sign in and restore it on the new hostname. Merge retains conflicts; Replace explicitly replaces your cloud library after confirmation. No automatic cross-origin migration or upload occurs.

## Questions

Privacy behavior is implemented openly in this repository. Review or report concerns through the repository's GitHub issue tracker without attaching personal dive files.
