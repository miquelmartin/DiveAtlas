// CSS pixels in the flag's SVG coordinate system (origin = the foot of the stem).
export const sailEnd = count => 12 + String(count).length * 6;

function footprint({ x, y, count, sites }) {
  const right = count === 1 ? 14 : sailEnd(count) + 1;
  const boxes = [
    [x - 1, y - 21, x + right, y - 7],
    [x - 2, y - 22, x + 2, y],
    [x - 3, y - 3, x + 3, y + 3],
  ];
  if (sites.length > 1) boxes.push([x, y - 7, x + 13, y - 1]);
  return boxes;
}

const intersects = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

export function flagInView(flag, viewport) {
  return footprint(flag).some(box => intersects(box, viewport));
}

export function groupFlags(flags) {
  // Merge connected footprints, not the transparent touch buttons or transient labels.
  // A larger combined count can widen the sail; repeat only while groups actually merge.
  while (flags.length > 1) {
    const boxes = flags.map(footprint), grid = new Map(), cell = v => Math.floor(v / 32);
    let reach = 0;
    const buckets = flags.map(({ x, y }, i) => {
      const key = `${cell(x)},${cell(y)}`;
      if (!grid.has(key)) grid.set(key, new Set());
      reach = Math.max(reach, boxes[i][0][2] - x);
      return grid.get(key).add(i);
    });
    const next = [];
    for (let i = 0; i < flags.length; i++) {
      if (!buckets[i].delete(i)) continue;
      const members = [i];
      // Remove discovered neighbours immediately: coincident sites need not compare every pair.
      for (let k = 0; k < members.length; k++) {
        const n = members[k], { x, y } = flags[n];
        for (let col = cell(x - 3 - reach); col <= cell(boxes[n][0][2] + 3); col++) {
          for (let row = cell(y - 25); row <= cell(y + 25); row++) {
            const bucket = grid.get(`${col},${row}`);
            if (!bucket) continue;
            for (const j of bucket) {
              if (!boxes[n].some(a => boxes[j].some(b => intersects(a, b)))) continue;
              bucket.delete(j);
              members.push(j);
            }
          }
        }
      }
      if (members.length === 1) next.push(flags[i]);
      else {
        const group = { ...flags[i], sites: [], count: 0 };
        for (const j of members.sort((a, b) => a - b)) {
          group.count += flags[j].count;
          for (const site of flags[j].sites) group.sites.push(site);
        }
        next.push(group);
      }
    }
    if (next.length === flags.length) break;
    flags = next;
  }
  return flags;
}
