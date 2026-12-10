"""Build the public overlay from the screened release, never raw hydrographic data."""
import argparse
import csv
import hashlib
import html
import io
import json
import math
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

ARCHIVE_SHA256 = "995a6d12cdfe589c93a38b4c4639a91abb922aaa413ec413bcc4b590f76871e3"
ROOT = Path(__file__).resolve().parents[1] / "chart" / "obstructions" / "v1-20261210"
CLASSES = {"wreck": 0, "other_artificial": 1, "unresolved": 2}


def dump(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n",
                    encoding="utf-8", newline="\n")


def tile(w, s, span):
    return f"{math.floor((w + 180) / span)}_{math.floor((s + 90) / span)}"


def csv_rows(archive, path):
    return csv.DictReader(io.TextIOWrapper(archive.open(path), encoding="utf-8-sig", newline=""))


def build(archive):
    counts = defaultdict(lambda: defaultdict(Counter))
    points = defaultdict(lambda: defaultdict(list))
    sources = {}
    credits = []
    (ROOT / "notices").mkdir(parents=True, exist_ok=True)
    (ROOT / "notices" / "READ-ME-first.md").write_bytes(archive.read("READ-ME-first.md"))
    for info in csv_rows(archive, "sources.csv"):
        source = info["source"]
        sources[source] = info["publisher"]
        (ROOT / "notices" / f"{source}.txt").write_bytes(archive.read(f"data/{source}/NOTICE.txt"))
        credits.append(credit_section(source, info))
        for r in csv_rows(archive, f"data/{source}/records.csv"):
            if not r["cell_south"] or not r["cell_west"]:
                continue
            w, s = int(r["cell_west"]), int(r["cell_south"])
            kind = CLASSES[r["feature_class"]]
            positioned = bool(r["longitude"] or r["latitude"])
            if positioned:
                if r["position_release"] != "published_reef_point" or source not in ("osm_scuba", "fl_fwc"):
                    raise ValueError("Unexpected point release")
                x, y = float(r["longitude"]), float(r["latitude"])
                if not (w <= x < w + 1 and s <= y < s + 1):
                    raise ValueError("Published point outside its cell")
                points[tile(x, y, 0.5)][source].append([
                    x, y, "wreck" if kind == 0 else "vessel reef" if r["subtype"] == "reef_vessel" else "reef deployment",
                    r["name"], r["source_id"], r["position_quality"], r["source_status"], r["source_date"],
                    r["dive_evidence_url"],
                ])
            for step in (1, 5, 15):
                west, south = w // step * step, s // step * step
                counts[step, west, south][source][3 + kind if positioned else kind] += 1
    write_tiles(counts, points, sources)
    write_credits(credits)


def credit_section(source, info):
    p = {k: html.escape(v) for k, v in info.items()}
    download = f' · <a href="partitions/{source}.json" download>Download adapted partition</a>' \
        if source in ("osm_scuba", "shom") else ""
    return (f'<section><h2>{p["publisher"]}</h2><p><a href="{p["publisher_page"]}">{p["dataset"]}</a>'
            f' · {p["edition"]} · <a href="{p["rights_url"]}">{p["licence"]}</a>.</p>'
            f'<p>{p["attribution_and_notes"]}</p><p><a href="notices/{source}.txt">Publisher notice</a>'
            f'{download}</p></section>')


def write_credits(credits):
    intro = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Wrecks and obstructions: map credits | DiveAtlas</title>
<style>body{max-width:48rem;margin:auto;padding:2rem 1rem;font:1rem/1.5 system-ui;color:#26463e;background:#faf7ed}a{color:#235e58}</style>
<main><h1>Wrecks and obstructions</h1>
<p>Not for navigation, site clearance, salvage or dive planning. Counts are reports, not distinct wrecks.
Reports may be historical, lifted, duplicated or unclassified. Dashed boundaries are geographic cells;
their centre is a label anchor, never an inferred site position. Only explicitly published positions are plotted individually.</p>
<p>Adaptations: selection, screening, spatial aggregation, labels and tiling. This is a collection of separately licensed
partitions, not a single relicensed database. Tile objects are keyed by source. No endorsement.
<a href="index.json">Machine-readable tile index</a>.</p>"""
    (ROOT / "credits.html").write_text(intro + "\n" + "\n".join(credits) + "\n</main></html>\n",
                                       encoding="utf-8", newline="\n")


def write_tiles(counts, points, sources):
    tiles = defaultdict(lambda: defaultdict(list))
    for (size, w, s), partitions in sorted(counts.items()):
        group, span = {15: ("overview", 90), 5: ("regions", 30), 1: ("cells", 10)}[size]
        key = f"{group}/{tile(w, s, span)}"
        for src, c in partitions.items():
            row = [w, s, *(c[i] for i in range(6))]
            while row[-1] == 0 and len(row) > 5:
                row.pop()
            tiles[key][src].append(row)
    for key, partitions in points.items():
        tiles[f"points/{key}"] = partitions
    # Each tile is a collection of separately identified databases, not a joined inventory.
    # Also offer complete machine-readable adaptations for both share-alike licences.
    for src in ("shom", "osm_scuba"):
        dump(ROOT / "partitions" / f"{src}.json",
             {"source": src, "notice": f"../notices/{src}.txt",
              "tiles": {k: v[src] for k, v in sorted(tiles.items()) if src in v}})
    for key, partitions in sorted(tiles.items()):
        dump(ROOT / f"{key}.json", partitions)
    dump(ROOT / "index.json", {"sources": sources, "tiles": sorted(tiles)})
    print(f"{len(sources)} sources; {len(tiles)} sparse tiles; "
          f"{sum(len(p) for t in points.values() for p in t.values())} published positions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    if hashlib.sha256(args.archive.read_bytes()).hexdigest() != ARCHIVE_SHA256:
        parser.error("Input is not the reviewed nine-source release")
    with zipfile.ZipFile(args.archive) as z:
        build(z)
