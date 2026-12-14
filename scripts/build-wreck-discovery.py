"""Fetch discovery fields only, or rebuild both map components from frozen projections."""
import argparse
from collections import Counter, defaultdict
import csv
import hashlib
import io
import json
import math
from pathlib import Path
import re
import subprocess
import unicodedata
from urllib.request import urlopen
from zipfile import ZipFile


HERE = Path(__file__).resolve().parent
PRODUCTS = {
    "scubaGuide": "https://scuba.guide/spots/data/osm-dive-features.csv",
    "nms": "https://www.arcgis.com/sharing/rest/content/items/d4b084c880b546fabe38345461b563d2/data",
    "ukho": "https://datahub.admiralty.co.uk/portal/sharing/rest/content/items/60c0908526b844a68494c038a457e1a7/data",
    "submersion": "https://github.com/submersion-app/site-catalogue/releases/download/2026.12.13.2/site_catalogue_open.json",
    "mass": "https://mass.cultureelerfgoed.nl/api/v1/list/en/",
}
OPEN = "https://opendatacommons.org/licenses/odbl/1-0/"
MASS = "https://creativecommons.org/licenses/by-sa/4.0/"
NON_VESSELS = {
    "aircraft", "helicopter", "anchor", "barrage/barrier/breakwater/gabion/mole", "beacon",
    "boiler/engine/generator", "bridge", "buoy", "cables/chains/mooring/nets/tackle/wires",
    "caisson", "cement/concrete", "container", "dolphins/poles/posts/piles", "equipment",
    "explosives/flares/munitions/weaponry", "fisherman's fastener", "fishing farm/gear/haven/tanks/traps",
    "float/floating structure", "light", "lighthouse", "metal", "monolith/monument/statue",
    "pipes/tubes/diffusers", "platform", "reef", "rubbish", "stones/masonary/rubble",
    "storage tank", "structure", "vehicle", "wellhead", "wood", "mobile crane", "mulberry unit",
}


