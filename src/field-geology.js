import { Popup } from "../vendor/maplibre-gl.mjs";
import { GEOLOGY_EDITION } from "./config.js";
import { sharedCache } from "./field-bathymetry.js";
import { loadChartJson, near } from "./field-chart-tiles.js";
import { earthquakeLayer } from "./field-earthquakes.js";

const root = new URL(`../chart/geology/${GEOLOGY_EDITION}/`, import.meta.url);
const blue = "#28599a", paper = "#fff9ea";
const classes = {
  OSR:"Oceanic spreading ridge", CRB:"Continental rift", SUB:"Subduction",
  CCB:"Continental convergence", OCB:"Oceanic convergence",
  OTF:"Oceanic transform", CTF:"Continental transform",
};
const point = (coordinates,properties) => ({type:"Feature",geometry:{type:"Point",coordinates},properties});

function icon(map,id,path,fill,stroke,width) {
  if (map.hasImage(id)) return;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 48;
  const ctx = canvas.getContext("2d");
  ctx.scale(3,3);
  ctx.lineJoin = ctx.lineCap = "round";
  const shape = new Path2D(path);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.stroke(shape);
  ctx.fillStyle = fill;
  ctx.fill(shape);
  map.addImage(id,ctx.getImageData(0,0,48,48),{pixelRatio:3});
}

function plates(map, font, {names,anchors,rows}) {
  icon(map,"plate-tooth","M3 8 L8 1 L13 8 Z",blue,paper,1);
  icon(map,"plate-arrow","M7 15V6H4L8 1L12 6H9V15Z","#263f42",paper,2);
  const features = Object.entries(anchors).map(([code,xy])=>point(xy,{name:`${names[code]} Plate`}));
  rows.forEach(([x,y,u,v,pair,kind,,azimuth,bearing],i)=>{
    features.push({type:"Feature",geometry:{type:"LineString",coordinates:[[x,y],[u,v]]},properties:{kind,i}});
    // PB2002 '/' puts the overriding plate on the left of the directed step.
    // Only SUB steps have teeth, even where adjacent steps share the slash.
    const centre = [(x+u)/2,(y+v)/2];
    if (kind === "SUB") features.push(point(centre,{tooth:bearing+(pair[2]==="/" ? -90 : 90),i}));
    if (i%4 === 0) features.push(point(centre,{azimuth,i}));
  });
  const line = {type:"line",filter:["has","kind"],layout:{"line-cap":"round"}};
  return {features,layers:[
    {...line,id:"plates-halo",paint:{"line-color":paper,"line-width":3.2,"line-opacity":.64}},
    {...line,id:"plates",paint:{"line-width":1.8,"line-color":["match",["get","kind"],
      ["OSR","CRB"],"#be4937",["OTF","CTF"],"#b27113",blue]}},
    {id:"plate-motion",type:"symbol",minzoom:4,filter:["has","azimuth"],
      layout:{"icon-image":"plate-arrow","icon-rotate":["get","azimuth"],"icon-padding":25}},
    {id:"plate-teeth",type:"symbol",minzoom:3,filter:["has","tooth"],
      layout:{"icon-image":"plate-tooth","icon-rotate":["get","tooth"],"icon-padding":1}},
    {id:"plate-names",type:"symbol",maxzoom:6,filter:["has","name"],
      layout:{"text-field":["get","name"],"text-font":font,"text-size":13,"text-letter-spacing":.07,
        "text-padding":14,"text-max-width":14},
      paint:{"text-color":"#394449","text-halo-color":paper,"text-halo-width":1.4}},
  ]};
}

function volcanoes(map, font, {rows}) {
  icon(map,"land-cone","M2 13 L8 2 L14 13Z","#9e3520",paper,2.6);
  icon(map,"sea-cone","M3 12 L8 3 L13 12Z",paper,"#006069",3.5);
  const features = [];
  rows.forEach(([x,y,,,,,,submarine],i)=>{
    if (Math.abs(y)<=85.05112878) features.push(point([x,y],{icon:submarine ? "sea-cone" : "land-cone",i}));
  });
  return {features,layers:[{id:"volcanoes",type:"symbol",layout:{
    "icon-image":["get","icon"],"icon-padding":2,
    "icon-size":["interpolate",["linear"],["zoom"],1,.65,6,1],
  }}]};
}

