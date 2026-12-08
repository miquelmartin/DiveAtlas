// The approved Mercator vector frame and the native, geographic EMODnet grid have different edges.
export const frame = [-14.135, 28.5225682513, -13.6725, 28.88];
const west = -14.137500000016706,
  south = 28.514583333322747,
  step = 1 / 960;
const cols = 449,
  rows = 353;
export const gridBounds = [
  west,
  south,
  west + cols * step,
  south + rows * step,
];
export const nativeZoom = Math.log2((5.6 * 360) / (512 * step));
export function elevationAt(view, lat, lng) {
  const x = Math.floor((lng - west) / step),
    y = Math.floor((lat - south) / step);
  return x < 0 || y < 0 || x >= cols || y >= rows || !view
    ? NaN
    : view.getFloat32((y * cols + x) * 4, true);
}
const radians = Math.PI / 180;
const merc = (lat) => Math.asinh(Math.tan(lat * radians));
const position = ([x, y]) => [
  frame[0] + x / 4000,
  Math.atan(Math.sinh(merc(frame[3]) - (y * radians) / 4000)) / radians,
];
const places = [
  ["Corralejo", -13.872, 28.727],
  ["El Cotillo", -14.004, 28.678],
  ["Majanicho", -13.943, 28.739],
  ["Lajares", -13.938, 28.678],
  ["La Oliva", -13.929, 28.611],
  ["Villaverde", -13.902, 28.641],
  ["ISLA DE LOBOS", -13.824, 28.751],
  ["FUERTEVENTURA", -13.959, 28.652],
  ["OCÉANO ATLÁNTICO", -13.946, 28.785],
  ["ESTRECHO DE LA BOCAINA", -13.796, 28.805],
  ["PARQUE NATURAL DE CORRALEJO", -13.847, 28.665],
];
export function regionalFeatures(paths) {
  const features = [];
  function add(kind, type, coordinates, properties = {}) {
    features.push({
      type: "Feature",
      properties: { kind, ...properties },
      geometry: { type, coordinates },
    });
  }
  const [w, s, e, n] = frame;
  add("paper", "Polygon", [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ]);
  for (const [kind, path] of Object.entries(paths)) {
    let polygon;
    for (const part of path.split("M").slice(1)) {
      const points = Array.from(
        part.matchAll(/([-\d.]+),([-\d.]+)/g),
        ([, x, y]) => [+x, +y],
      );
      const coords = points.map(position);
      if (!part.endsWith("Z")) {
        add(isNaN(+kind) ? kind : "contour", "LineString", coords, {
          label: `${kind} m`,
        });
      } else {
        if (coords.length < 3) continue;
        const area = points.reduce(
          (a, [x, y], i) =>
            a + points.at(i - 1)[0] * y - x * points.at(i - 1)[1],
          0,
        );
        if (area === 0) continue;
        coords.push(coords[0]);
        if (area < 0 || !polygon) {
          polygon = [coords];
          add(kind, "Polygon", polygon);
        } else polygon.push(coords);
      }
    }
  }
  for (let x = 0; x < 1850; x += 106) {
    add(
      "lattice",
      "LineString",
      [
        [x, 0],
        [x, 1630],
      ].map(position),
    );
    for (let y = 53; y < 1630 && x + 56 < 1850; y += 106) {
      add(
        "lattice",
        "MultiLineString",
        [
          [
            [x + 50, y],
            [x + 56, y],
          ],
          [
            [x + 53, y - 3],
            [x + 53, y + 3],
          ],
        ].map((line) => line.map(position)),
      );
    }
  }
  for (let y = 0; y < 1630; y += 106)
    add(
      "lattice",
      "LineString",
      [
        [0, y],
        [1850, y],
      ].map(position),
    );
  for (const [label, lng, lat] of places)
    add("place", "Point", [lng, lat], {
      label,
      geographic: label === label.toUpperCase(),
    });
  return { type: "FeatureCollection", features };
}

// One immutable GPU texture. Compute the geographic cell in the fragment shader instead
// of stretching latitude rows in Mercator or constructing new 256px canvases during zoom.
export function nativeLayer(buffer) {
  if (buffer.byteLength !== cols * rows * 4)
    throw Error("Invalid EMODnet source grid size");
  let map, program, texture, uniforms;
  return {
    id: "region-native",
    type: "custom",
    renderingMode: "2d",
    onAdd(owner, gl) {
      map = owner;
      program = gl.createProgram();
      const sources = [
        [
          gl.VERTEX_SHADER,
          `uniform vec4 rect; out vec2 uv;
          void main(){ uv=vec2(gl_VertexID%2,gl_VertexID/2); gl_Position=vec4(mix(rect.xy,rect.zw,uv),0,1); }`,
        ],
        [
          gl.FRAGMENT_SHADER,
          `precision highp float; in vec2 uv; out vec4 pixel;
          uniform highp sampler2D cells;
          void main(){
            float latitude=degrees(atan(sinh(mix(${merc(south)},${merc(gridBounds[3])},uv.y))));
            ivec2 cell=ivec2(floor(vec2(uv.x*449.,(latitude-${south})*960.)));
            if(any(lessThan(cell,ivec2(0))) || any(greaterThanEqual(cell,ivec2(449,353))))discard;
            float d=-texelFetch(cells,cell,0).r;
            if(isnan(d)){
              float lon=mix(${west},${gridBounds[2]},uv.x);
              if(lon<${frame[0]}||lon>=${frame[2]}||latitude<${frame[1]}||latitude>=${frame[3]})discard;
              pixel=vec4((mod(gl_FragCoord.x+gl_FragCoord.y,8.)<2.?vec3(191,207,200):vec3(225,233,225))/255.,1);return;
            }
            if(d<0.)discard;
            vec3 c=mix(vec3(225,239,218),vec3(182,220,203),clamp(d/10.,0.,1.));
            c=mix(c,vec3(120,188,172),clamp((d-10.)/15.,0.,1.));
            c=mix(c,vec3(64,142,144),clamp((d-25.)/25.,0.,1.));
            c=mix(c,vec3(36,93,114),clamp((d-50.)/50.,0.,1.));
            pixel=vec4(mix(c,vec3(24,63,88),clamp((d-100.)/100.,0.,1.))/255.,1);
          }`,
        ],
      ];
      for (const [type, source] of sources) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, "#version 300 es\n" + source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw Error(`Native chart shader: ${gl.getProgramInfoLog(program)}`);
      uniforms = ["rect", "cells"].map((key) =>
        gl.getUniformLocation(program, key),
      );
      texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R32F,
        cols,
        rows,
        0,
        gl.RED,
        gl.FLOAT,
        new Float32Array(buffer),
      );
    },
    render(gl) {
      if (map.getZoom() < nativeZoom) return;
      const shift = 360 * Math.round((map.getCenter().lng - west) / 360);
      const sw = map.project([west + shift, south]),
        ne = map.project([gridBounds[2] + shift, gridBounds[3]]);
      const { clientWidth: w, clientHeight: h } = map.getContainer();
      if (ne.x < 0 || sw.x > w || sw.y < 0 || ne.y > h) return;
      gl.useProgram(program);
      gl.uniform4f(
        uniforms[0],
        (2 * sw.x) / w - 1,
        1 - (2 * sw.y) / h,
        (2 * ne.x) / w - 1,
        1 - (2 * ne.y) / h,
      );
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uniforms[1], 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    onRemove(_, gl) {
      gl.deleteProgram(program);
      gl.deleteTexture(texture);
    },
  };
}
