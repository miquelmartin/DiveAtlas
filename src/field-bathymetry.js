import { VectorTile, Pbf } from "../vendor/field-vector.js";
import { chartLifetime, publicChartCache } from "./public-chart-cache.js";

const NOAA =
  "https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer";
const OSM = "https://tiles.versatiles.org/tiles/osm-vector";
const EDGE = Math.PI * 6378137;
const MAX_LAT = 85.0511287798066;
const SIZE = 256,
  COUNT = SIZE * SIZE,
  MASK_MAX_Z = 14;
const CREDIT =
  '<a href="https://www.ncei.noaa.gov/products/etopo-global-relief-model">NOAA NCEI bathymetry</a> · Ocean mask © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> via VersaTiles';

function grid(name, source, arcsec, datum, bounds, minZoom = 0) {
  const nativeZoom = Math.ceil(Math.log2((360 * 3600) / (SIZE * arcsec)));
  return {
    name,
    source,
    arcsec,
    datum,
    bounds,
    minZoom,
    nativeZoom,
    endZoom: nativeZoom + 3,
  };
}
function crm(volume, label, datum, bounds, year = 2023) {
  return grid(
    `crm_vol${volume}_${year}`,
    `NOAA CRM · ${label}`,
    1,
    datum,
    bounds,
    7,
  );
}

// Coarse to fine. Only these identifiable primary grids are requested, never the
// mixed-datum default mosaic. Footprints may contain holes: the BIP mask wins.
export const bathymetryGrids = [
  grid("ETOPO_2022_v1_15s_surface_elev", "NOAA ETOPO 2022", 15, "EGM2008", [
    -180,
    -MAX_LAT,
    180,
    MAX_LAT,
  ]),
  crm(1, "Northeast Atlantic", "EGM2008", [-77, 39, -65, 46]),
  crm(2, "Southeast Atlantic", "EGM2008", [-83, 32, -68, 39]),
  crm(3, "Florida", "EGM2008", [-84, 24, -76, 32]),
  crm(4, "Central Gulf", "EGM2008", [-92, 24, -84, 32]),
  // Use the source NetCDF vertical CRS, not the swapped catalog labels for 5 and 10.
  crm(5, "Western Gulf", "EGM2008", [-99, 24, -92, 32]),
  crm(7, "Central Pacific", "EGM2008", [-127, 37, -120.75, 44], 2025),
  crm(8, "Northwest Pacific", "EGM2008", [-127, 44, -121.75, 49], 2025),
  crm(9, "Puerto Rico", "MSL", [-68, 17, -64.25, 19]),
  crm(10, "Hawaii", "local MSL", [-161, 18, -153.5, 23]),
  grid(
    "socal_1as",
    "NOAA CRM · Southern California v2",
    1,
    "MSL",
    [-123.00001, 30.99972, -115.99999, 36.99973],
    7,
  ),
  grid(
    "monterey_ca_mhw",
    "NOAA Monterey DEM",
    1 / 3,
    "MHW",
    [-122.42005, 35.69995, -121.27995, 37.20005],
    11,
  ),
  grid(
    "guam_1_3s_20081014",
    "NOAA Guam DEM",
    1 / 3,
    "MHW",
    [144.29995, 12.99995, 145.19996, 13.90005],
    11,
  ),
];

// Shortbread water_polygons feature IDs; fixed lake surfaces in metres
// EGM2008 (2022 medians rounded to metres). Sources and exclusions: BATHYMETRY.md.
const lakes = [
  [40394863, "Lake Superior", 182], [12051513, "Lake Huron", 175],
  [12051493, "Lake Michigan", 175], [40399003, "Lake Erie", 173],
  [12063103, "Lake Ontario", 74], [5557163, "Lake Baikal", 455],
  [39877433, "Caspian Sea", -28], [202370733, "Baker Lake", 0],
].map(([id, name, surface], i) => ({ id, name, surface, source: bathymetryGrids.length + i + 1 }));
const lakeByID = new Map(lakes.map(lake => [lake.id, lake]));
// Identical source spacing, distinct contour datums. Never register these as NOAA rasters.
export const contourGrids = [...bathymetryGrids, ...lakes.map(() => bathymetryGrids[0])];

