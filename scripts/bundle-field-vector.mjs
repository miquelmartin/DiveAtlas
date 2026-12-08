import { build } from "esbuild";

await build({
  stdin: {
    contents:
      "export { VectorTile } from '@mapbox/vector-tile'; export { default as Pbf } from 'pbf';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  minify: true,
  outfile: "vendor/field-vector.js",
});
