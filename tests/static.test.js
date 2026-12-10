import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const rootFile = (name) => join(process.cwd(), name);

describe("GitHub Pages and offline shell", () => {
  it("uses project-subpath-safe document links", async () => {
    const html = await readFile(rootFile("index.html"), "utf8");
    const references = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
    expect(references.filter((reference) => reference.startsWith("/"))).toEqual([]);
    expect(html).toContain('src="src/app.js"');
    expect(html).toContain('src="src/theme.js"');
    expect(html).toContain('src="icons/logo-192.png?v=e23"');
    for (const size of [16, 32]) {
      expect(html).toContain(`rel="icon" href="icons/favicon-${size}.png" sizes="${size}x${size}"`);
    }
    expect(html).toContain("Total dives in library");
    expect(html).not.toContain("No dive data leaves this device");
    expect(
      [...html.matchAll(/<script[^>]+src="(https?:[^"]+)"/g)].map((match) => match[1]),
    ).toEqual(["https://gc.zgo.at/count.js"]);
    expect(html).not.toMatch(/<script(?:\s[^>]*)?>\s*\(\(\)/);
  });

  it("uses relative manifest scope and start URL", async () => {
    const manifest = JSON.parse(await readFile(rootFile("manifest.webmanifest"), "utf8"));
    expect(manifest.start_url).toBe("./");
    expect(manifest.scope).toBe("./");
    expect(manifest.icons).toEqual([
      {
        src: "icons/logo-192.png?v=e23",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "icons/logo.png?v=e23",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "icons/logo-maskable.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ]);
  });

  it("caches only relative application assets and every asset exists", async () => {
    const serviceWorker = await readFile(rootFile("sw.js"), "utf8");
    const assets = [...serviceWorker.matchAll(/"(\.\/[^"]+)"/g)].map((match) => match[1]);
    const html = await readFile(rootFile("index.html"), "utf8");
    const manifest = JSON.parse(await readFile(rootFile("manifest.webmanifest"), "utf8"));
    const branding = [...html.matchAll(/(?:src|href)="((?:icons\/|manifest\.webmanifest)[^"]*)"/g)];
    for (const url of [...branding.map((match) => match[1]), ...manifest.icons.map((icon) => icon.src)]) {
      expect(assets).toContain(`./${url}`);
    }
    expect(assets.length).toBeGreaterThan(10);
    for (const asset of assets.filter((item) => item !== "./")) {
      await expect(access(rootFile(asset.slice(2).split("?")[0]))).resolves.toBeUndefined();
    }
  });

  it("restricts network connections to self and configured map tiles", async () => {
    const html = await readFile(rootFile("index.html"), "utf8");
    expect(html).toContain("--cp-accent: #087ea4");
    expect(html).toContain("--cp-bg: #eef7fb");
    expect(html).toContain(
      "connect-src 'self' https://miquelmartin.goatcounter.com/count",
    );
    expect(html).toContain("https://*.tile.openstreetmap.org");
    expect(html).toContain("https://server.arcgisonline.com");
    expect(html).toContain("https://tiles.openseamap.org");
    expect(html).toContain("script-src 'self' https://gc.zgo.at");
    expect(html).toContain("https://miquelmartin.goatcounter.com/count");
    expect(html).toContain(
      '<script data-goatcounter="https://miquelmartin.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>',
    );
    expect(html).not.toContain("script-src 'self' 'unsafe-inline'");
    const app = await readFile(rootFile("src/app.js"), "utf8");
    const startup = app.slice(app.indexOf("async function start()"));
    expect(startup).not.toContain("initializeMap(elements.map)");
  });

  it("declares the project MIT licensed", async () => {
    const license = await readFile(rootFile("LICENSE"), "utf8");
    const packageMetadata = JSON.parse(await readFile(rootFile("package.json"), "utf8"));
    expect(license).toContain("MIT License");
    expect(license).toContain("Copyright (c) 2026 Miquel Martin");
    expect(packageMetadata.license).toBe("MIT");
  });

  it("discloses aggregate GoatCounter analytics without weakening dive-data privacy", async () => {
    const privacy = await readFile(rootFile("PRIVACY.md"), "utf8");
    const readme = await readFile(rootFile("README.md"), "utf8");
    expect(privacy).toContain("GoatCounter does not use cookies");
    expect(privacy).toContain("never receives UDDF or CSV contents");
    expect(privacy).toContain("Hetzner infrastructure in Finland and Germany");
    expect(readme).toContain("Aggregate, cookie-free page views are measured with GoatCounter");
    expect(readme).not.toContain("DiveAtlas has no analytics");
  });

  it("keeps data maintenance and compact dashboard hierarchy explicit", async () => {
    const html = await readFile(rootFile("index.html"), "utf8");
    const styles = await readFile(rootFile("styles.css"), "utf8");
    expect(html).not.toMatch(/id="(?:settings|data)-workspace"|data-workspace="(?:settings|data)"/);
    expect(html).toContain('id="field-upload-dialog"');
    expect(html).toContain('id="field-locations-dialog"');
    expect(html).toContain('class="maintenance-danger"');
    expect(html).toContain('id="clear-all-data" class="danger"');
    expect(html).not.toContain('id="clear-all-data" class="danger danger-filled"');
    expect(html).toContain("Your private dive library is stored in Azure");
    expect(styles).toContain("min-height: var(--cp-control-compact)");
    expect(styles).toContain("background: var(--cp-selection-soft)");
    expect(styles).toContain("scrollbar-color: var(--cp-scrollbar-thumb)");
    expect(styles).toContain(".profile-pane::-webkit-scrollbar-thumb");
    expect(styles).not.toContain("opacity: 0.42");
    expect(styles).not.toContain("filter: grayscale");
  });
});
