import { bathymetryGrids } from "./field-bathymetry.js";

const size = 256;
export const ordinaryContourWidth = .625, indexContourWidth = 1.5;
export const contourInterval = z => z < 6 ? 1000 : z < 8 ? 500 : z < 10 ? 250 : z < 12 ? 100 : z < 14 ? 50 : 20;

// Marching squares needs a sample strictly below a level and one at or
// above it. Include the whole apron: a neighbour can introduce a crossing.
export function mayHaveContours(neighbours, z, land = false) {
  let min = Infinity, max = -Infinity;
  for (const tile of neighbours) if (tile) {
    const range = land ? tile.landRange : tile.depthRange;
    min = Math.min(min, range[0]);
    max = Math.max(max, range[1]);
  }
  for (const id of neighbours[4].gridIds) {
    if ((id < 0) !== land) continue;
    const grid = bathymetryGrids[Math.abs(id)-1];
    const step = contourInterval(Math.min(z, grid.nativeZoom));
    if (z < grid.endZoom && (Math.floor(min / step) + 1) * step <= max) return true;
  }
  return false;
}

// Negative grid IDs separate terrain from marine paths, even at identical
// levels on the same DEM. Overzoomed copies contribute
// one sample per native cell, never four invented sub-cell soundings. The
// apron uses already-visible neighbours, never speculative downloads.
function sample(neighbours, x, y, id) {
  const t = neighbours[(Math.floor(y / size) + 1) * 3 + Math.floor(x / size) + 1];
  if (!t) return NaN;
  const i = (y & 255) * size + (x & 255);
  if (t.sources[i] !== Math.abs(id) || t.samples[2*i+1] !== 1) return NaN;
  const value = t.samples[2*i];
  if (id < 0) return value < 0 ? -1-value : NaN;
  return value > 0 ? value : NaN;
}

export function traceContours(neighbours, z, segment, apron = 1, land = false) {
  const centre = neighbours[4];
  if (!centre) return;
  const ids = centre.gridIds;
  for (const id of ids) {
    if ((id < 0) !== land) continue;
    const grid = bathymetryGrids[Math.abs(id)-1];
    if (z >= grid.endZoom) continue;
    const native = grid.nativeZoom;
    const stride = 2 ** Math.max(0, z - native), half = stride / 2;
    const interval = contourInterval(Math.min(native, z));
    const pad = apron * stride;
    for (let y = -pad; y < size + pad - stride; y += stride) for (let x = -pad; x < size + pad - stride; x += stride) {
      const ix = x + Math.floor(half), iy = y + Math.floor(half);
      const a = sample(neighbours, ix, iy, id);
      if (!Number.isFinite(a)) continue;
      const b = sample(neighbours, ix+stride, iy, id),
        c = sample(neighbours, ix+stride, iy+stride, id), d = sample(neighbours, ix, iy+stride, id);
      if (!Number.isFinite(b+c+d)) continue;
      const first = (Math.floor(Math.min(a,b,c,d) / interval) + 1) * interval;
      const last = Math.max(a,b,c,d);
      if (first > last) continue;
      if (stride > 1) {
        let valid = true;
        for (let row = iy; valid && row <= iy+stride; row++)
          for (let col = ix; col <= ix+stride; col++) if (!Number.isFinite(sample(neighbours,col,row,id))) { valid = false; break; }
        if (!valid) continue;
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
          if (x0 === x1 && y0 === y1) continue;
          // The palette lightens monotonically towards shallow water. Pick the
          // nearest sample on the shallower side of this particular crossing.
          const mx = (x0+x1-2*left)/(2*stride), my = (y0+y1-2*top)/(2*stride);
          let lighter, best = Infinity;
          for (const [depth, dx, dy] of [[a,0,0],[b,1,0],[c,1,1],[d,0,1]]) {
            const distance = (mx-dx)**2 + (my-dy)**2;
            if (depth < level && distance < best) { lighter = depth; best = distance; }
          }
          segment(x0,y0,x1,y1,level,interval,id,stride,lighter);
        }
      }
    }
  }
}

const mix = (a,b,t) => [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t];
const length = (a,b) => Math.hypot(b[0]-a[0], b[1]-a[1]);
const turn = (a,b,c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);

