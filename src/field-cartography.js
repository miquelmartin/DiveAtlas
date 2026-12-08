import { VectorTile, Pbf } from "../vendor/field-vector.js";

const sea = "#b0d1c9",
  land = "#eee6cd";
const region = [
  [28.5225682513, -14.135],
  [28.88, -13.6725],
];
const grid = {
  west: -14.137500000016706,
  south: 28.514583333322747,
  step: 1 / 960,
  cols: 449,
  rows: 353,
};
const stops = [
  [0, 225, 239, 218],
  [10, 182, 220, 203],
  [25, 120, 188, 172],
  [50, 64, 142, 144],
  [100, 36, 93, 114],
  [200, 24, 63, 88],
];
const places = [
  ["Corralejo", 28.727, -13.872],
  ["El Cotillo", 28.678, -14.004],
  ["Majanicho", 28.739, -13.943],
  ["Lajares", 28.678, -13.938],
  ["La Oliva", 28.611, -13.929],
  ["Villaverde", 28.641, -13.902],
  ["ISLA DE LOBOS", 28.751, -13.824],
  ["FUERTEVENTURA", 28.652, -13.959],
  ["OCÉANO ATLÁNTICO", 28.785, -13.946],
  ["ESTRECHO DE LA BOCAINA", 28.805, -13.796],
  ["PARQUE NATURAL DE CORRALEJO", 28.665, -13.847],
];

export function elevationAt(view, lat, lng) {
  const x = Math.floor((lng - grid.west) / grid.step),
    y = Math.floor((lat - grid.south) / grid.step);
  return x < 0 || y < 0 || x >= grid.cols || y >= grid.rows || !view
    ? NaN
    : view.getFloat32((y * grid.cols + x) * 4, true);
}

function color(z) {
  const depth = Math.max(0, Math.min(200, -z));
  const hi = Math.max(
    1,
    stops.findIndex(([limit]) => depth <= limit),
  );
  const a = stops[hi - 1],
    b = stops[hi],
    f = (depth - a[0]) / (b[0] - a[0]);
  return a.slice(1).map((v, i) => Math.round(v + (b[i + 1] - v) * f));
}

async function localData(name, binary = false) {
  const response = await fetch(new URL(`../chart/${name}`, import.meta.url));
  if (!response.ok) throw new Error(`Chart unavailable: ${name}`);
  return binary ? response.arrayBuffer() : response.json();
}

function vectorPaint(canvas, bytes, zoom) {
  const context = canvas.getContext("2d");
  const layers = new VectorTile(new Pbf(new Uint8Array(bytes))).layers;
  context.fillStyle = land;
  context.fillRect(0, 0, 256, 256);
  for (const layerName of [
    "land",
    "ocean",
    "water_polygons",
    "water_lines",
    "streets",
    "buildings",
    "place_labels",
  ]) {
    const layer = layers[layerName];
    if (!layer) continue;
    const scale = 256 / layer.extent;
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i),
        kind = feature.properties.kind;
      const geometry = feature.loadGeometry();
      if (layerName === "place_labels") {
        const label = feature.properties.name,
          pt = geometry[0]?.[0];
        if (
          pt &&
          label &&
          (zoom >= 11 || ["city", "town", "country", "capital"].includes(kind))
        ) {
          context.font = "600 11px Segoe UI, sans-serif";
          context.textAlign = "center";
          context.lineWidth = 2;
          context.strokeStyle = land;
          context.fillStyle = "#314f48";
          context.strokeText(label, pt.x * scale, pt.y * scale);
          context.fillText(label, pt.x * scale, pt.y * scale);
        }
        continue;
      }
      const line = feature.type === 2;
      context.beginPath();
      for (const ring of geometry) {
        ring.forEach((point, j) =>
          context[j ? "lineTo" : "moveTo"](point.x * scale, point.y * scale),
        );
        if (!line) context.closePath();
      }
      if (line) {
        const major = ["motorway", "trunk", "primary", "secondary"].includes(
          kind,
        );
        context.strokeStyle =
          layerName === "water_lines"
            ? "#8ab8b2"
            : major
              ? "#bead8a"
              : "#d6c6a9";
        context.lineWidth = major ? 1.7 : 0.7;
        context.stroke();
      } else {
        context.fillStyle = ["ocean", "water_polygons"].includes(layerName)
          ? sea
          : layerName === "buildings" ||
              ["residential", "industrial", "commercial"].includes(kind)
            ? "#d6cdb7"
            : ["sand", "beach"].includes(kind)
              ? "#f5eace"
              : ["wood", "forest", "park", "scrub", "grass", "meadow"].includes(
                    kind,
                  )
                ? "#d5ddbc"
                : land;
        context.fill("evenodd");
      }
    }
  }
}