function details(id, row, names) {
  const body = document.createElement("div");
  body.className = "field-geology-details";
  const add = (tag,text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    body.append(el);
    return el;
  };
  let link;
  if (id === "plates") {
    const [,,,,pair,kind,speed,azimuth] = row;
    const a = names[pair.slice(0,2)], b = names[pair.slice(3)];
    add("strong",`${a} / ${b}`);
    add("div",classes[kind]);
    if (kind === "SUB") add("div",pair[2] === "/" ? `${b} beneath ${a}` : `${a} beneath ${b}`);
    add("div",`${a} relative to ${b}: ${speed.toFixed(1)} mm/year · ${azimuth}° from north`);
    link = add("a","Peter Bird · PB2002 model");
    link.href = "https://doi.org/10.1029/2001GC000252";
  } else if (id === "volcanoes") {
    const [,,number,name,type,height,year,submarine] = row;
    add("strong",name);
    add("div",`${submarine ? "Submarine · " : ""}${type}`);
    if (height !== null) add("div",submarine ? `Summit depth: ${-height} m` : `Elevation: ${height} m`);
    add("div",`Last known eruption: ${year === null ? "unknown" :
      year < 0 ? `${-year} BCE` : year === 0 ? "around 1 CE" : `${year} CE`}`);
    link = add("a","Smithsonian · Global Volcanism Program");
    link.href = `https://volcano.si.edu/volcano.cfm?vn=${number}`;
  } else {
    const [,,mag,time,depth,event,place] = row;
    add("strong",`M${mag} · ${place || "Earthquake"}`);
    add("div",`${time.slice(0,19).replace("T"," ")} UTC`);
    add("div",`Focal depth: ${depth === null ? "unknown" : `${depth} km`}`);
    link = add("a","USGS · Earthquake catalogue");
    link.href = `https://earthquake.usgs.gov/earthquakes/eventpage/${encodeURIComponent(event)}`;
  }
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return body;
}

export function geologyLayers(map, font, ready, reportFailure) {
  const memory = sharedCache(2), catalogues = new Map();
  const popup = new Popup({maxWidth:"268px",offset:9,closeOnClick:false});
  let selected;
  const close = id => { if (selected === id) popup.remove(); };
  const quakes = earthquakeLayer(map,ready,reportFailure,close);
  function overlay(id, build) {
    const toggle = document.getElementById(`field-${id}`);
    let controller, layers;
    async function refresh() {
      if (!ready() || !toggle.checked) {
        controller?.abort();
        controller = undefined;
        close(id);
        if (map.getSource(id)) {
          for (const layer of layers) if (map.getLayer(layer.id)) map.removeLayer(layer.id);
          map.removeSource(id);
        }
        catalogues.delete(id);
        reportFailure(id,false);
        return;
      }
      if (controller || map.getSource(id)) return;
      const {signal} = controller = new AbortController();
      try {
        const data = await loadChartJson(memory,new URL(`${id}.json`,root).href,signal);
        if (signal.aborted) return;
        const overlay = build(map,font,data);
        layers = overlay.layers;
        map.addSource(id,{type:"geojson",data:{type:"FeatureCollection",features:overlay.features}});
        const before = id === "plates" && map.getLayer("earthquakes") ? "earthquakes" :
          id === "plates" && map.getLayer("volcanoes") ? "volcanoes" : "osm-places";
        for (const layer of layers) map.addLayer({...layer,source:id},before);
        catalogues.set(id,data);
        reportFailure(id,false);
      } catch (error) {
        if (signal.aborted) return;
        console.warn(id,error.message);
        reportFailure(id,id === "plates" ? "Plate boundaries unavailable" : "Volcanoes unavailable");
      } finally {
        if (!signal.aborted) controller = undefined;
      }
    }
    toggle.addEventListener("change",refresh);
    map.once("remove",()=>{ controller?.abort(); toggle.removeEventListener("change",refresh); });
    return refresh;
  }
  const updatePlates = overlay("plates",plates), updateVolcanoes = overlay("volcanoes",volcanoes);
  const canvas = map.getCanvas();
  function inspect(p) {
    const layers = ["plates","volcanoes","earthquakes"].filter(id=>map.getLayer(id));
    if (!layers.length) return;
    const target = map.unproject(p);
    const hits = map.queryRenderedFeatures([[p.x-9,p.y-9],[p.x+9,p.y+9]],{layers});
    const project = (x,y) => map.project([near(x,target.lng),y]);
    let best, distance = 14;
    for (const {source:id,properties:{i}} of hits) {
      const data = catalogues.get(id);
      const row = id === "earthquakes" ? quakes.row(i) : data?.rows[i];
      if (!row) continue;
      const a = project(row[0],row[1]);
      let d = a.dist(p);
      if (id === "plates") {
        const b = project(row[2],row[3]), ab = b.sub(a), ap = p.sub(a);
        const t = Math.min(1,Math.max(0,(ap.x*ab.x+ap.y*ab.y)/(ab.x**2+ab.y**2 || 1)));
        d = a.add(ab.mult(t)).dist(p);
      }
      if (d < distance) { best = {id,row,names:data?.names}; distance = d; }
    }
    if (!best) return;
    selected = best.id;
    popup.setLngLat(target).setDOMContent(details(best.id,best.row,best.names)).addTo(map);
  }
  map.on("click",event=>{
    popup.remove();
    if (event.originalEvent.target === canvas && !map.getContainer().querySelector(".field-wreck-details"))
      inspect(event.point);
  });
  const key = event => {
    if (event.key === "Enter") inspect(map.project(map.getCenter()));
  };
  canvas.addEventListener("keydown",key);
  map.once("remove",()=>{ canvas.removeEventListener("keydown",key); memory.clear(); popup.remove(); });
  return () => { updatePlates(); updateVolcanoes(); quakes.refresh(); };
}