// Each old edge owns a span of the new curve. Its convex hull contains both
// the candidate controls and the original endpoints, so pinning either corner
// back in place cannot enlarge its swept area.
function hull(points) {
  const sorted = points.slice().sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  function half(list) {
    const stack = [];
    for (const p of list) {
      while (stack.length > 1 && turn(stack.at(-2),stack.at(-1),p) <= 0) stack.pop();
      stack.push(p);
    }
    stack.pop();
    return stack;
  }
  return half(sorted).concat(half(sorted.reverse()));
}
function separate(a,b) {
  return a.some((p,i) => {
    const q = a[(i+1)%a.length];
    return b.every(r => turn(p,q,r) < -1e-8);
  });
}

function roundChain(nodes, edges, stride) {
  const closed = nodes[0] === nodes.at(-1), arc = [0];
  for (let i=1;i<nodes.length;i++) arc.push(arc[i-1]+length(nodes[i-1],nodes[i]));
  const total = arc.at(-1);
  const points = closed ? nodes.slice(0,-1) : nodes;
  function at(s) {
    s = closed ? (s%total+total)%total : Math.max(0, Math.min(total,s));
    let a=0, b=arc.length-1;
    while (b-a>1) { const mid=(a+b)>>1; if (arc[mid]<=s) a=mid; else b=mid; }
    return mix(nodes[a],nodes[b],(s-arc[a])/(arc[b]-arc[a]));
  }
  const moved = points.map((p,i) => {
    const span = closed ? 2.4*stride : Math.min(2.4*stride,arc[i],total-arc[i]);
    if (!span || total < 9*stride) return p;
    const offsets = [-span,-span/2,span/2,span].map(d=>at(arc[i]+d));
    const q = p.map((v,k)=>(4*v+offsets[0][k]+2*offsets[1][k]+2*offsets[2][k]+offsets[3][k])/10);
    return mix(p,q,Math.min(1,.8*stride/(length(p,q)||1)));
  });
  const corners = points.map((p,i) => {
    const q = moved[i], n = points.length, pin = !closed && (i===0 || i===n-1);
    const entry = mix(q,moved[(i+n-1)%n],.48), exit = mix(q,moved[(i+1)%n],.48);
    const l = mix(entry,q,.5), r = mix(q,exit,.5);
    return {p, entry, l, mid:mix(l,r,.5), r, exit, pin};
  });
  return edges.map((edge,i)=>({...edge, a:corners[i], b:corners[(i+1)%corners.length]}));
}

// The bounding-box diagonal conservatively encloses the rounded centreline.
// A zero diameter means always draw: never classify a cut, branched or coastal path.
function loopDiameter(points, edges, neighbours) {
  const {start,end,id,stride,width} = edges[0];
  if (points[0] !== points.at(-1) || start.edges.length !== 2 || end.edges.length !== 2) return 0;
  let x0=Infinity, x1=-Infinity, y0=Infinity, y1=-Infinity;
  for (const [x,y] of points) {
    x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y);
  }
  const diameter=Math.hypot(x1-x0,y1-y0);
  // The renderer always projects at least one CSS pixel per tile unit.
  if (diameter >= width+6) return 0;
  const left=Math.floor(x0)-stride, right=Math.floor(x1)+stride;
  const top=Math.floor(y0)-stride, bottom=Math.floor(y1)+stride;
  if (left<0 || top<0 || right>=size || bottom>=size) return 0;
  for (let y=top;y<=bottom;y++) for (let x=left;x<=right;x++)
    if (!Number.isFinite(sample(neighbours,x,y,id))) return 0;
  return diameter;
}