const svgNS = "http://www.w3.org/2000/svg";
function svgNode(tag, attrs, parent) {
  const node = document.createElementNS(svgNS, tag);
  Object.entries(attrs).forEach(([key, value]) =>
    node.setAttribute(key, value),
  );
  parent?.append(node);
  return node;
}

function regionalArt(geo) {
  const svg = svgNode("svg", {
    viewBox: "0 0 1850 1630",
    preserveAspectRatio: "none",
    "aria-hidden": "true",
  });
  const overview = svgNode("g", {}, svg);
  svgNode("rect", { width: 1850, height: 1630, fill: sea }, overview);
  for (const depth of [50, 100, 200, 500, 1000, 2000]) {
    svgNode(
      "path",
      { d: geo[depth], fill: "none", stroke: "#7daea6", "stroke-width": 1.2 },
      overview,
    );
  }
  for (const [key, fill, stroke, width] of [
    ["land", land, "#739788", 1.3],
    ["green", "#d5ddbc"],
    ["sand", "#f5eace"],
    ["town", "#d6cdb7"],
    ["smallroad", "none", "#d6c6a9", 0.65],
    ["road", "none", "#bead8a", 1.65],
  ])
    svgNode(
      "path",
      {
        d: geo[key],
        fill,
        stroke: stroke || "none",
        "stroke-width": width || 0,
      },
      svg,
    );
  const defs = svgNode("defs", {}, svg);
  const pattern = svgNode(
    "pattern",
    {
      id: "atlas-grid",
      width: 106,
      height: 106,
      patternUnits: "userSpaceOnUse",
    },
    defs,
  );
  svgNode(
    "path",
    {
      d: "M106 0H0V106 M50 53h6m-3-3v6",
      fill: "none",
      stroke: "#6e9388",
      "stroke-width": 0.65,
      opacity: 0.38,
    },
    pattern,
  );
  const lattice = svgNode(
    "rect",
    { width: 1850, height: 1630, fill: "url(#atlas-grid)" },
    svg,
  );
  return { svg, overview, lattice };
}

function nativeLayer(view, bounds) {
  const palette = new Uint8ClampedArray(grid.rows * grid.cols * 4);
  for (let i = 0; i < grid.rows * grid.cols; i++) {
    const z = view.getFloat32(i * 4, true);
    if (Number.isFinite(z)) palette.set([...color(z), 255], i * 4);
  }
  // Sample geographic cell indices at projected pixel centres. Leave the exterior transparent.
  return new (L.GridLayer.extend({
    createTile({ x, y, z }) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const ctx = canvas.getContext("2d"),
        image = ctx.createImageData(256, 256),
        world = 256 * 2 ** z;
      const cols = Array.from({ length: 256 }, (_, c) =>
        Math.floor(
          (((x * 256 + c + 0.5) / world) * 360 - 180 - grid.west) / grid.step,
        ),
      );
      for (let r = 0; r < 256; r++) {
        const lat =
          (Math.atan(
            Math.sinh(Math.PI * (1 - (2 * (y * 256 + r + 0.5)) / world)),
          ) *
            180) /
          Math.PI;
        const row = Math.floor((lat - grid.south) / grid.step);
        if (row < 0 || row >= grid.rows) continue;
        for (let c = 0; c < 256; c++) {
          const col = cols[c];
          if (col < 0 || col >= grid.cols) continue;
          const source = (row * grid.cols + col) * 4,
            pos = (r * 256 + c) * 4;
          if (palette[source + 3])
            image.data.set(palette.subarray(source, source + 4), pos);
          else
            image.data.set(
              (r + c) % 8 < 2 ? [191, 207, 200, 255] : [225, 233, 225, 255],
              pos,
            );
        }
      }
      ctx.putImageData(image, 0, 0);
      return canvas;
    },
  }))({
    bounds,
    pane: "nativeGrid",
    className: "field-native",
    noWrap: true,
    maxZoom: 18,
  });
}