export function tileAt(lng, lat, z) {
  const n = 2 ** z;
  const fx = (((((lng + 180) % 360) + 360) % 360) / 360) * n;
  const fy = Math.max(
    0,
    Math.min(
      n,
      ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n,
    ),
  );
  const x = Math.floor(fx),
    y = Math.min(n - 1, Math.floor(fy));
  return { z, x, y, u: fx - x, v: Math.min(1 - Number.EPSILON, fy - y) };
}
export function parentTile(t, cap) {
  const z = Math.min(t.z, cap),
    scale = 2 ** (t.z - z);
  return {
    z,
    x: Math.floor(t.x / scale),
    y: Math.floor(t.y / scale),
    scale,
    dx: t.x % scale,
    dy: t.y % scale,
  };
}
function bounds(t) {
  const n = 2 ** t.z;
  const lat = (y) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  return [
    (t.x / n) * 360 - 180,
    lat(t.y + 1),
    ((t.x + 1) / n) * 360 - 180,
    lat(t.y),
  ];
}
function overlaps(a, b) {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}
export function numericTileURL(id, { z, x, y }) {
  const span = (2 * EDGE) / 2 ** z;
  const bbox = [
    x * span - EDGE,
    EDGE - (y + 1) * span,
    (x + 1) * span - EDGE,
    EDGE - y * span,
  ];
  return `${NOAA}/exportImage?${new URLSearchParams({
    bbox: bbox.join(","),
    bboxSR: "3857",
    imageSR: "3857",
    size: `${SIZE},${SIZE}`,
    format: "bip",
    pixelType: "F32",
    interpolation: "RSP_NearestNeighbor",
    mosaicRule: JSON.stringify({
      mosaicMethod: "esriMosaicLockRaster",
      lockRasterIds: [id],
    }),
    f: "image",
  })}`;
}
export function decodeBip(bytes) {
  if (bytes.byteLength !== COUNT * 4 + COUNT / 8)
    throw new Error("Invalid NOAA numeric tile");
  return {
    values: new DataView(bytes, 0, COUNT * 4),
    mask: new Uint8Array(bytes, COUNT * 4),
  };
}
export function elevation(tile, index) {
  if (!(tile.mask[index >> 3] & (128 >> (index & 7)))) return NaN;
  const v = tile.values.getFloat32(index * 4, true);
  return Number.isFinite(v) && Math.abs(v) <= 12000 ? v : NaN;
}

function polygons(layer, keep) {
  const features = [];
  for (let i = 0; i < (layer?.length || 0); i++) {
    const f = layer.feature(i);
    if (f.type === 3 && (!keep || keep(f))) features.push(f.loadGeometry());
  }
  return { extent: layer?.extent || 4096, features };
}
function decodeOcean(bytes) {
  const { ocean, water_polygons } = new VectorTile(new Pbf(new Uint8Array(bytes))).layers;
  return { ...polygons(ocean), inland: water_polygons };
}
const namedLake = f => f.properties.kind === "water" && lakeByID.get(f.id);
const caspianBasin = [44,35,56,49];
const lakeRegions = [[-94,40,-75,50],[-99,62,-93,66],[102,50,112,57],caspianBasin];
function knownLakes(mask, t) {
  if (mask.known) return mask.known;
  const layer = mask.inland, extent = layer?.extent || 4096;
  const known = mask.known = new Map();
  if (!layer) return known;
  const area = bounds(t);
  if (!lakeRegions.some(region => overlaps(area,region))) return known;
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    if (f.type !== 3) continue;
    const lake = namedLake(f);
    if (lake) {
      if (!known.has(lake)) known.set(lake, { extent, features: [] });
      known.get(lake).features.push(f.loadGeometry());
    }
  }
  return known;
}
const otherWaters = mask => mask.other ??= polygons(mask.inland, f => !namedLake(f));
// Shortbread also puts the landlocked Caspian (and its salt lagoon) in
// `ocean`, even at overview zooms which omit the named lake polygon. Veto
// those rings as marine; this envelope can never grant a lake depth.
function marineMask(mask, t) {
  if (mask.marine) return mask.marine;
  const basin = caspianBasin, p = parentTile(t, MASK_MAX_Z);
  if (!mask.features.length || !overlaps(bounds(p), basin)) return mask;
  const nw = tileAt(basin[0], basin[3], p.z), se = tileAt(basin[2], basin[1], p.z);
  const coord = (a, b, d) => (a + b - d) * mask.extent;
  const left = coord(nw.x,nw.u,p.x), top = coord(nw.y,nw.v,p.y),
    right = coord(se.x,se.u,p.x), bottom = coord(se.y,se.v,p.y);
  const features = mask.features.map(rings => rings.filter(ring =>
    !ring.every(({ x, y }) => x >= left && x <= right && y >= top && y <= bottom)
  )).filter(rings => rings.length);
  return mask.marine = { extent: mask.extent, features };
}
export function isOcean(mask, u, v) {
  const x = u * mask.extent,
    y = v * mask.extent;
  return mask.features.some((rings) => {
    let inside = false;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i],
          b = ring[j];
        if (
          a.y > y !== b.y > y &&
          x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x
        )
          inside = !inside;
      }
    }
    return inside;
  });
}
// In 256-cell tile coordinates: false for land, true for open water, otherwise
// the original ocean rings (including holes), reusable at any drawing scale.
function waterFootprint(mask, tile) {
  if (!mask.features.length) return false;
  const { scale, dx, dy } = parentTile(tile, MASK_MAX_Z);
  const span = mask.extent / scale, unit = SIZE / span;
  const west = dx * span, north = dy * span, east = west + span, south = north + span;
  const path = new Path2D();
  let hasEdge = false;
  for (const rings of mask.features)
    for (const ring of rings) {
      let prev = ring.at(-1);
      for (let i = 0; i < ring.length; i++) {
        const point = ring[i], { x, y } = point,
          px = x * unit - SIZE * dx,
          py = y * unit - SIZE * dy;
        if (i === 0) path.moveTo(px, py);
        else path.lineTo(px, py);
        // A conservative intersection test: even a sub-cell island must keep
        // its path. Only skip the screen mask when no edge can enter the tile.
        hasEdge ||= Math.max(x, prev.x) > west && Math.min(x, prev.x) < east &&
          Math.max(y, prev.y) > north && Math.min(y, prev.y) < south;
        prev = point;
      }
    }
  return hasEdge ? path : isOcean(mask, (dx + 0.5) / scale, (dy + 0.5) / scale);
}

