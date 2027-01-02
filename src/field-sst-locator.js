import { tileAt } from "./field-bathymetry.js";

// Keep roughly 110 km vertically in view, using at most two shared tiles per axis.
export async function drawLocator(canvas, ocean, lng, lat, signal) {
  const w = 164, h = 98, ctx = canvas.getContext("2d");
  const dx = 100 * Math.cos(lat * Math.PI / 180);
  const z = Math.floor(Math.log2(360 * dx / w)), n = 2 ** z, size = 360 * dx / n;
  const centre = tileAt(lng, lat, z);
  const west = centre.x + centre.u - w / (2 * size);
  // Keep grid edges beyond the Mercator cutoff in the neutral margin, not on the last tile.
  const mercator = a => (1 - Math.asinh(Math.tan(a * Math.PI / 180)) / Math.PI) / 2 * n;
  const north = mercator(lat) - h / (2 * size);
  const y = a => (mercator(a) - north) * size;
  const x = i => w / 2 + i * dx;
  const bounds = [x(-.125), y(lat+.125), dx/4, y(lat-.125)-y(lat+.125)];
  ctx.setTransform(canvas.width/w, 0, 0, canvas.height/h, 0, 0);
  ctx.fillStyle = "#eeeee7";
  ctx.fillRect(0,0,w,h);
  canvas.setAttribute("aria-label", "Loading NOAA cell locator");

  async function tile(i, j) {
    const shore = await ocean.marineFootprintFor({ z, x: (i+n)%n, y: j }, signal);
    return { shore, left: (i-west)*size, top: (j-north)*size };
  }
  const tiles = [];
  for (let i = Math.floor(west); i < west+w/size; i++)
    for (let j = Math.max(0, Math.floor(north)); j < Math.min(n, north+h/size); j++)
      tiles.push(tile(i,j));

  const coast = await Promise.allSettled(tiles);
  if (signal.aborted) return;
  const failed = coast.some(t => t.status === "rejected");
  if (!failed) for (const { value: { shore, left, top } } of coast) {
    ctx.save();
    ctx.translate(left, top);
    ctx.scale(size/256,size/256);
    ctx.beginPath();
    ctx.rect(0,0,256,256);
    ctx.clip();
    ctx.fillStyle = "#ece4c6";
    ctx.fillRect(0,0,256,256);
    ctx.fillStyle = "#d6e7e3";
    if (shore === true) ctx.fillRect(0,0,256,256);
    else if (shore) {
      ctx.fill(shore);
      ctx.strokeStyle = "#9b9e80";
      ctx.lineWidth = 256/size;
      ctx.stroke(shore);
    }
    ctx.restore();
  }
  ctx.beginPath();
  for (let i = .125; i < w/(2*dx); i+=.25) {
    for (const offset of [i,-i]) {
      ctx.moveTo(x(offset),0);
      ctx.lineTo(x(offset),h);
    }
  }
  for (const offset of [-.375,-.125,.125,.375]) {
    ctx.moveTo(0,y(lat+offset));
    ctx.lineTo(w,y(lat+offset));
  }
  ctx.strokeStyle = "#668e813d";
  ctx.lineWidth = .65;
  ctx.stroke();
  ctx.fillStyle = "#bc471e1c";
  ctx.fillRect(...bounds);
  ctx.strokeStyle = "#bc471e";
  ctx.lineWidth = 1.3;
  ctx.strokeRect(...bounds);
  ctx.beginPath();
  ctx.arc(w/2,h/2,Math.min(5,dx/10),0,2*Math.PI);
  ctx.fillStyle = "#bc471e";
  ctx.fill();
  ctx.strokeStyle = "#fff";
  ctx.stroke();
  ctx.fillStyle = ctx.strokeStyle = "#193f3b";
  ctx.fill(new Path2D("M142 18l3-10 3 10-3-2Z"));
  ctx.stroke(new Path2D("M132 84v3h18v-3"));
  ctx.font = "600 12px Segoe UI, sans-serif";
  ctx.fillText("20 km",124,80);
  if (failed) ctx.fillText("Coast unavailable",5,88);
  canvas.setAttribute("aria-label", `NOAA grid cell at ${lat}° latitude, ${lng}° longitude, north up${failed ? ". Coast unavailable" : ""}`);
}
