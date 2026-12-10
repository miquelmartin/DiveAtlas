import { bathymetryGrids } from "./field-bathymetry.js";

const size = 256;
export const contourInterval = z => z < 6 ? 1000 : z < 8 ? 500 : z < 10 ? 250 : z < 12 ? 100 : z < 14 ? 50 : 20;

// March only over fully wet quads of one source. Overzoomed copies contribute
// one sample per native cell, never four invented sub-cell soundings. The
// one-cell apron uses already-visible neighbours, never speculative downloads.
export function traceContours(neighbours, z, segment) {
  const centre = neighbours[4];
  if (!centre) return;
  const ids = centre.gridIds;
  function wetDepth(x, y, id) {
    const t = x >= 0 && x < size && y >= 0 && y < size ? centre :
      neighbours[(Math.floor(y / size) + 1) * 3 + Math.floor(x / size) + 1];
    if (!t) return 0;
    const i = (y & 255) * size + (x & 255);
    return t.sources[i] === id && t.samples[2*i+1] === 1 ? t.samples[2*i] : 0;
  }
  for (const id of ids) {
    const native = bathymetryGrids[id-1].nativeZoom;
    const stride = 2 ** Math.max(0, z - native), half = stride / 2;
    const interval = contourInterval(Math.min(native, z));
    for (let y = -stride; y < size; y += stride) for (let x = -stride; x < size; x += stride) {
      const ix = x + Math.floor(half), iy = y + Math.floor(half);
      const a = wetDepth(ix, iy, id), b = wetDepth(ix+stride, iy, id),
        c = wetDepth(ix+stride, iy+stride, id), d = wetDepth(ix, iy+stride, id);
      if (!(a && b && c && d)) continue;
      const first = (Math.floor(Math.min(a,b,c,d) / interval) + 1) * interval;
      const last = Math.max(a,b,c,d);
      if (first > last) continue;
      if (stride > 1) {
        let wet = true;
        for (let row = iy; wet && row <= iy+stride; row++)
          for (let col = ix; col <= ix+stride; col++) if (!wetDepth(col, row, id)) { wet = false; break; }
        if (!wet) continue;
      }
      const left = x + half, top = y + half;
      for (let level = first; level <= last; level += interval) {
        const points = [];
        if ((a < level) !== (b < level)) points.push([left + stride*(level-a)/(b-a), top]);
        if ((b < level) !== (c < level)) points.push([left+stride, top + stride*(level-b)/(c-b)]);
        if ((c < level) !== (d < level)) points.push([left + stride*(level-d)/(c-d), top+stride]);
        if ((d < level) !== (a < level)) points.push([left, top + stride*(level-a)/(d-a)]);
        // Asymptotic decider for a saddle; don't connect the wrong diagonals.
        if (points.length === 4 && (a-level)*(c-level) < (b-level)*(d-level)) points.unshift(points.pop());
        for (let i = 0; i < points.length; i += 2) {
          const [x0,y0] = points[i], [x1,y1] = points[i+1];
          if (x0 !== x1 || y0 !== y1) segment(x0,y0,x1,y1,level,interval);
        }
      }
    }
  }
}

export function contourImage(neighbours, z) {
  const lines = [new Path2D(), new Path2D()], labels = [null, null];
  let any = false;
  traceContours(neighbours, z, (x0,y0,x1,y1,level,interval) => {
    const index = level % (interval * 5) === 0;
    const path = lines[Number(index)];
    path.moveTo(x0,y0); path.lineTo(x1,y1); any = true;
    const x = (x0+x1)/2, y = (y0+y1)/2;
    if (x < 18 || x > 238 || y < 12 || y > 244) return;
    for (let i = 0; i < 2; i++) {
      const distance = (x - (i ? 181 : 70))**2 + (y - (i ? 180 : 72))**2;
      if (distance < 45**2 && (!labels[i] || distance < labels[i].distance))
        labels[i] = { x, y, level, distance, angle: Math.atan2(y1-y0,x1-x0) };
    }
  });
  if (!any) return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * 2;
  const ctx = canvas.getContext("2d");
  ctx.scale(2,2);
  for (let i = 0; i < lines.length; i++) {
    ctx.strokeStyle = "rgba(224,241,222,.55)";
    ctx.lineWidth = i ? 1.35 : .95; ctx.stroke(lines[i]);
    ctx.strokeStyle = i ? "#254d59" : "rgba(27,65,76,.8)";
    ctx.lineWidth = i ? .75 : .45; ctx.stroke(lines[i]);
  }
  ctx.font = "600 6px 'Segoe UI', sans-serif";
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineWidth = 1.6; ctx.lineJoin = "round";
  ctx.strokeStyle = "#e3efdf"; ctx.fillStyle = "#203f49";
  for (const label of labels) if (label) {
    const { x, y, level, angle } = label;
    ctx.save(); ctx.translate(x,y);
    ctx.rotate(Math.abs(angle) > Math.PI/2 ? angle + Math.PI : angle);
    const text = `${level.toLocaleString()} m`;
    ctx.strokeText(text,0,0); ctx.fillText(text,0,0); ctx.restore();
  }
  return canvas;
}