export function contourGeometry(neighbours, z, land = false) {
  const groups = new Map(), labels = [null,null];
  traceContours(neighbours,z,(x0,y0,x1,y1,level,interval,id,stride,depth) => {
    const key = `${id}/${level}`;
    if (!groups.has(key)) groups.set(key,{nodes:new Map(),stride});
    const graph = groups.get(key).nodes;
    function node(x,y) {
      // Canonicalise the two evaluations of the same marching-square crossing.
      const k = `${Math.round(x*1e8)},${Math.round(y*1e8)}`;
      if (!graph.has(k)) graph.set(k,{p:[x,y],edges:[]});
      return graph.get(k);
    }
    const a=node(x0,y0), b=node(x1,y1);
    if (a===b) return;
    const edge={start:a,end:b,id,stride,depth,width:level%(interval*5)===0?indexContourWidth:ordinaryContourWidth};
    a.edges.push(edge); b.edges.push(edge);
    const x=(x0+x1)/2, y=(y0+y1)/2;
    if (x<18 || x>238 || y<12 || y>244) return;
    for (let i=0;i<2;i++) {
      const distance=(x-(i?181:70))**2+(y-(i?180:72))**2;
      if (distance<45**2 && (!labels[i] || distance<labels[i].distance))
        labels[i]=edge.label={x,y,level,land,distance,angle:Math.atan2(y1-y0,x1-x0),width:edge.width};
    }
  },12,land);

  const spans=[];
  for (const {nodes,stride} of groups.values()) {
    function walk(node) {
      const points=[node.p], edges=[];
      do {
        const edge=node.edges.find(e=>!e.used);
        if (!edge) break;
        edge.used=true; edges.push(edge);
        node=node===edge.start?edge.end:edge.start; points.push(node.p);
      } while (node.edges.length===2);
      if (!edges.length) return;
      const diameter = loopDiameter(points,edges,neighbours);
      for (const span of roundChain(points,edges,stride)) {
        if (span.start.edges.length>2 || span.end.edges.length>2) span.a.pin=span.b.pin=true;
        span.diameter=diameter;
        if (span.label) span.label.diameter=diameter;
        spans.push(span);
      }
    }
    for (const node of nodes.values()) if (node.edges.length!==2) for (const e of node.edges) if (!e.used) walk(node);
    for (const node of nodes.values()) if (node.edges.some(e=>!e.used)) walk(node);
  }

  const bins=new Map();
  for (const s of spans) {
    const {a,b,id}=s, area=hull([a.p,a.mid,a.r,a.exit,b.entry,b.l,b.mid,b.p]);
    const xs=area.map(p=>p[0]), ys=area.map(p=>p[1]);
    const x0=Math.floor(Math.min(...xs)),x1=Math.floor(Math.max(...xs)),
      y0=Math.floor(Math.min(...ys)),y1=Math.floor(Math.max(...ys));
    s.area=area;
    const compared=new Set();
    for (let y=y0;y<=y1;y++) for (let x=x0;x<=x1;x++) {
      if (!Number.isFinite(sample(neighbours,x,y,id))) a.pin=b.pin=true;
      const key=y*1024+x;
      const bucket=bins.get(key);
      if (!bucket) { bins.set(key,[s]); continue; }
      for (const t of bucket) {
        if (compared.has(t) || t.a===a || t.b===a || t.a===b || t.b===b) continue;
        compared.add(t);
        if (!separate(area,t.area) && !separate(t.area,area))
          a.pin=b.pin=t.a.pin=t.b.pin=true;
      }
      bucket.push(s);
    }
  }
  const vertices=[];
  for (const {a,b,depth,width,id,diameter} of spans) {
    function line(p,q) {
      if (Math.max(p[0],q[0]) < -2 || Math.min(p[0],q[0]) > size+2 ||
          Math.max(p[1],q[1]) < -2 || Math.min(p[1],q[1]) > size+2 || length(p,q)<1e-7) return;
      vertices.push(...p,...q,depth,width,id,diameter);
    }
    function curve(p,c,q) {
      const m=mix(p,q,.5);
      if (length(c,m)<.035) { line(p,q); return; }
      const u=mix(p,c,.5),v=mix(c,q,.5),w=mix(u,v,.5);
      curve(p,u,w); curve(w,v,q);
    }
    if (!a.pin) curve(a.mid,a.r,a.exit);
    line(a.pin?a.p:a.exit,b.pin?b.p:b.entry);
    if (!b.pin) curve(b.entry,b.l,b.mid);
  }
  return {segments:new Float32Array(vertices),labels:labels.filter(Boolean)};
}

export function contourLabels(labels, scale = 2) {
  if (!labels.length) return null;
  const atlasScale = Math.max(2, Math.min(4, Math.round(scale)));
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * atlasScale;
  const ctx = canvas.getContext("2d");
  ctx.scale(atlasScale,atlasScale);
  ctx.font = "600 4.8px 'Segoe UI', sans-serif";
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineWidth = 1.2; ctx.lineJoin = "round";
  for (const label of labels) if (label) {
    const { x, y, level, angle, land } = label;
    ctx.strokeStyle = land ? "#fff1d2" : "#e3efdf";
    ctx.fillStyle = land ? "#573925" : "#203f49";
    ctx.save(); ctx.translate(x,y);
    ctx.rotate(Math.abs(angle) > Math.PI/2 ? angle + Math.PI : angle);
    const text = `${land ? "+" : ""}${level.toLocaleString()} m`;
    ctx.strokeText(text,0,0); ctx.fillText(text,0,0); ctx.restore();
  }
  return canvas;
}