function addFootprint(a, b) {
  if (a === true || b === true) return true;
  if (!a || !b) return a || b;
  const union = new Path2D(a);
  union.addPath(b);
  return union;
}

// Fast-path a tile wholly inside a single lake; at a shore, test only
// antialiased boundary pixels for exact cell-centre containment. -1 denotes
// a crossed edge with a dry centre; it may keep land, never supply water.
function lakeCells(ctx, paths, scale) {
  if (!paths.length) return null;
  const cells = new Int8Array(COUNT);
  for (const [lake, path] of paths) {
    if (path === true) return cells.fill(lake.source);
    ctx.clearRect(0,0,SIZE,SIZE);
    ctx.fill(path);
    const rgba = ctx.getImageData(0,0,SIZE,SIZE).data;
    const native = scale > 1 ? new Uint8Array((SIZE/scale)**2) : null;
    for (let i = 0; i < COUNT; i++) {
      const a = rgba[i*4+3];
      if (!a) continue;
      const x = i%SIZE, y = i>>8;
      if (a !== 255 && !ctx.isPointInPath(path,x+.5,y+.5)) {
        if (!cells[i]) cells[i] = -1;
        continue;
      }
      // Enlarging the vector outline must not promote a native land sample.
      if (native) {
        const col = Math.floor(x/scale), row = Math.floor(y/scale), k = row*(SIZE/scale)+col;
        if (!native[k]) native[k] = ctx.isPointInPath(path,(col+.5)*scale,(row+.5)*scale) ? 1 : 2;
        if (native[k] === 2) { cells[i] = -2; continue; }
      }
      cells[i] = lake.source;
    }
  }
  return cells;
}

// Red is ocean coverage. Add inland water in green without disturbing the
// ocean channel used by depth fitting and the coastal estimate shader.
export function paintWaterMask(ctx, shore, inland) {
  ctx.fillStyle = shore === true ? "red" : "black";
  ctx.fillRect(0,0,SIZE,SIZE);
  if (shore && shore !== true) {
    ctx.fillStyle = "red";
    ctx.fill(shore);
  }
  if (inland) {
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = "lime";
    if (inland === true) ctx.fillRect(0,0,SIZE,SIZE);
    else ctx.fill(inland);
  }
}

export const seaLevelLimits = { min: -12000, max: 9000 };

