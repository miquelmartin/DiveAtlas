const CACHE_NAME = "diveatlas-shell-v98";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./field-atlas.css",
  "./vendor/field-vector.js",
  "./vendor/maplibre-gl.mjs",
  "./vendor/maplibre-gl-worker.mjs?v=6.20.0",
  "./vendor/maplibre-gl.css",
  "./src/field-bathymetry.js",
  "./src/field-wreck-dives.js",
  "./src/field-wreck-groups.js",
  "./src/field-chart-tiles.js",
  "./src/field-regional.js",
  "./src/field-geology.js",
  "./src/field-earthquakes.js",
  "./src/field-depth-layer.js",
  "./src/field-imagery.js",
  "./src/field-extrema.js",
  "./src/field-depth-band.js",
  "./src/field-contours.js",
  "./src/field-hillshade.js",
  "./src/field-contour-worker.js",
  "./src/public-chart-cache.js",
  "./src/field-atlas.js",
  "./src/field-flags.js",
  "./src/field-cartography.js",
  "./src/field-profile.js",
  "./manifest.webmanifest",
  "./manifest.webmanifest?v=e23",
  "./samples/bajon-del-rio.uddf",
  "./samples/ss-thistlegorm.uddf",
  "./samples/locations.csv",
  "./icons/logo-192.png?v=e23",
  "./icons/logo.png?v=e23",
  "./icons/logo-maskable.png",
  "./icons/favicon-16.png",
  "./icons/favicon-32.png",
  "./images/welcome-dashboard.jpg",
  "./vendor/leaflet.css",
  "./vendor/leaflet.js",
  "./vendor/leaflet.markercluster.js",
  "./vendor/MarkerCluster.css",
  "./vendor/MarkerCluster.Default.css",
  "./vendor/country-coder.js",
  "./vendor/images/layers.png",
  "./vendor/images/layers-2x.png",
  "./vendor/images/marker-icon.png",
  "./vendor/images/marker-icon-2x.png",
  "./vendor/images/marker-shadow.png",
  "./src/app.js",
  "./src/backup.js",
  "./src/cloud-cache.js",
  "./src/cloud-library.js",
  "./src/config.js",
  "./src/country.js",
  "./src/db.js",
  "./src/importer.js",
  "./src/import-worker.js",
  "./src/map.js",
  "./src/parser.js",
  "./src/profile-chart.js",
  "./src/statistics-chart.js",
  "./src/theme.js",
  "./src/utils.js",
  "./src/view-model.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) =>
    cache.addAll(APP_SHELL.map((asset) => new Request(new URL(asset, self.location.href), { cache: "reload" }))),
  ));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key.startsWith("diveatlas-shell-") && key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Never cache auth, API responses, or arbitrary protected routes.
  const shellUrls = APP_SHELL.map((asset) => new URL(asset, self.location.href).href);
  if (!shellUrls.includes(url.href)) return;
  event.respondWith(
    caches.match(event.request, { cacheName: CACHE_NAME }).then(
      (cached) =>
        cached ??
        fetch(event.request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        }),
    ),
  );
});
