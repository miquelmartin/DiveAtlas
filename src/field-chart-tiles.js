import { chartLifetime, publicChartCache } from "./public-chart-cache.js";

const decoder = new TextDecoder();
const decode = bytes => JSON.parse(decoder.decode(bytes));

export async function loadChartJson(memory, url, signal, validate) {
  const entry = await memory.get(url, signal, async s => {
    const parse = bytes => {
      const value = decode(bytes);
      validate?.(value);
      return value;
    };
    const saved = await publicChartCache.read(url, parse);
    if (saved.value) return saved;
    s.throwIfAborted();
    if (!navigator.onLine) throw Error("No saved chart tile");
    const response = await fetch(url, { signal: s, credentials: "omit", referrerPolicy: "no-referrer" });
    if (!response.ok) throw Error(`Chart tile unavailable (${response.status})`);
    const bytes = await response.arrayBuffer(), value = parse(bytes), fetched = Date.now();
    const storable = !/\b(private|no-store)\b/i.test(response.headers.get("cache-control") ?? "");
    if (storable && !s.aborted) await publicChartCache.write(url, bytes, saved.epoch, fetched);
    return { value, until: storable ? fetched + chartLifetime : 0 };
  });
  return entry.value;
}

export function visibleTiles(bounds, span, group, keys) {
  const width = 360 / span;
  const first = Math.floor((bounds.getWest() + 180) / span);
  const east = bounds.getEast() < bounds.getWest() ? bounds.getEast() + 360 : bounds.getEast();
  const last = Math.min(first + width - 1, Math.floor((east + 180) / span));
  const south = Math.max(0, Math.floor((bounds.getSouth() + 90) / span));
  const north = Math.min(180 / span - 1, Math.floor((bounds.getNorth() + 90) / span));
  const result = [];
  for (let x = first; x <= last; x++) {
    for (let y = south; y <= north; y++) {
      const key = `${group ? group + "/" : ""}${((x % width) + width) % width}_${y}`;
      if (keys.has(key)) result.push(key);
    }
  }
  return result.sort();
}
