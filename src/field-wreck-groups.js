// Logical CSS pixels: keep the painted liner and count together, not the
// variable-length name label (MapLibre handles those collisions separately).
export const wreckSymbolWidth = count => count === 1 ? 18 : 26 + 8 * String(count).length;

export function validateWreckTile(rows) {
  if (!Array.isArray(rows) || !rows.every(row => {
    const p = row?.position;
    return typeof row?.id === "string" && Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
      && p[0] >= -180 && p[0] < 180 && p[1] > -85 && p[1] < 85 && (p[0] !== 0 || p[1] !== 0);
  })) throw Error("Wreck tile contains a missing or invalid position");
}

export function groupWrecks(records, zoom) {
  const world = 512 * 2 ** zoom, columns = Math.max(1,Math.floor(world/64)), cell = world/columns;
  const wrap = col => (col%columns+columns)%columns;
  const seen = new Set();
  let groups = [];
  for (const site of records) {
    if (seen.has(site.id)) continue;
    seen.add(site.id);
    const [lon,lat] = site.position;
    groups.push({parts:[site],count:site.count ?? 1,x:(lon+180)/360*world,
      y:(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*world});
  }
  groups.sort((a,b) => a.parts[0].id.localeCompare(b.parts[0].id,"en"));
  // Keep the first real wreck as anchor. A count badge may grow after a
  // merge, so check the new footprints again, without chaining an entire
  // coastline solely because two now-hidden members touched.
  for (;;) {
    const grid = new Map(), next = [];
    for (const g of groups) {
      const col = Math.floor(g.x/cell), row = Math.floor(g.y/cell);
      let match;
      for (let dy=-1; dy<=1 && !match; dy++) for (let dx=-1; dx<=1 && !match; dx++) {
        const bucket = grid.get(`${wrap(col+dx)},${row+dy}`);
        match = bucket?.find(other => {
          const gap = Math.abs(other.x-g.x);
          return Math.min(gap,world-gap) < (wreckSymbolWidth(g.count)+wreckSymbolWidth(other.count))/2+3
            && Math.abs(other.y-g.y) < 19;
        });
      }
      if (match) {
        match.count += g.count;
        match.parts.push(...g.parts);
      } else {
        const key = `${wrap(col)},${row}`;
        if (!grid.has(key)) grid.set(key,[]);
        grid.get(key).push(g);
        next.push(g);
      }
    }
    if (next.length === groups.length) return next;
    groups = next;
  }
}
