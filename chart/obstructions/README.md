# Wrecks and obstructions

This optional overlay is a collection of separately licensed public observations, **not** MIT-licensed map data, a navigation product or a dive-site inventory. [Publisher notices and downloads](v1-20261210/credits.html) accompany the data. Source counts are not deduplicated across publishers or identifiers.

The original [review guide](v1-20261210/notices/READ-ME-first.md) describes the screened nine-source input: 159,622 reports, of which two have no usable cell. A cell corner is never converted to an individual point. Neither a published position nor a plotted report establishes survey accuracy, present existence or access.

Four additional source partitions supply ten named wrecks: South Australian DEW, Cyprus DLS, NOAA Florida Keys National Marine Sanctuary and Wikivoyage contributors. Two markers identify a structure and eight represent a wreck site; none has a known horizontal survey error. The ten stable identities, aliases and regions were checked against the previously plotted positions. None matches an existing pin. Nearby or similarly named reefs are not duplicates. Giannis D's explicit Wikidata link is retained as provenance: it does not locate any of the earlier generalized observations. In total the layer has 159,630 mappable reports, including 3,329 individually positioned observations.

## Files and zoom levels

`index.json` lists publishers and populated tile keys. All tiles are JSON objects keyed by source. Paths use an equirectangular grid: column zero starts at 180°W, row zero at 90°S. Empty tiles are absent from the index. The app combines counts for display only; it retains the contributing partitions and record metadata.

| Zoom | Directory | Tile span | Display |
|---|---|---|---|
| Below 3 | `overview` | 90° | Count labels for 15° areas |
| 3 to below 5 | `regions` | 30° | Count labels for 5° areas |
| 5 and above | `cells` | 10° | One-degree cell outlines and count labels |
| 8 and above | `points` | 0.5° | Published positions, excluded from the visible cell counts |

Each area row contains `[west, south, wreck, otherArtificial, unresolved, positionedWreck, positionedOther, positionedUnresolved]`. Trailing positioned zeroes may be omitted. Area labels use the geometric centre of their cell; the centre is not an observation. Point rows contain `[longitude, latitude, kind, name, sourceID, sourcePositionQuality, sourceStatus, sourceDate, evidenceURL]`. Reviewed wreck rows append an object with the stable identity, aliases, point role, datum, evidence, access note, source record, attribution and licence. Blank fields are not assertions. Dates and quality codes retain their publisher-specific meanings.

## Rebuild and cache

Run `python scripts/build-obstruction-tiles.py <screened-release.zip> <reviewed-wreck-points.zip>` from the repository root with the approved releases. The generator verifies both archive digests before reading them; do not substitute raw coordinates. Each of the three share-alike adaptations is also available as a complete, separate machine-readable download from the credits page.

Published version directories are immutable. Change the version for any revision to content or schema, update the app's versioned path and credits links, and bump its shell version. Only renderer code is precached. The versioned index and current viewport tiles use the bounded public IndexedDB cache with batched LRU eviction and one-year expiry, separate from the library. Indexed 404s are reported as missing coverage; genuinely empty regions make no tile request.
