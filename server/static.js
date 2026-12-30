import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".gz": "application/gzip",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".csv": "text/csv; charset=utf-8",
  ".uddf": "application/xml; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export const isVersionedChart = path => /^\/chart\/(?:wreck-dives|ferry-routes|mountain-names|geology|sst)\/v\d+-\d{8}\//.test(path);

export async function serveStatic(request, root) {
  const headers = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin" };
  if (!["GET", "HEAD"].includes(request.method)) return { status: 405, headers: { ...headers, Allow: "GET, HEAD" } };
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url).pathname);
  } catch {
    return { status: 400, headers };
  }
  if (pathname === "/") pathname = "/index.html";
  if (pathname.includes("\\") || pathname.includes("\0") || pathname.split("/").some((part) => part.startsWith("."))) {
    return { status: 404, headers };
  }
  const absolute = resolve(root, `.${pathname}`);
  if (!absolute.startsWith(`${resolve(root)}${sep}`)) return { status: 404, headers };
  try {
    const body = await readFile(absolute);
    return {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": types[extname(absolute)] ?? "application/octet-stream",
        "Cache-Control": isVersionedChart(pathname) ? "public, max-age=31536000, immutable" :
          ["/index.html", "/sw.js"].includes(pathname) ? "no-cache" : "public, max-age=3600",
        ...(pathname === "/sw.js" ? { "Service-Worker-Allowed": "/" } : {}),
      },
      ...(request.method === "HEAD" ? {} : { body }),
    };
  } catch (error) {
    if (["ENOENT", "EISDIR", "ENOTDIR"].includes(error.code)) return { status: 404, headers };
    throw error;
  }
}
