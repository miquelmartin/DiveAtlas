import { parseCsvRows } from "./parser.js";
import { publicChartCache } from "./public-chart-cache.js";

const by = id => document.getElementById(`field-${id}`);
const id = "earthquakes", cap = 300;
const colours = ["#334bac","#138f9d","#f1c458","#db632b","#a51d37"];

// FDSN accepts an eastern longitude above 180. Keep the two sides of a
// wrapped view in one ranked query, with one overflow record for the lot.
export function earthquakeArea({west,east,south,north}) {
  if (east < west) east += 360;
  const scale = east-west > 20 ? 1 : 10;
  const left = Math.floor(west*scale)/scale, right = Math.ceil(east*scale)/scale;
  let shift = 360*Math.floor((left+180)/360);
  // USGS accepts wrapped longitudes only within [-360, 360].
  if (right-shift > 360) shift += 360;
  return {
    minlatitude:Math.floor(south*scale)/scale, maxlatitude:Math.ceil(north*scale)/scale,
    minlongitude:right-left >= 360 ? -180 : +(left-shift).toFixed(1),
    maxlongitude:right-left >= 360 ? 180 : +(right-shift).toFixed(1),
  };
}

export function earthquakeCutoff(rows, {west,east,south,north}) {
  let count = 0;
  // A full response may omit more events tied with its final magnitude.
  const above = mag => (Math.floor(mag*10+1e-7)+1)/10;
  let floor = rows.length > cap ? above(rows[cap][2]) : null;
  for (const [x,y,mag] of rows) {
    if (y < south || y > north) continue;
    count += Math.floor((east-x)/360)-Math.ceil((west-x)/360)+1;
    if (count > cap) { floor = above(mag); break; }
  }
  return floor;
}

export function earthquakeRows(csv) {
  const page = parseCsvRows(csv), header = page.shift();
  if (header?.slice(0,5).join() !== "time,latitude,longitude,depth,mag" ||
      header[11] !== "id" || header[13] !== "place" || header[14] !== "type")
    throw Error("Unexpected USGS catalogue format");
  const rows = new Map();
  for (const [time,lat,lon,depth,mag,,,,,,,event,,place,type] of page) {
    if (!event || type !== "earthquake" || !lat || !lon || !mag ||
        ![Date.parse(time),+lat,+lon,+mag,+depth].every(Number.isFinite))
      throw Error("Invalid USGS earthquake");
    if (!rows.has(event)) rows.set(event,[+lon,+lat,+mag,time,depth === "" ? null : +depth,event,place]);
  }
  return [...rows.values()].sort((a,b)=>b[2]-a[2]);
}

async function catalogue(area,signal) {
  const params = new URLSearchParams({starttime:"1900-01-01",eventtype:"earthquake",
    format:"csv",orderby:"magnitude",limit:cap+1,...area});
  const key = `comcat-v2:${params}`;
  const {value,epoch} = await publicChartCache.read(key, bytes=>JSON.parse(new TextDecoder().decode(bytes)));
  signal.throwIfAborted();
  if (value && (!navigator.onLine || Date.now()-value.fetched < 3600000)) return {...value,cached:true};
  try {
    if (!navigator.onLine) throw Error("No saved earthquakes for this view");
    // Sorting the whole unfiltered world times out at USGS. Widen a sparse
    // query until there is an overflow event or no minimum remains.
    const width = area.maxlongitude-area.minlongitude;
    for (const min of width > 60 ? [6,4,null] : width > 15 ? [4,null] : [null]) {
      if (min === null) params.delete("minmagnitude");
      else params.set("minmagnitude",min);
      const response = await fetch(`https://earthquake.usgs.gov/fdsnws/event/1/query?${params}`,
        {signal,credentials:"omit",referrerPolicy:"no-referrer"});
      if (!response.ok) throw Error(`USGS query: ${response.status}`);
      const rows = response.status === 204 ? [] : earthquakeRows(await response.text());
      if (min !== null && rows.length <= cap) continue;
      const result = {rows,fetched:Date.now()};
      signal.throwIfAborted();
      await publicChartCache.write(key,new TextEncoder().encode(JSON.stringify(result)).buffer,epoch,result.fetched);
      return result;
    }
  } catch (error) {
    if (!value || signal.aborted) throw error;
    console.warn("USGS: showing saved earthquakes",error.message);
    return {...value,cached:true};
  }
}

