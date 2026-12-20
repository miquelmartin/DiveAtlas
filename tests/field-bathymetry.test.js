import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { numeric, oceanTile, vectorLayer } from "./fixtures/ocean-grid.js";
import { IDBFactory } from "fake-indexeddb";
import { PublicChartCache } from "../src/public-chart-cache.js";
import {
  createBathymetryProvider as createProvider,
  bathymetryGrids,
  decodeBip,
  elevation,
  isOcean,
  numericTileURL,
  tileAt,
} from "../src/field-bathymetry.js";

const api = () => ({ addProtocol: vi.fn(), removeProtocol: vi.fn() });
const createBathymetryProvider = (lib) => createProvider(lib, new PublicChartCache({ indexedDB: new IDBFactory() }));
const n = 256 * 256;
const worldName = "ETOPO_2022_v1_15s_surface_elev";
function mockServer({
  data = () => numeric(-32.125),
  vector = () => oceanTile(),
  gridArcsec = 15,
} = {}) {
  const fetcher = vi.fn(async (url) => {
    if (url.includes("versatiles.org")) return new Response(vector());
    if (url.includes("/query?"))
      return Response.json({
        features: [
          {
            attributes: {
              Name: worldName,
              OBJECTID: 8,
              LowPS: gridArcsec / 3600,
            },
          },
          {
            attributes: { Name: "crm_vol9_2023", OBJECTID: 9, LowPS: 1 / 3600 },
          },
        ],
      });
    return new Response(
      data(
        JSON.parse(new URL(url).searchParams.get("mosaicRule"))
          .lockRasterIds[0],
      ),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
afterEach(() => vi.unstubAllGlobals());

it("reopens visited depth, catalog and mask without HTTP; rechecks the live name/ID binding for an unvisited export", async () => {
  const factory = new IDBFactory(), disk = () => new PublicChartCache({ indexedDB: factory });
  let id = 100, p = createProvider(api(), disk());
  const exports = [];
  const fetcher = vi.fn(async url => {
    if (url.includes("versatiles.org")) return new Response(oceanTile());
    if (url.includes("/query?")) return Response.json({ features: bathymetryGrids.map((g, i) => ({
      attributes: { Name: g.name, LowPS: g.arcsec / 3600, OBJECTID: id + i },
    })) });
    const oid = JSON.parse(new URL(url).searchParams.get("mosaicRule")).lockRasterIds[0];
    exports.push(oid);
    return new Response(numeric(-oid));
  });
  vi.stubGlobal("fetch", fetcher);
  const point = { lng: -35, lat: -2 };
  const original = await p.sample(point, 8);
  expect(original).toMatchObject({ state: "depth", depth: 100, datum: "EGM2008" });
  p.destroy();
  p = createProvider(api(), disk());
  id = 200;
  fetcher.mockClear();
  expect(await p.sample(point, 8)).toEqual(original);
  expect(fetcher).not.toHaveBeenCalled();
  expect(await p.sample({ lng: -40, lat: -2 }, 8)).toMatchObject({ depth: 200 });
  expect(await p.sample(point, 8)).toMatchObject({ depth: 200 });
  expect(exports).toEqual([100, 200, 200]);
  expect(fetcher.mock.calls.filter(([url]) => url.includes("/query?"))).toHaveLength(1);
  p.destroy();
});

it("reads F32 little-endian and MSB-first validity (neither zero nor a sentinel grants validity)", () => {
  const bytes = numeric(-53.25, 0b01010000),
    tile = decodeBip(bytes);
  expect(elevation(tile, 0)).toBeNaN();
  expect(elevation(tile, 1)).toBe(-53.25);
  expect(elevation(tile, 2)).toBeNaN();
  new DataView(bytes).setFloat32(12, -3.4e38, true);
  expect(elevation(tile, 3)).toBeNaN();
  expect(() => decodeBip(bytes.slice(0, -1))).toThrow();
});

it("uses the identified lake and ETOPO reference, not the bed sign, nearby water or duplicate ocean layer", async () => {
  const ring = [[-16,-16],[4112,-16],[4112,4112],[-16,4112]];
  for (const [id,lng,lat,bed,valid,expected] of [
    [12051513,-82.4,44.8,77,255,{state:"depth",depth:98,bedElevation:77,datum:"Lake Huron reference surface (175 m EGM2008)"}],
    [39877433,50.6,41.9,-653,255,{state:"depth",depth:625,bedElevation:-653}],
    [39877433,50.6,41.9,-27,255,{state:"no-data"}],
    [39877433,50.6,41.9,-653,0,{state:"no-data"}],
    [12345,50.6,41.9,-653,255,{state:"inland-water"}],
    [12345,-82.4,44.8,77,255,{state:"inland-water"}],
  ]) {
    const vector = vectorLayer("water_polygons", [{id, kind:"water", rings:[ring]}]);
    const fetcher = mockServer({data:()=>numeric(bed,valid),vector:()=>lng>0
      ? new Uint8Array([...oceanTile(),...vector]) : vector});
    const p = createBathymetryProvider(api());
    expect(await p.sample({lng,lat},9,{includeLand:true})).toMatchObject(expected);
    if (expected.state === "inland-water") expect(fetcher.mock.calls.some(([u])=>u.includes("/exportImage?"))).toBe(false);
    p.destroy();
  }
});

it("does not turn a native land cell into depth when a finer lake outline covers only its edge", async () => {
  const {x,y,z} = tileAt(-78,43.6,11), n = 2**z;
  const pos = {lng:(x + .5/256)*360/n-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*(y+.5)/n)))*180/Math.PI};
  // The target lies 0.5 pixels inside the tile; the native sample is at 2.
  for (const [edge,state] of [[16,"no-data"],[48,"depth"]]) {
    mockServer({vector:()=>vectorLayer("water_polygons",[
      {id:12063103,kind:"water",rings:[[[-16,-16],[edge,-16],[edge,4112],[-16,4112]]]},
    ]),data:()=>numeric(64)});
    const p = createBathymetryProvider(api());
    expect(await p.sample(pos,z)).toMatchObject({state});
    p.destroy();
  }
});

it("pan probes use validated memory only and never fetch for a missing mask, grid or overzoom cell", async () => {
  const fetcher = mockServer(), disk = new PublicChartCache({ indexedDB: new IDBFactory() });
  const reads = vi.spyOn(disk, "read"), provider = createProvider(api(), disk);
  const p = { lng: 70, lat: -12 }, probe = (point, z) => provider.sample(point, z, { memoryOnly: true });
  try {
    expect(await probe(p, 8)).toEqual({ state: "pending" });
    expect(reads).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    const warm = await provider.sample(p, 8);
    reads.mockClear(); fetcher.mockClear();
    expect(await probe(p, 8)).toEqual(warm);
    expect(await probe(p, 17)).toEqual({ state: "pending" });
    expect(await probe({ lng: 88, lat: -8 }, 8)).toEqual({ state: "pending" });
    expect(reads).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  } finally { provider.destroy(); }
});

it("does not persist HTTP errors, malformed payloads, private or no-store public-source responses", async () => {
  const disk = new PublicChartCache({ indexedDB: new IDBFactory() }), key = "8/100/125";
  const responses = [
    new Response(null, { status: 403 }),
    new Response("<html>upstream unavailable</html>", { headers: { "content-type": "text/html" } }),
    new Response(new Uint8Array([0xfe])),
    ...["private", "no-store", "public"].map(policy => new Response(oceanTile(), {
      headers: { "cache-control": policy },
    })),
  ];
  const fetcher = vi.fn(async () => responses.shift());
  vi.stubGlobal("fetch", fetcher);
  for (let i = 0; i < 7; i++) {
    const p = createProvider(api(), disk);
    if (i < 3) await expect(p.vectorTile(key)).rejects.toThrow();
    else expect(new Uint8Array(await p.vectorTile(key))).toEqual(oceanTile());
    p.destroy();
  }
  expect(fetcher).toHaveBeenCalledTimes(6);
});

describe("public chart retries", () => {
  let provider, random;
  const point = { lng: 8.9, lat: 44.1 }, z = 7;
  const catalog = () => Response.json({ features: [
    { attributes: { Name: worldName, OBJECTID: 8, LowPS: 15 / 3600 } },
  ] });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    random = vi.spyOn(Math, "random").mockReturnValue(.5);
    provider = createProvider(api(), { read: async () => ({ epoch: 0 }), write: async () => {} });
  });
  afterEach(() => { provider.destroy(); random.mockRestore(); vi.useRealTimers(); });

  it("recovers a timed-out shared NOAA registration once for both waiting samples", async () => {
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, { signal }) => {
      if (url.includes("versatiles.org")) return new Response(oceanTile());
      calls.push([url.includes("/query?") ? "catalog" : "export", Date.now()]);
      if (calls.length === 1) return new Promise((_, no) =>
        signal.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError")), { once: true }));
      return url.includes("/query?") ? catalog() : new Response(numeric(-317));
    }));
    const both = Promise.all([provider.sample(point,z), provider.sample(point,z)]);
    await vi.advanceTimersByTimeAsync(20999);
    expect(calls).toEqual([["catalog",0]]);
    await vi.advanceTimersByTimeAsync(1);
    for (const sample of await both) expect(sample).toMatchObject({ state: "depth", depth: 317 });
    expect(calls).toEqual([["catalog",0],["catalog",21000],["export",21000]]);
  });

  it("uses a single 1/2/4-second budget for a shared network failure, 408 and 5xx", async () => {
    const times = [];
    vi.stubGlobal("fetch", vi.fn(async () => {
      times.push(Date.now());
      if (times.length === 1) throw new TypeError("Failed to fetch");
      return new Response(null, { status: [408,502,504][times.length-2] });
    }));
    const results = Promise.allSettled([provider.vectorTile("7/67/46"),provider.vectorTile("7/67/46")]);
    await vi.advanceTimersByTimeAsync(60000);
    expect(times).toEqual([0,1000,3000,7000]);
    for (const result of await results) expect(result.reason.message).toMatch(/504/);
  });

  it.each([
    [429, "30", 30000], [503, new Date(30000).toUTCString(), 30000], [429, null, 60000],
  ])("honours %i Retry-After %s for the whole origin without occupying six slots", async (status, header, cooldown) => {
    const mask = tileAt(point.lng,point.lat,z), times = [];
    let throttle = false;
    vi.stubGlobal("fetch", vi.fn(async url => {
      if (url.includes("/query?")) return catalog();
      if (url.includes("/exportImage?")) return new Response(numeric(-94));
      if (throttle) {
        times.push(Date.now());
        if (times.length === 1) return new Response(null, { status, headers: header ? { "Retry-After": header } : {} });
      }
      return new Response(oceanTile());
    }));
    await provider.vectorTile(`${z}/${mask.x}/${mask.y}`);
    throttle = true;
    const first = provider.vectorTile("7/50/46");
    await vi.advanceTimersByTimeAsync(0);
    const others = Array.from({length:6}, (_, i) => provider.vectorTile(`7/${51+i}/46`));
    await vi.advanceTimersByTimeAsync(cooldown-1);
    expect(times).toEqual([0]);
    // The independently hosted catalogue/export can use a slot right now.
    expect(await provider.sample(point,z)).toMatchObject({ depth: 94 });
    await vi.advanceTimersByTimeAsync(1001);
    await Promise.all([first,...others]);
    expect(times).toHaveLength(8);
    expect(times.slice(1).every(time => time >= cooldown)).toBe(true);
  });

  it("cancels sleeping jobs on last departure or provider destruction, not on the first shared departure", async () => {
    const fetcher = vi.fn(() => Promise.resolve(new Response(null,{status:503})));
    vi.stubGlobal("fetch",fetcher);
    const a = new AbortController(), b = new AbortController();
    const one = provider.vectorTile("7/67/46",a.signal).catch(e => e.name);
    const two = provider.vectorTile("7/67/46",b.signal).catch(e => e.name);
    await vi.advanceTimersByTimeAsync(0);
    a.abort();
    expect(await one).toBe("AbortError");
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    b.abort();
    expect(await two).toBe("AbortError");
    const three = provider.vectorTile("7/68/46").catch(e => e.name);
    await vi.advanceTimersByTimeAsync(0);
    provider.destroy();
    expect(await three).toBe("AbortError");
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

it("distinguishes ocean, island holes and detached water polygons", () => {
  const box = (a, b) =>
    [
      [a, a],
      [b, a],
      [b, b],
      [a, b],
    ].map(([x, y]) => ({ x, y }));
  const mask = {
    extent: 100,
    features: [[box(0, 80), box(20, 40)], [box(90, 100)]],
  };
  expect(isOcean(mask, 0.1, 0.4)).toBe(true);
  expect(isOcean(mask, 0.3, 0.3)).toBe(false);
  expect(isOcean(mask, 0.95, 0.95)).toBe(true);
  expect(isOcean(mask, 0.85, 0.85)).toBe(false);
});

it("shares reads across nearby points and overzoom, sending only a capped tile footprint, not coordinates", async () => {
  const fetcher = mockServer(),
    lib = api(),
    p = createBathymetryProvider(lib);
  const pos = { lng: 70.01234, lat: -11.54321 };
  const [a, b] = await Promise.all([
    p.sample(pos, 18),
    p.sample({ ...pos, lng: pos.lng + 360 }, 18),
  ]);
  expect(a).toEqual(b);
  expect(a).toMatchObject({
    state: "depth",
    depth: 32.125,
    datum: "EGM2008",
    nativeZoom: 9,
    beyondDisplay: true,
  });
  const urls = fetcher.mock.calls.map(([url]) => url);
  expect(urls.filter((u) => u.includes("/exportImage?"))).toEqual([
    numericTileURL(8, tileAt(pos.lng, pos.lat, 9)),
  ]);
  expect(urls.filter((u) => u.includes("versatiles.org"))).toHaveLength(1);
  expect(urls.join(" ")).not.toContain(String(pos.lat));
  for (const [, init] of fetcher.mock.calls)
    expect(init).toMatchObject({
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  p.destroy();
  expect(lib.removeProtocol.mock.calls[0][0]).toBe(
    lib.addProtocol.mock.calls[0][0],
  );
});

it("uses the finer registered grid, only falling back on missing cells, never on a valid non-negative cell", async () => {
  const pos = { lng: -66, lat: 18.48 };
  for (const [fine, expected] of [
    [
      numeric(-17.125),
      { state: "depth", depth: 17.125, resolution: "1″ grid", datum: "MSL" },
    ],
    [
      numeric(-200, 0),
      { state: "depth", depth: 70, resolution: "15″ grid", datum: "EGM2008" },
    ],
    [numeric(12), { state: "no-data" }],
    [numeric(0), { state: "no-data" }],
  ]) {
    mockServer({ data: (id) => (id === 9 ? fine : numeric(-70)) });
    const p = createBathymetryProvider(api());
    expect(await p.sample(pos, 11)).toMatchObject(expected);
    p.destroy();
  }
});

function renderAt(lib, t) {
  const [scheme, handler] = lib.addProtocol.mock.calls[0];
  return handler({ url: `${scheme}://${t.z}/${t.x}/${t.y}` }, new AbortController());
}

it("shares the basemap response with the mask, overlapping registration without exporting land or waiting on NOAA for dry tiles", async () => {
  const osm = Promise.withResolvers(),
    catalog = Promise.withResolvers();
  let catalogSignal;
  const fetcher = vi.fn((url, { signal }) => {
    if (url.includes("versatiles.org")) return osm.promise;
    if (url.includes("/query?")) {
      catalogSignal = signal;
      return catalog.promise;
    }
    throw Error("Unexpected numeric export");
  });
  vi.stubGlobal("fetch", fetcher);
  const lib = api(),
    p = createBathymetryProvider(lib);
  const t = tileAt(-35, -2, 8);
  const image = renderAt(lib, t);
  const base = p.vectorTile(`${t.z}/${t.x}/${t.y}`);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  osm.resolve(new Response(new Uint8Array()));
  expect((await base).byteLength).toBe(0);
  expect(await image).toEqual({ data: null });
  await vi.waitFor(() => expect(catalogSignal.aborted).toBe(true));
  catalog.resolve(Response.json({ features: [] }));
  expect(fetcher).toHaveBeenCalledTimes(2);
  p.destroy();
});

it("renders only the finest export needed; coarse pixels fill holes, not valid wet or dry cells", async () => {
  vi.stubGlobal("Path2D", class { moveTo() {} lineTo() {} });
  const ctx = {
    createImageData: () => ({ data: new Uint8ClampedArray(n * 4) }),
    putImageData: vi.fn(),
    beginPath() {},
    moveTo() {},
    lineTo() {},
    fill() {},
  };
  vi.stubGlobal("OffscreenCanvas", class {
    getContext() { return ctx; }
  });
  vi.stubGlobal("createImageBitmap", async () => ({}));
  const t = tileAt(-66, 18.48, 8);
  for (const hole of [false, true]) {
    const fine = numeric(-50);
    new Float32Array(fine)[1] = 0;
    if (hole) new Uint8Array(fine, n * 4)[0] &= ~32; // pixel 2
    const fetcher = mockServer({
      data: (id) => (id === 9 ? fine : numeric(-800)),
    });
    const lib = api(),
      p = createBathymetryProvider(lib);
    await renderAt(lib, t);
    const ids = fetcher.mock.calls
      .filter(([url]) => url.includes("/exportImage?"))
      .map(([url]) =>
        JSON.parse(new URL(url).searchParams.get("mosaicRule")).lockRasterIds[0],
      );
    expect(ids).toEqual(hole ? [9, 8] : [9]);
    const pixels = ctx.putImageData.mock.lastCall[0].data;
    expect([...pixels.slice(0, 12)]).toEqual([
      146, 196, 184, 255, 0, 0, 0, 0,
      ...(hole ? [78, 143, 153, 255] : [146, 196, 184, 255]),
    ]);
    p.destroy();
  }
});

it("fails closed on missing ocean, rejected mask service, changed registration and corrupt numeric data", async () => {
  const point = { lng: 70, lat: -11 };
  for (const [options, state] of [
    [{ vector: () => new Uint8Array() }, "not-ocean"],
    [
      {
        vector: () => {
          throw Error("offline");
        },
      },
      "unavailable",
    ],
    [{ gridArcsec: 60 }, "unavailable"],
    [{ data: () => new Uint8Array(20) }, "unavailable"],
  ]) {
    const fetcher = mockServer(options),
      p = createBathymetryProvider(api());
    expect(await p.sample(point, 9, { ocean: false })).toEqual({
      state: "not-ocean",
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await p.sample(point, 9)).toEqual({ state });
    if (options.vector) expect(fetcher).toHaveBeenCalledTimes(1);
    p.destroy();
  }
});

it("cancels obsolete queued tiles and releases slots without cancelling another caller for a retained tile", async () => {
  let inFlight = 0,
    peak = 0;
  const pending = new Map();
  vi.stubGlobal(
    "fetch",
    (url, { signal }) =>
      new Promise((resolve, reject) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        pending.set(url, () => {
          inFlight--;
          pending.delete(url);
          resolve(new Response(new Uint8Array()));
        });
        signal.addEventListener(
          "abort",
          () => {
            inFlight--;
            pending.delete(url);
            reject(Error("cancelled"));
          },
          { once: true },
        );
      }),
  );
  const p = createBathymetryProvider(api());
  const points = Array.from({ length: 8 }, (_, i) => ({
    lng: 20 + i * 3,
    lat: -20,
  }));
  const aborters = points.map(() => new AbortController());
  const reads = points.map((pos, i) =>
    p.sample(pos, 9, { signal: aborters[i].signal }),
  );
  const retained = p.sample(points[0], 9);
  await vi.waitFor(() => expect(pending.size).toBe(6));
  aborters[0].abort();
  aborters[1].abort();
  aborters[6].abort();
  await vi.waitFor(() => expect(pending.size).toBe(6));
  const tile = tileAt(points[0].lng, points[0].lat, 9);
  expect(
    [...pending.keys()].some((url) =>
      url.endsWith(`/${tile.z}/${tile.x}/${tile.y}`),
    ),
  ).toBe(true);
  // Allow asynchronous abort propagation and the queued final tile to start.
  await Promise.all([reads[0], reads[1], reads[6]]);
  await vi.waitFor(() => {
    const last = tileAt(points[7].lng, points[7].lat, 9);
    expect(
      [...pending.keys()].some((url) =>
        url.endsWith(`/${last.z}/${last.x}/${last.y}`),
      ),
    ).toBe(true);
  });
  for (const complete of [...pending.values()]) complete();
  expect((await retained).state).toBe("not-ocean");
  expect((await Promise.all(reads)).map((x) => x.state)).toEqual([
    "unavailable",
    "unavailable",
    "not-ocean",
    "not-ocean",
    "not-ocean",
    "not-ocean",
    "unavailable",
    "not-ocean",
  ]);
  expect(peak).toBe(6);
  p.destroy();
});