// Depth in metres; use more of the colour scale offshore than the local 0–200 m chart.
const stops = [
  [0, 225, 239, 218],
  [10, 195, 223, 207],
  [25, 170, 211, 195],
  [50, 146, 196, 184],
  [100, 121, 179, 173],
  [200, 100, 161, 164],
  [800, 78, 143, 153],
  [2500, 59, 119, 137],
  [5000, 39, 88, 114],
  [8000, 24, 58, 86],
  [12000, 13, 35, 58],
];
export const depthColours = stops.map(([, r, g, b]) => [r, g, b]);
// Metres above the grid datum. The legend and shader share these stops.
export const terrainStops = [
  [0, 193, 209, 150],
  [250, 157, 181, 125],
  [750, 225, 199, 137],
  [1500, 197, 145, 102],
  [3000, 155, 119, 105],
  [5000, 248, 243, 227],
];
const palette = new Uint8Array(12001 * 3);
for (let d = 0, j = 1; d <= 12000; d++) {
  while (d > stops[j][0]) j++;
  const a = stops[j - 1],
    b = stops[j],
    t = (d - a[0]) / (b[0] - a[0]);
  for (let c = 0; c < 3; c++)
    palette[d * 3 + c] = Math.round(a[c + 1] + t * (b[c + 1] - a[c + 1]));
}
function paintUnresolved(gridTile, sub, rgba, resolved, chart, source, lakeMap, marine) {
  let filled = 0;
  for (let y = 0; y < SIZE; y++) {
    const row = Math.floor((sub.dy * SIZE + y + 0.5) / sub.scale) * SIZE;
    for (let x = 0; x < SIZE; x++) {
      const pixel = y * SIZE + x;
      if (resolved?.[pixel]) continue;
      const lakeID = lakeMap?.[pixel];
      if (lakeID > 0 && source !== 1) continue;
      let value = elevation(
        gridTile,
        row + Math.floor((sub.dx * SIZE + x + 0.5) / sub.scale),
      );
      if (!Number.isFinite(value)) continue;
      if (resolved) resolved[pixel] = 1;
      filled++;
      // Sea-level colours use the source height, before lake datum conversion
      // or present-day shoreline exclusions. This is never a new sounding.
      if (chart) {
        chart.elevations[pixel] = value;
        if (chart.elevationSources) chart.elevationSources[pixel] = source;
      }
      if (lakeID === -2) continue;
      if (lakeID > 0) {
        value -= lakes[lakeID - bathymetryGrids.length - 1].surface;
        if (value >= 0) continue;
      } else if (lakeID < 0 && value < 0) continue;
      if (chart) {
        // One channel per cell: positive depth, negative terrain (offset by
        // one so valid zero elevation is distinct from missing data).
        chart.samples[pixel * 2] = value >= 0 ? -1 - value : -value;
        chart.sources[pixel] = lakeID > 0 ? lakeID : source;
      }
      if (value >= 0) {
        // A registered dry cell can disagree with the vector coast. Mark it
        // separately for display only; never mark an absent BIP value.
        if (chart && marine && !lakeID && sub.z === bathymetryGrids[source - 1].nativeZoom) {
          chart.drySources ??= new Uint8Array(COUNT);
          chart.drySources[pixel] = source;
        }
        continue;
      }
      if (chart) continue;
      const i = pixel * 4;
      rgba[i + 3] = 255;
      const c = Math.round(-value) * 3;
      rgba[i] = palette[c];
      rgba[i + 1] = palette[c + 1];
      rgba[i + 2] = palette[c + 2];
    }
  }
  return filled;
}

const abort = () => new DOMException("Aborted", "AbortError");
const cold = Symbol("chart tile not in memory");
// Share mask/data requests across the renderer and readout without letting a
// cancelled caller kill a tile another caller still needs.
export function sharedCache(limit) {
  const cache = new Map(),
    pending = new Map();
  return {
    async get(key, signal, load, memoryOnly = false) {
      if (signal?.aborted) throw abort();
      if (cache.get(key)?.until > Date.now()) {
        const value = cache.get(key);
        cache.delete(key);
        cache.set(key, value);
        return value;
      }
      if (memoryOnly) throw cold;
      let job = pending.get(key);
      if (!job) {
        const ctl = new AbortController();
        job = { ctl, users: 0 };
        pending.set(key, job);
        job.result = Promise.resolve()
          .then(() => load(ctl.signal))
          .then((value) => {
            if (!ctl.signal.aborted && value.until > Date.now()) {
              cache.set(key, value);
              if (cache.size > limit) cache.delete(cache.keys().next().value);
            }
            return value;
          })
          .finally(() => {
            if (pending.get(key) === job) pending.delete(key);
          });
      }
      job.users++;
      let cancel;
      try {
        if (!signal) return await job.result;
        return await Promise.race([
          job.result,
          new Promise((_, reject) => {
            cancel = () => reject(abort());
            signal.addEventListener("abort", cancel, { once: true });
          }),
        ]);
      } finally {
        if (cancel) signal.removeEventListener("abort", cancel);
        if (--job.users === 0 && pending.get(key) === job) {
          pending.delete(key);
          job.ctl.abort();
        }
      }
    },
    clear() {
      for (const { ctl } of pending.values()) ctl.abort();
      pending.clear();
      cache.clear();
    },
  };
}
const retryableStatus = new Set([408, 429, 500, 502, 503, 504]);
class TransientChartError extends Error {}

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abort());
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, Math.min(ms, 2147483647));
    const cancel = () => {
      clearTimeout(timer);
      reject(abort());
    };
    signal.addEventListener("abort", cancel, { once: true });
  });
}