export function earthquakeLayer(map, ready, reportFailure, close) {
  const toggle = by(id), magnitude = by("magnitude"), status = by("quake-status");
  const band = by("quake-band"), [low,high] = band.children;
  const year = new Date().getUTCFullYear();
  const events = new AbortController(), {signal} = events;
  let requested, key, request, timer, view, snapshot;
  low.max = high.max = String(year);
  high.value = String(year);
  low.value = "1900";
  band.style.setProperty("--first",colours[0]);
  band.style.setProperty("--last",colours.at(-1));
  band.style.setProperty("--palette",colours.join(","));

  function palette() {
    const a = low.valueAsNumber, b = high.valueAsNumber;
    return ["interpolate",["linear"],["get","year"],
      ...colours.flatMap((colour,i)=>[a+(b-a)*i/(colours.length-1),colour])];
  }
  function updateBand() {
    const a = low.valueAsNumber, b = high.valueAsNumber;
    low.setAttribute("aria-valuemax",b-1);
    high.setAttribute("aria-valuemin",a+1);
    by("quake-window").textContent = `${a} – ${b}`;
    band.style.setProperty("--shallow",`${100*(a-1900)/(year-1900)}%`);
    band.style.setProperty("--deep",`${100*(b-1900)/(year-1900)}%`);
    if (map.getLayer(id)) map.setPaintProperty(id,"circle-color",palette());
  }
  low.addEventListener("input",()=>{
    low.valueAsNumber = Math.min(low.valueAsNumber,high.valueAsNumber-1);
    updateBand();
  },{signal});
  high.addEventListener("input",()=>{
    high.valueAsNumber = Math.max(high.valueAsNumber,low.valueAsNumber+1);
    updateBand();
  },{signal});
  updateBand();

  function clear() {
    clearTimeout(timer);
    request?.abort();
    request = key = snapshot = undefined;
    if (map.getSource(id)) {
      close(id);
      map.removeLayer(id);
      map.removeSource(id);
    }
    status.textContent = "";
    reportFailure(id,false);
  }
  function draw() {
    if (!snapshot) return;
    const {rows,cached,fetched} = snapshot;
    const floor = earthquakeCutoff(rows,view);
    const minimum = Math.max(floor ?? -Infinity,requested ?? -Infinity);
    const label = Number.isFinite(minimum) ? `M${minimum.toFixed(1)}+` : "All magnitudes";
    const stamp = new Date(fetched).toISOString().slice(0,16).replace("T"," ");
    status.textContent = `${label}${floor != null && minimum === floor ? " (auto)" : ""} · 1900 to ${stamp} UTC · ${cached ? "saved" : "USGS"} snapshot`;
    const features = [];
    rows.forEach(([x,y,mag,time],i)=>{
      if (mag >= minimum && y >= view.south && y <= view.north &&
          Math.ceil((view.west-x)/360) <= Math.floor((view.east-x)/360))
        features.push({type:"Feature",geometry:{type:"Point",coordinates:[x,y]},
          properties:{i,mag,year:Number(time.slice(0,4))}});
    });
    const data = {type:"FeatureCollection",features};
    close(id);
    if (map.getSource(id)) return map.getSource(id).setData(data);
    map.addSource(id,{type:"geojson",data});
    map.addLayer({id,source:id,type:"circle",layout:{"circle-sort-key":["get","mag"]},
      paint:{
        "circle-color":palette(), "circle-opacity":.8, "circle-stroke-color":"#fff9ea",
        "circle-stroke-width":.85,
        "circle-radius":["interpolate",["linear"],["zoom"],
          1,["interpolate",["linear"],["get","mag"],5,1.5,7,2.6,8,4.5,9.5,8],
          8,["interpolate",["linear"],["get","mag"],0,1.8,5,3.5,6,5,7,7,8,11,9.5,16]],
      }},map.getLayer("volcanoes") ? "volcanoes" : "osm-places");
  }
  function refresh() {
    by("magnitude-label").hidden = by("quake-scale").hidden = !toggle.checked;
    if (!toggle.checked || !ready()) { clear(); return; }
    if (map.isMoving()) return;
    const bounds = map.getBounds();
    view = {west:bounds.getWest(),east:bounds.getEast(),south:bounds.getSouth(),north:bounds.getNorth()};
    if (view.east < view.west) view.east += 360;
    const area = earthquakeArea(view), next = JSON.stringify(area);
    if (next === key) { draw(); return; }
    clear();
    key = next;
    status.textContent = "Loading USGS earthquakes since 1900…";
    const {signal} = request = new AbortController();
    timer = setTimeout(async ()=>{
      try {
        const result = await catalogue(area,signal);
        if (signal.aborted) return;
        snapshot = result;
        draw();
      } catch (error) {
        if (signal.aborted) return;
        console.warn("USGS earthquakes:",error.message);
        status.textContent = "Earthquakes unavailable here. Switch off and on to retry.";
        reportFailure(id,"Earthquakes unavailable");
      }
    },300);
  }
  magnitude.addEventListener("input",()=>{
    if (!magnitude.validity.valid) return;
    requested = magnitude.value === "" ? undefined : magnitude.valueAsNumber;
    draw();
  },{signal});
  magnitude.addEventListener("change",()=>{
    if (!magnitude.validity.valid) magnitude.reportValidity();
    magnitude.value = requested?.toFixed(1) ?? "";
  },{signal});
  toggle.addEventListener("change",refresh,{signal});
  map.on("move",()=>{ if (key && map.isMoving()) clear(); });
  window.addEventListener("online",()=>{ key = undefined; refresh(); },{signal});
  map.once("remove",()=>{ events.abort(); clearTimeout(timer); request?.abort(); });
  return {refresh, row:i => snapshot?.rows[i]};
}