export function attachChart(map, status) {
  const bounds = L.latLngBounds(region);
  let art,
    view,
    raster,
    failedRegional = false,
    failedWorld = false;
  const labels = L.layerGroup(),
    soundings = L.layerGroup();
  let contours = [];
  const failures = new Set();
  const nativeBounds = L.latLngBounds(
    [grid.south, grid.west],
    [grid.south + grid.rows * grid.step, grid.west + grid.cols * grid.step],
  );
  const role = (name, z) => {
    const pane = map.createPane(name);
    pane.style.zIndex = z;
    pane.style.pointerEvents = "none";
  };
  role("worldChart", 220);
  role("nativeGrid", 260);
  role("localChart", 270);
  role("chartLabels", 280);
  const world = L.geoJSON(null, {
    pane: "worldChart",
    interactive: false,
    style: { color: "#739788", weight: 0.7, fillColor: land, fillOpacity: 1 },
  });
  localData("world-land.json")
    .then((data) => {
      world.addData(data);
      update();
    })
    .catch(() => {
      failedWorld = true;
      update();
    });
  const detailed = L.GridLayer.extend({
    createTile(coords, done) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const ctl = new AbortController();
      canvas.abort = () => ctl.abort();
      const tileBounds = this._tileCoordsToBounds(coords);
      // The bundled regional chart contains full geometry and requires no third-party tile requests.
      if (coords.z >= 10 && bounds.contains(tileBounds)) {
        queueMicrotask(() => done(null, canvas));
        return canvas;
      }
      const key = `${coords.z}/${coords.x}/${coords.y}`;
      fetch(`https://tiles.versatiles.org/tiles/osm/${key}`, {
        signal: ctl.signal,
        credentials: "omit",
        referrerPolicy: "no-referrer",
      })
        .then(async (r) => {
          if (!r.ok) throw Error(`Tile ${r.status}`);
          vectorPaint(canvas, await r.arrayBuffer(), coords.z);
        })
        .then(() => done(null, canvas))
        .catch((e) => {
          if (!ctl.signal.aborted) {
            failures.add(canvas);
            done(e, canvas);
            updateStatus();
          }
        });
      return canvas;
    },
  });
  const tiles = new detailed({
    pane: "tilePane",
    minZoom: 5,
    maxNativeZoom: 14,
    maxZoom: 18,
    keepBuffer: 1,
  });
  tiles.on("tileunload", ({ tile }) => {
    tile.abort?.();
    failures.delete(tile);
    updateStatus();
  });
  localData("fuerteventura.json")
    .then((geo) => {
      art = regionalArt(geo);
      art.overlay = L.svgOverlay(art.svg, bounds, {
        pane: "localChart",
        interactive: false,
      });
      for (const [text, lat, lng] of places) {
        const span = document.createElement("span");
        span.textContent = text;
        if (text === text.toUpperCase())
          span.className = "field-geographic-label";
        L.marker([lat, lng], {
          pane: "chartLabels",
          interactive: false,
          keyboard: false,
          icon: L.divIcon({
            className: "field-place",
            html: span,
            iconSize: null,
          }),
        }).addTo(labels);
      }
      contours = [50, 100, 200].map((level) => ({
        level,
        points: [
          ...geo[level].matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g),
        ].map(([, x, y]) =>
          L.latLng(
            (Math.atan(
              Math.sinh(((MERC_NORTH - Number(y) / 4000) * Math.PI) / 180),
            ) *
              180) /
              Math.PI,
            Number(x) / 4000 - 14.135,
          ),
        ),
      }));
      update();
    })
    .catch(() => {
      failedRegional = true;
      updateStatus();
    });
  localData("fuerteventura.f32", true)
    .then((buffer) => {
      if (buffer.byteLength !== 4 * grid.cols * grid.rows)
        throw Error("Invalid grid");
      view = new DataView(buffer);
      raster = nativeLayer(view, nativeBounds);
      update();
    })
    .catch(() => {
      failedRegional = true;
      updateStatus();
    });
  function show(layer, on) {
    if (layer && Boolean(on) !== map.hasLayer(layer))
      on ? layer.addTo(map) : map.removeLayer(layer);
  }
  function isNative() {
    return ((256 * 2 ** map.getZoom()) / 360) * grid.step >= 5.6;
  }
  function updateStatus() {
    const center = map.getCenter(),
      covered = nativeBounds.contains(center),
      native = isNative() && covered && Boolean(view);
    const warnings = [];
    if (failedWorld && map.getZoom() < 5)
      warnings.push("World overview unavailable");
    if (failedRegional && bounds.intersects(map.getBounds()))
      warnings.push("Regional chart data unavailable");
    if (failures.size && !bounds.contains(map.getBounds()))
      warnings.push("Some detailed chart tiles unavailable");
    if (native) {
      const z = elevationAt(view, center.lat, center.lng);
      warnings.push(
        `0–200+ m depth · ${Number.isFinite(z) ? `${z.toFixed(1)} m LAT at centre` : "no value at centre"} · 102 × 116 m cells`,
      );
    } else if (!covered && map.getZoom() >= 8)
      warnings.push("No bundled bathymetry here");
    status.textContent = warnings.join(" · ");
    status.hidden = !warnings.length;
    const key = status.parentElement;
    key.hidden = !warnings.length && !(covered && map.getZoom() >= 9);
    document.getElementById("field-depth-title").textContent = covered
      ? native
        ? "Native bathymetry"
        : "Overview contours"
      : "Chart coverage";
    key.querySelector("small").hidden = !covered;
    document.getElementById("field-inspect").hidden = !covered || !view;
    document.getElementById("field-inspect").textContent = native
      ? "Show contours"
      : "Inspect native grid";
    document.getElementById("field-reticle").hidden = !native;
    key.querySelector(".field-ramp").hidden = !native;
  }
  function update() {
    const zoom = map.getZoom(),
      native = isNative() && Boolean(raster);
    show(world, zoom < 5);
    show(tiles, zoom >= 5);
    show(art?.overlay, zoom >= 9);
    show(labels, zoom >= 11);
    show(raster, native);
    soundings.clearLayers();
    if (zoom >= 10 && !native && bounds.intersects(map.getBounds())) {
      const size = map.getSize();
      const targets = [
        [0.29, 0.24],
        [0.87, 0.47],
        [0.09, 0.68],
      ];
      for (const [i, { level, points }] of contours.entries()) {
        if (i > 1 && size.x <= 760) break;
        const target = L.point(size.x * targets[i][0], size.y * targets[i][1]);
        let best,
          nearest = Infinity;
        for (const p of points) {
          const xy = map.latLngToContainerPoint(p);
          if (
            xy.x < 40 ||
            xy.x > size.x - 40 ||
            xy.y < 120 ||
            xy.y > size.y - 95
          )
            continue;
          const d = xy.distanceTo(target);
          if (d < nearest) {
            nearest = d;
            best = p;
          }
        }
        if (best)
          L.marker(best, {
            pane: "chartLabels",
            interactive: false,
            keyboard: false,
            icon: L.divIcon({
              className: "field-sounding",
              html: `${level} m`,
              iconSize: null,
            }),
          }).addTo(soundings);
      }
    }
    show(soundings, soundings.getLayers().length > 0);
    if (art) {
      art.overview.style.display = native ? "none" : "";
      art.lattice.style.display = native ? "none" : "";
    }
    map.getContainer().classList.toggle("field-detailed", zoom >= 5);
    map
      .getContainer()
      .classList.toggle(
        "field-grid-active",
        native && nativeBounds.contains(map.getCenter()),
      );
    updateStatus();
  }
  map.on("zoomend moveend", update);
  update();
  document.getElementById("field-inspect").onclick = () =>
    map.setZoom(isNative() ? 12 : 14);
}

const MERC_NORTH =
  (Math.asinh(Math.tan((28.88 * Math.PI) / 180)) * 180) / Math.PI;