function downloader() {
  let active = 0;
  const queue = [], retryAfter = new Map();
  async function attempt(url, origin, signal, mediaTypes, retrying) {
    if (signal.aborted) throw abort();
    if (active >= 6) {
      await new Promise((resolve, reject) => {
        const cancel = () => {
          queue.splice(queue.indexOf(wake), 1);
          reject(abort());
        };
        const wake = () => {
          signal.removeEventListener("abort", cancel);
          resolve();
        };
        signal.addEventListener("abort", cancel, { once: true });
        queue.push(wake);
      });
    } else active++;
    const ctl = new AbortController(),
      cancel = () => ctl.abort();
    const timeout = setTimeout(cancel, 20000);
    try {
      if (signal.aborted) throw abort();
      if (globalThis.navigator?.onLine === false) throw new Error("No saved chart tile for this area");
      // Another request may have closed this origin while we queued for a slot.
      if (retryAfter.get(origin) > Date.now()) return null;
      signal.addEventListener("abort", cancel, { once: true });
      const response = await fetch(url, {
        signal: ctl.signal,
        mode: "cors",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        // A retired NOAA object ID can be reused; don't replay an HTTP-cached export under its new name.
        cache: url.startsWith(NOAA) ? "no-store" : retrying ? "reload" : "default",
      });
      if (retryableStatus.has(response.status)) {
        const header = response.headers.get("retry-after")?.trim();
        let until = /^\d+$/.test(header) ? Date.now() + Number(header) * 1000
          : header && /[a-z]{3}/i.test(header) ? Date.parse(header) : NaN;
        // Cross-origin services need not expose Retry-After to JavaScript.
        if (response.status === 429 && !Number.isFinite(until)) until = Date.now() + 60000;
        if (Number.isFinite(until)) retryAfter.set(origin, Math.max(retryAfter.get(origin) ?? 0, until));
        throw new TransientChartError(`Chart service unavailable (${response.status})`);
      }
      if (response.status !== 200)
        throw new Error(`Chart service unavailable (${response.status})`);
      const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      if (type && !mediaTypes.includes(type)) throw new Error("Unexpected chart response type");
      const bytes = await response.arrayBuffer();
      return {
        bytes, fetched: Date.now(),
        storable: !/\b(no-store|private)\b/i.test(response.headers.get("cache-control") ?? ""),
      };
    } catch (error) {
      if (signal.aborted) throw abort();
      if (ctl.signal.aborted) throw new TransientChartError("Chart service timed out", { cause: error });
      ctl.abort(); // Discard any unread error response before releasing its slot.
      // Fetch rejects network errors (including interrupted response bodies) with TypeError.
      if (error instanceof TypeError) throw new TransientChartError("Chart network request failed", { cause: error });
      throw error;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      if (queue.length) queue.shift()();
      else active--;
    }
  }
  return async (url, signal, mediaTypes) => {
    const origin = new URL(url).origin;
    let retries = 0, next = 0;
    while (!signal.aborted) {
      const cooldown = retryAfter.get(origin) ?? 0;
      const delay = Math.max(cooldown, next) - Date.now();
      if (delay > 0) {
        // Spread waiters at the end of a shared cooldown. Neither sleep nor
        // queued cooldown checks spend a network attempt or hold a fetch slot.
        await pause(delay + (cooldown >= next ? Math.random() * 1000 : 0), signal);
        continue;
      }
      try {
        const result = await attempt(url, origin, signal, mediaTypes, retries > 0);
        if (result) return result;
      } catch (error) {
        if (!(error instanceof TransientChartError) || retries === 3) throw error;
        next = Date.now() + 1000 * 2 ** retries * (0.8 + 0.4 * Math.random());
        retries++;
      }
    }
    throw abort();
  };
}
function catalogURL() {
  const names = bathymetryGrids.map((g) => `'${g.name}'`).join(",");
  const params = new URLSearchParams({
    where: `Category=1 AND Name IN (${names})`,
    outFields: "OBJECTID,Name,LowPS",
    returnGeometry: "false",
    f: "json",
  });
  return `${NOAA}/query?${params}`;
}
function decodeCatalog(bytes) {
  const data = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(data.features))
    throw new Error("NOAA grid catalog unavailable");
  const ids = new Map();
  for (const { attributes: a } of data.features) {
    const grid = bathymetryGrids.find((g) => g.name === a.Name);
    if (
      grid &&
      Number.isSafeInteger(a.OBJECTID) && a.OBJECTID > 0 &&
      Math.abs(a.LowPS * 3600 - grid.arcsec) < 0.001
    ) {
      if (ids.has(grid.name) || [...ids.values()].includes(a.OBJECTID))
        throw new Error("Ambiguous NOAA grid registration");
      ids.set(grid.name, a.OBJECTID);
    }
  }
  return ids;
}
const tileKey = (t) => `${t.z}/${t.x}/${t.y}`;
const catalogKey = `catalog-v1:${NOAA}:${JSON.stringify(bathymetryGrids.map(g => [g.name, g.arcsec, g.datum]))}`;
let nextProvider = 0;