def dump(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf8", newline="\n") as output:
        json.dump(data, output, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        output.write("\n")


def read(path):
    return json.loads(path.read_bytes())


def degrees(text, hemispheres):
    match = re.fullmatch(r"(\d+) (\d+(?:\.\d+)?) ([" + hemispheres + "])", text)
    if not match or float(match[2]) >= 60:
        raise ValueError("Invalid degrees/minutes")
    sign = 1 if match[3] == hemispheres[0] else -1
    return round(sign * (int(match[1]) + float(match[2]) / 60), 9)


def point(source, lon, lat):
    if lon in (None, "") or lat in (None, ""):
        return "missing"
    try:
        if source == "ukho":
            x, y = degrees(lon, "EW"), degrees(lat, "NS")
        else:
            x, y = float(lon), float(lat)
    except ValueError:
        return "invalid"
    if source == "nms" and x == y == 0:
        return "missing"
    if not (-180 <= x <= 180 and -90 <= y <= 90):
        return "invalid"
    if abs(y) > 85.05112878:
        return "outsideMap"
    return [-180 if x == 180 else x, y]


def project_csv(data, fields):
    stream = io.TextIOWrapper(io.BytesIO(data), encoding="utf-8-sig", newline="")
    header = next(line for line in stream if not line.startswith("#"))
    columns = next(csv.reader([header]))
    indices = [columns.index(key) for key in fields]
    for row in csv.reader(stream, strict=True):
        if len(row) != len(columns):
            raise ValueError("Unexpected CSV row length")
        yield tuple(row[i] for i in indices)


def register(data, non_vessels):
    with ZipFile(io.BytesIO(data)) as archive, archive.open("Wrecks.txt") as stream:
        keys = next(stream).decode().strip().split("\t")
        indices = [keys.index(k) for k in ("wreck_id", "wreck_category", "status", "horizontal_datum",
                                          "name", "type", "longitude", "latitude")]
        for line in stream:
            # Only tokenize the prefix through type. Never decode the rest of the export.
            fields = line.split(b"\t", max(indices) + 1)
            if len(fields) != max(indices) + 2:
                raise ValueError("Unexpected UKHO row length")
            identifier, category, status, datum, name, kind, lon, lat = (
                fields[i].strip(b'"').decode("utf8").strip() for i in indices)
            if not category or kind.casefold() in NON_VESSELS:
                non_vessels.add("ukho_" + identifier)
                yield None
                continue
            if datum != "WGD 2":
                raise ValueError("Unsupported UKHO datum")
            role = "Register position"
            if status:
                role += f" (UKHO status: {status})"
            yield "ukho_" + identifier, name, lon, lat, role, None


def observations(source, data, notices, non_vessels):
    if source == "ukho":
        yield from register(data, non_vessels)
    elif source == "nms":
        fields = ["Wreck No", "Wreck Name", "DD_Long", "DD_Lat", "Classification"]
        for identifier, name, lon, lat, kind in project_csv(data, fields):
            if kind.casefold() == "airplane":
                non_vessels.add("ie_" + identifier)
                yield None
            else:
                yield "ie_" + identifier, name, lon, lat, "Approximate inventory centre", None
    elif source == "scubaGuide":
        fields = ["osm_type", "osm_id", "name", "lon", "lat", "kind", "reason", "duplicate_of"]
        guides = {}
        for geometry, identifier, name, lon, lat, kind, reason, duplicate in project_csv(data, fields):
            if kind != "wreck":
                yield None
                continue
            key = f"osm_{geometry}_{identifier}"
            if re.search(r"position (?:not (?:re)?published|withheld)", reason, re.I):
                yield key, None, None, None, "withheld", None
                continue
            role = "Mapped wreck feature" if geometry == "node" else "Representative feature centre"
            link = None
            if duplicate.startswith("listing:osm:"):
                link = "osm_" + duplicate.removeprefix("listing:osm:").replace("/", "_")
            elif duplicate and name_key(name):
                # One guide can cover several wrecks. Only link matching vessel names.
                first = guides.setdefault((duplicate, name_key(name)), key)
                if first != key:
                    link = first
            yield key, name, lon, lat, role, link
    elif source == "submersion":
        def select(row):
            if "source" in row:
                return {k: row[k] for k in ("id", "name", "lon", "lat", "types", "source", "kind") if k in row}
            return row
        product = json.loads(data, object_hook=select)
        notices.update(product["metadata"])
        if len(product["sites"]) != notices["total_count"]:
            raise ValueError("Incomplete Submersion product")
        for row in product["sites"]:
            if "wreck" not in row.get("types", []):
                yield None
                continue
            if row["source"] not in notices["sources"]:
                raise ValueError("Missing upstream notice")
            role = "Register position" if row.get("kind") == "register" else "Dive site or entry point"
            if row["source"] == "fknms":
                role = "Mooring buoy"
            yield row["id"], row["name"], row["lon"], row["lat"], role, None
    elif source == "mass":
        for row in json.loads(data):
            # List appends a display suffix to the name, not part of the vessel identity.
            name = re.sub(r"\s*\([+-]\d+(?: &mdash; [+-]\d+)?\)$", "", row["name"]).strip()
            yield None if row["type"] != "wreck" else (
                f'mass_{row["id"]}', name, row["lon"], row["lat"],
                "Representative position; may be intentionally generalised", None)
    else:
        raise ValueError(source)


def project(products):
    stats, notices, rows, holds, non_vessels = {}, {}, [], set(), set()
    omitted = defaultdict(set)
    for source, data in products:
        count = Counter(dict.fromkeys(("rows", "notVesselWreck", "missing", "withheld", "invalid",
                                       "outsideMap", "public", "unprocessed"), 0))
        for row in observations(source, data, notices, non_vessels):
            count["rows"] += 1
            if not row:
                count["notVesselWreck"] += 1
                continue
            key, name, lon, lat, role, link = row
            if not key or key.endswith("_"):
                raise ValueError("Missing publisher identity")
            if role == "withheld":
                holds.add(key)
                count["withheld"] += 1
                omitted["withheld"].add(key)
                continue
            position = point(source, lon, lat)
            if isinstance(position, str):
                count[position] += 1
                omitted[position].add(key)
                continue
            rows.append([source, key, (name or "").strip(), position, role, link])
        stats[source] = {"url": PRODUCTS[source], "sha256": hashlib.sha256(data).hexdigest(), "counts": count}
    non_vessels.difference_update(r[1] for r in rows if r[0] in ("ukho", "nms"))
    public = []
    for row in rows:
        source, key = row[:2]
        if key in non_vessels:
            stats[source]["counts"]["notVesselWreck"] += 1
        elif key in holds:
            stats[source]["counts"]["withheld"] += 1
        else:
            stats[source]["counts"]["public"] += 1
            if row[-1] in holds:
                row[-1] = None
            public.append(row)
    kept = {r[1] for r in public}
    rejected = omitted["invalid"] | omitted["outsideMap"]
    losses = {reason: len(keys - kept) for reason, keys in omitted.items()}
    losses["rejected"] = len(rejected - kept)
    losses["total"] = len(set().union(*omitted.values()) - kept)
    return public, {"products": stats, "distinctWrecksLost": losses,
                    "distinctRejectedIdentities": len(rejected),
                    "rejectedLocationRows": sum(s["counts"][k] for s in stats.values()
                                                for k in ("invalid", "outsideMap"))}, notices


def fetch(directory):
    def downloads():
        for source, url in PRODUCTS.items():
            with urlopen(url, timeout=120) as response:
                yield source, response.read()
    rows, counts, notices = project(downloads())
    directory.mkdir()
    dump(directory / "open.json", {"licence": OPEN, "upstream": notices,
                                   "rows": [r for r in rows if r[0] != "mass"]})
    dump(directory / "mass.json", {"licence": MASS, "rows": [r for r in rows if r[0] == "mass"]})
    dump(directory / "intake.json", counts)


def name_key(name):
    text = unicodedata.normalize("NFKD", name.casefold())
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"\s*\((?:ss|mv|mfv|hms|uss|sms)\)$", "", text)
    text = re.sub(r"[\W_]+", " ", text).strip()
    text = re.sub(r"^(?:shipwreck|wreck|wrack|schiffswrack)(?: of(?: the)?)? ", "", text)
    text = re.sub(r"^(?:s s|m v|m s|h m h s|ss|mv|ms|mfv|sms|hms|hmhs|uss) ", "", text)
    text = re.sub(r" (?:shipwreck|wreck|wrack)$", "", text).replace(" ", "")
    if len(text) < 4 or text.isdigit() or text in {
        "wreck", "shipwreck", "unknown", "unnamed", "unidentified", "barge", "tugboat",
        "vessel", "fishingboat", "fishingvessel", "steamship", "trawler", "schip", "wrak", "wrack",
        "schiffswrack", "уламки", "embarcacionhundida", "unnamedwreck",
    }:
        return ""
    return text


def near(a, b):
    dx = (a[0] - b[0] + 180) % 360 - 180
    return math.hypot(dx * math.cos(math.radians((a[1]+b[1])/2)), a[1]-b[1]) * 111195 <= 500


def listing_match(row, target):
    # A listing can describe an entire dive site. A shared page is not a vessel ID.
    part = r"(?:overturned )?(?:bow|stern|midship|hull|engine)"

    def subjects(label):
        label = re.sub(rf"\s*\({part}\)$", "", label, flags=re.I)
        names = re.split(r"\s+\(?(?:aka|also known as|formerly)\s+", label, flags=re.I)
        return {name_key(name) for name in names} - {""}

    identities = subjects(target[2])
    if not identities:
        return False
    if re.fullmatch(part, row[2], re.I):
        return near(row[3], target[3])
    return bool(subjects(row[2]) & identities)


def family(row):
    if row[1].startswith("osm_") and row[4] == "Dive site or entry point":
        return "osm-marker"
    return row[1].split("_")[0]


def reconcile(rows):
    # Shared publisher IDs are authoritative; editorial links need compatible subjects.
    by_id, links = defaultdict(list), {}
    for row in rows:
        by_id[row[1]].append(row)
        if row[-1]:
            links[row[1]] = row[-1]
    for key, target in links.items():
        if (key in by_id and target in by_id and target != key
                and listing_match(by_id[key][0], by_id[target][0])):
            by_id[target].extend(by_id.pop(key))
    buckets = defaultdict(list)
    for key, observations in by_id.items():
        name = next((r[2] for r in observations if r[2]), "")
        identity = name_key(name)
        if identity:
            buckets[identity].append(key)
    for keys in buckets.values():
        neighbors = {k: [other for other in keys if other != k and near(by_id[k][0][3], by_id[other][0][3])]
                     for k in keys}
        for key in keys:
            if key not in by_id or not neighbors[key]:
                continue
            group = [key, *neighbors[key]]
            if (len({family(by_id[k][0]) for k in group}) == len(group)
                    and all(set(neighbors[k]) | {k} == set(group) for k in group)):
                for other in neighbors[key]:
                    by_id[key].extend(by_id.pop(other))
    return by_id


def site(key, rows):
    _, identifier, _, position, role, _ = rows[0]
    name = next((r[2] for r in rows if r[2]), "Unnamed wreck")
    refs = [{"catalog": s, "id": i} for s, i in dict.fromkeys((r[0], r[1]) for r in rows)]
    return {"id": key, "name": name, "position": position, "role": role, "types": ["wreck"],
            "positionSource": identifier, "sources": refs}


def tile(position, span):
    x, y = position
    return f"{math.floor((x+180)/span)}_{math.floor((y+90)/span)}"


def component(path, sites, licence, **metadata):
    sites.sort(key=lambda s: s["id"])
    dump(path / "wrecks.json", {"licenceUrl": licence, **metadata, "sites": sites})
    cells = {}
    for level, span in (("points", 1), ("regional", 10), ("overview", 60)):
        tiles = defaultdict(list)
        for record in sites:
            tiles[tile(record["position"], span)].append(record)
        cells[level] = sorted(tiles)
        if level == "points":
            for key, records in tiles.items():
                dump(path / level / f"{key}.json", records)
    dump(path / "index.json", {"cells": cells})
    subprocess.run(["node", HERE / "build-wreck-groups.mjs", path], check=True)


def build(directory, output):
    intake = read(directory / "intake.json")
    open_data, mass = read(directory / "open.json"), read(directory / "mass.json")
    rows = open_data["rows"] + mass["rows"]
    for source, product in intake["products"].items():
        counts = product["counts"]
        if (counts["unprocessed"] or counts["rows"] != sum(v for k, v in counts.items() if k != "rows")
                or counts["public"] != sum(1 for row in rows if row[0] == source)):
            raise ValueError(f"Unreconciled intake: {source}")
    groups = reconcile(open_data["rows"])
    sites = [site(k, v) for k, v in groups.items()]
    # MaSS is a separate adaptation. Do not transfer MaSS fields into the ODbL component.
    names = defaultdict(list)
    for record in sites:
        key = name_key(record["name"])
        if key:
            names[key].append(record["position"])
    heritage = [site(k, v) for k, v in reconcile(mass["rows"]).items()]
    matches = defaultdict(list)
    for record in heritage:
        key = name_key(record["name"])
        close = [tuple(p) for p in names.get(key, []) if near(record["position"], p)]
        if len(close) == 1:
            matches[key, close[0]].append(record["id"])
    repeated = {ids[0] for ids in matches.values() if len(ids) == 1}
    heritage = [r for r in heritage if r["id"] not in repeated]
    output.mkdir()
    component(output, sites, OPEN, upstream=open_data["upstream"])
    component(output / "mass", heritage, MASS)
    pins = len(sites) + len(heritage)
    duplicates = Counter()
    for group in groups.values():
        duplicates.update(r[0] for r in group[1:])
    duplicates["mass"] = len(mass["rows"]) - len(heritage)
    if sum(duplicates.values()) + pins != len(rows):
        raise ValueError("Unreconciled duplicates")
    dump(output / "selection.json", {**intake, "duplicates": duplicates, "records": pins, "pins": pins,
                                     "components": {"open": len(sites), "mass": len(heritage)}})
    (output / "credits.html").write_text((HERE / "wreck-discovery-credits.html").read_text(encoding="utf8"),
                                         encoding="utf8", newline="\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("projection", type=Path)
    parser.add_argument("--fetch", action="store_true", help="Create a new projected snapshot from publisher products")
    parser.add_argument("--output", type=Path, help="Build a new immutable edition")
    args = parser.parse_args()
    if not args.fetch and not args.output:
        parser.error("Specify --fetch or --output")
    if args.fetch:
        fetch(args.projection)
    if args.output:
        build(args.projection, args.output)