/** URL requests contain only fixed catalog criteria or canonical XYZ tile footprints.
 * sample() reports a positive depth below the named datum or, with includeLand,
 * a non-negative elevation on dry land. Neither is a surveyed sounding.
 */
export function createBathymetryProvider(maplibregl, disk = publicChartCache) {
  const schema = `atlasbathy${++nextProvider}`,
    id = "field-bathymetry";
  const maxZoom = Math.max(...bathymetryGrids.map((g) => g.endZoom));
  const cache = sharedCache(40),
    vectors = sharedCache(40),
    masks = new WeakMap(),
    registry = sharedCache(1),
    liveRegistry = sharedCache(1),
    download = downloader();
  let destroyed = false, latestCatalog;
  async function fetchTile(key, url, signal, decode, epoch, mediaTypes) {
    const { bytes, fetched, storable } = await download(url, signal, mediaTypes);
    const value = decode(bytes);
    if (storable && !signal.aborted) await disk.write(key, bytes, epoch, fetched);
    return { value, until: storable ? fetched + chartLifetime : 0 };
  }
  function vectorBytes(bytes) {
    // Shortbread is an MVT (a sequence of protobuf layer fields), not a 200 HTML/JSON error.
    if (bytes.byteLength && new Uint8Array(bytes)[0] !== 26)
      throw new Error("Invalid basemap tile");
    masks.set(bytes, decodeOcean(bytes));
    return bytes;
  }
  function vectorTile(key, signal, memoryOnly) {
    if (!/^\d+\/\d+\/\d+$/.test(key)) throw Error("Invalid chart tile");
    const url = `${OSM}/${key}`, id = `shortbread-v1:${url}`;
    return vectors.get(key, signal, async (s) => {
      const saved = await disk.read(id, vectorBytes);
      return saved.value ? saved : fetchTile(id, url, s, vectorBytes, saved.epoch,
        ["application/vnd.mapbox-vector-tile", "application/x-protobuf", "application/octet-stream"]);
    }, memoryOnly).then(entry => entry.value);
  }
  async function maskFor(t, signal, memoryOnly) {
    const bytes = await vectorTile(tileKey(parentTile(t, MASK_MAX_Z)), signal, memoryOnly);
    return masks.get(bytes);
  }
  function oceanFootprint(mask, t) {
    // At regional scale the land silhouette and depth tile share this path.
    // Each of these XYZs has its own vector tile, not an overzoomed parent.
    if (t.z >= 2 && t.z <= 4) return mask.footprint ??= waterFootprint(mask, t);
    return waterFootprint(mask, t);
  }
  // A saved catalog can identify saved bytes. Never use a year-old object ID for a new export.
  async function liveRegistration(signal, epoch) {
    const result = await liveRegistry.get("live", signal, async (s) => {
      const { bytes, fetched, storable } = await download(catalogURL(), s, ["application/json"]);
      const value = decodeCatalog(bytes);
      const complete = value.size === bathymetryGrids.length;
      if (storable && complete && !s.aborted) await disk.write(catalogKey, bytes, epoch, fetched);
      const until = fetched + 10 * 60 * 1000;
      latestCatalog = { value, until: storable && complete ? fetched + chartLifetime : until };
      return { value, until };
    });
    return result.value;
  }
  function registration(signal, memoryOnly) {
    if (latestCatalog?.until > Date.now()) return Promise.resolve(latestCatalog.value);
    return registry.get("ids", signal, async (s) => {
      const saved = await disk.read(catalogKey, decodeCatalog);
      if (saved.value?.size === bathymetryGrids.length) return saved;
      await liveRegistration(s, saved.epoch);
      return latestCatalog;
    }, memoryOnly).then(entry => entry.value);
  }
  async function dataFor(g, t, signal, ids, memoryOnly) {
    const sub = parentTile(t, g.nativeZoom);
    const key = oid => `noaa-bip256-nearest-3857-v1:${NOAA}:${g.name}:${g.arcsec}:${g.datum}:${oid}/${tileKey(sub)}`;
    const hint = (ids ?? await registration(signal, memoryOnly)).get(g.name);
    const result = await cache.get(key(hint), signal, async (s) => {
      const saved = await disk.read(key(hint), decodeBip);
      if (hint && saved.value) return saved;
      const oid = (await liveRegistration(s, saved.epoch)).get(g.name);
      if (!oid) throw new Error(`NOAA grid registration unavailable: ${g.name}`);
      if (oid !== hint) {
        // The publisher renumbered this grid. Use the new binding for disk and RAM.
        const rebound = await dataFor(g, t, s, new Map([[g.name, oid]]));
        return { value: rebound.data, until: 0 };
      }
      return fetchTile(key(oid), numericTileURL(oid, sub), s, decodeBip, saved.epoch, ["application/octet-stream"]);
    }, memoryOnly);
    return { data: result.value, sub };
  }
  async function renderTile(t, signal, relative, includeInland) {
    const { z } = t, area = bounds(t);
    const grids = bathymetryGrids.filter(
      (g) => z >= g.minZoom && z < g.endZoom && overlaps(area, g.bounds),
    );
    if (!grids.length) return null;
    // The catalog query is identical everywhere; overlap it with the first masks.
    // A dry tile needs no NOAA export and does not depend on catalog availability.
    if (signal.aborted) throw abort();
    const interest = new AbortController(), leaveCatalog = () => interest.abort();
    signal.addEventListener("abort", leaveCatalog, { once: true });
    const registering = Promise.allSettled([registration(interest.signal)]);
    let shore, marine, inland = false, catalogResult;
    const lakePaths = [];
    try {
      const mask = await maskFor(t, signal);
      marine = shore = oceanFootprint(marineMask(mask, t), t);
      for (const [lake, polygon] of knownLakes(mask, parentTile(t,MASK_MAX_Z))) {
        const path = waterFootprint(polygon, t);
        if (!path) continue;
        if (z < bathymetryGrids[0].endZoom) {
          lakePaths.push([lake, path]);
          shore = addFootprint(shore, path);
        } else inland = addFootprint(inland, path);
      }
      if (!shore && !includeInland?.()) return null;
      if (relative && shore !== true) {
        inland = addFootprint(inland, waterFootprint(otherWaters(mask), t));
      }
      [catalogResult] = await registering;
    } finally {
      signal.removeEventListener("abort", leaveCatalog);
      leaveCatalog(); // No pending catalogue retries on behalf of dry or failed masks.
    }
    if (catalogResult.status === "rejected") throw catalogResult.reason;
    if (lakePaths.some(([, path]) => path === true)) grids.splice(1); // only ETOPO contains these lake beds
    let g = grids.pop();
    let part = await dataFor(g, t, signal, catalogResult.value);
    const canvas =
      typeof OffscreenCanvas === "function"
        ? new OffscreenCanvas(SIZE, SIZE)
        : document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: relative }),
      image = relative ? null : ctx.createImageData(SIZE, SIZE);
    const chart = relative ? {
      shore, inland, samples: new Float32Array(COUNT * 2), sources: new Uint8Array(COUNT),
      elevations: new Float32Array(COUNT).fill(NaN),
    } : null;
    const lakeMap = lakeCells(ctx, lakePaths, parentTile(t,bathymetryGrids[0].nativeZoom).scale);
    // Only lake tiles can change or exclude a source ID during datum conversion.
    if (chart && lakeMap) chart.elevationSources = new Uint8Array(COUNT);
    const resolved = grids.length ? new Uint8Array(COUNT) : null;
    let remaining = COUNT;
    while (true) {
      if (signal.aborted) throw abort();
      remaining -= paintUnresolved(part.data, part.sub, image?.data, resolved, chart, bathymetryGrids.indexOf(g) + 1, lakeMap, marine);
      if (!remaining || !grids.length) break;
      g = grids.pop();
      part = await dataFor(g, t, signal, catalogResult.value);
    }
    if (!relative) {
      ctx.putImageData(image, 0, 0);
      if (shore !== true) {
        ctx.globalCompositeOperation = "destination-in";
        ctx.fill(shore);
      }
      return createImageBitmap(canvas);
    }
    // Keep cell coverage for range/contours only. Rendering clips against the
    // same paths at display density, including sub-cell islands and lakes.
    let data;
    if (shore !== true && (shore || inland)) {
      paintWaterMask(ctx, shore, inland);
      data = ctx.getImageData(0, 0, SIZE, SIZE).data;
    }
    for (let i = 0; i < COUNT; i++) {
      const wet = data ? data[4*i] / 255 : Number(shore);
      chart.samples[2*i+1] = chart.samples[2*i] < 0
        ? Number(!wet && !data?.[4*i+1]) : wet;
    }
    return chart;
  }
  maplibregl.addProtocol(schema, async ({ url }, { signal }) => {
    const match = /^(\d+)\/(\d+)\/(\d+)$/.exec(url.slice(schema.length + 3));
    if (destroyed || !match) throw new Error("Unknown bathymetry tile");
    const [z, x, y] = match.slice(1).map(Number);
    if (z > maxZoom || x >= 2 ** z || y >= 2 ** z)
      throw new Error("Invalid bathymetry tile");
    return { data: await renderTile({ z, x, y }, signal, false) };
  });
  return {
    vectorTile,
    footprintFor: async (t, signal) => oceanFootprint(await maskFor(t, signal), t),
    marineFootprintFor: async (t, signal) => oceanFootprint(marineMask(await maskFor(t, signal), t), t),
    depthTile: (tile, signal, includeInland) => renderTile(tile, signal, true, includeInland),
    sources: {
      [id]: {
        type: "raster",
        tiles: [`${schema}://{z}/{x}/{y}`],
        tileSize: 512,
        minzoom: 0,
        maxzoom: maxZoom - 1,
        attribution: CREDIT,
      },
    },
    layers: [
      {
        id,
        type: "raster",
        source: id,
        maxzoom: maxZoom - 0.5,
        paint: { "raster-resampling": "nearest", "raster-fade-duration": 0 },
      },
    ],
    async sample({ lng, lat }, zoom, { ocean, signal, memoryOnly = false, includeLand = false } = {}) {
      if (ocean === false) return { state: "not-ocean" };
      if (
        destroyed ||
        !Number.isFinite(lng) ||
        !Number.isFinite(lat) ||
        Math.abs(lat) > MAX_LAT ||
        !Number.isFinite(zoom)
      )
        return { state: "unavailable" };
      const z = Math.max(0, Math.min(maxZoom - 1, Math.round(zoom))),
        t = tileAt(lng, lat, z);
      const lon = ((((lng + 180) % 360) + 360) % 360) - 180,
        point = [lon, lat, lon, lat];
      try {
        const mask = await maskFor(t, signal, memoryOnly),
          m = parentTile(t, MASK_MAX_Z),
          u = (m.dx + t.u) / m.scale, v = (m.dy + t.v) / m.scale;
        const [lake, polygon] = [...knownLakes(mask,m)].find(([, p]) => isOcean(p,u,v)) ?? [];
        const atSea = !lake && isOcean(marineMask(mask,t), u, v);
        if (!lake && !atSea && !includeLand) return { state: "not-ocean" };
        if (!lake && (isOcean(otherWaters(mask), u, v) || (!atSea && isOcean(mask,u,v))))
          return { state: "inland-water" };
        const grids = lake ? [bathymetryGrids[0]] : bathymetryGrids
          .filter((g) => z >= g.minZoom && overlaps(point, g.bounds))
          .reverse();
        for (const g of grids) {
          const { data, sub } = await dataFor(g, t, signal, undefined, memoryOnly);
          const col = Math.min(
            SIZE - 1,
            Math.floor(((sub.dx + t.u) * SIZE) / sub.scale),
          );
          const row = Math.min(
            SIZE - 1,
            Math.floor(((sub.dy + t.v) * SIZE) / sub.scale),
          );
          const h = elevation(data, row * SIZE + col);
          if (!Number.isFinite(h)) continue;
          if (lake && !isOcean(polygon,
            (m.dx + (col+.5)*sub.scale/SIZE - sub.dx) / m.scale,
            (m.dy + (row+.5)*sub.scale/SIZE - sub.dy) / m.scale)) break;
          // A valid cell on the wrong side of the shoreline is not a hole.
          // Do not substitute a coarser grid or the renderer's coastal tint.
          if (lake ? h >= lake.surface : (h < 0) !== atSea) break;
          const spacing = g.arcsec === 1 / 3 ? "⅓" : String(g.arcsec);
          return {
            ...(lake ? { state: "depth", depth: lake.surface - h, bedElevation: h } :
              atSea ? { state: "depth", depth: -h } : { state: "elevation", elevation: h }),
            source: g.source,
            datum: lake ? `${lake.name} reference surface (${lake.surface} m EGM2008)` : g.datum,
            resolution: `${spacing}″ grid`,
            nativeSpacingM: g.arcsec * (1852 / 60), // One minute of latitude is approximately one nautical mile.
            nativeZoom: g.nativeZoom,
            beyondDisplay: Math.round(zoom) >= g.endZoom,
            sampleSpacingM:
              (2 * EDGE * Math.cos((lat * Math.PI) / 180)) /
              (SIZE * 2 ** sub.z),
          };
        }
        return { state: "no-data" };
      } catch (error) {
        return { state: error === cold ? "pending" : "unavailable" };
      }
    },
    destroy() {
      destroyed = true;
      cache.clear();
      vectors.clear();
      registry.clear();
      liveRegistry.clear();
      maplibregl.removeProtocol(schema);
    },
  };
}
