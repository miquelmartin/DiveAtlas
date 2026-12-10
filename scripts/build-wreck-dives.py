"""Reproduce the Wreck dives ODbL adaptation from the two pinned open downloads."""
import argparse
import csv
import hashlib
import json
import math
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent / "chart" / "wreck-dives" / "v3-20261210"
SUB = "42ae18be44c4fd64e4dbcb675eaaf399b733a5ddea1fecd235783b4a667f19d7"
SG = "5399813a7b88f4503eea2954c54324d476c3db9c6c42fdac6ca91a996dca4021"
MAX_SEPARATION_M = 300
SUB_URL = "https://github.com/submersion-app/site-catalogue/releases/download/2026.11.18/site_catalogue_open.json"
SG_URL = "https://scuba.guide/spots/data/osm-dive-features.csv"


def norm(name):
    s = unicodedata.normalize("NFKD", name.casefold())
    s = "".join(c for c in s if not unicodedata.combining(c)).replace(".", "")
    s = re.sub(r"\b(?:wreck of the|wreck of|shipwreck|wreck|wrack|wrak|s[./]?s|m[./]?v|m[./]?s|mfv|sv)\b", " ", s)
    key = " ".join(re.findall(r"\w+", s))
    return {"countesse of erne": "countess of erne"}.get(key, key)


def reviewed():
    result = set()
    for line in (HERE / "wreck-dive-identities.txt").read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.startswith("#"):
            cc, *names = (s.strip() for s in line.split("|"))
            result.update((cc, norm(s)) for s in names)
    return result


def dist(a, b):
    lon, lat = map(math.radians, a)
    x, y = map(math.radians, b)
    return 12742000 * math.asin(min(1, math.sqrt(math.sin((y-lat)/2)**2 +
                        math.cos(lat)*math.cos(y)*math.sin((x-lon)/2)**2)))


def position(r):
    try:
        lon, lat = float(r["lon"]), float(r["lat"])
    except (ValueError, TypeError):
        return None
    return [lon, lat] if -180 <= lon < 180 and -85 < lat < 85 and (lon or lat) else None


def osm_id(ref):
    return ref.removeprefix("https://www.openstreetmap.org/") if ref.startswith("https://www.openstreetmap.org/") else ""


def names(r, tags):
    return {norm(n) for n in [r["name"], tags.get("name:en", ""), *tags.get("alt_name", "").split(";")]
            if norm(n)}


def unsuitable(r, tags):
    if r.get("water", "sea") not in ("sea", "inland") or r.get("water_type") == "land":
        return "not_in_water"
    if tags.get("access", "") not in ("", "yes", "permissive") or tags.get("scuba_diving") == "no":
        return "restricted_or_uncertain_access"
    if (tags.get("seamark:wreck:category") in ("protected", "hull_visible", "hull_showing", "mast_showing")
            or tags.get("seamark:wreck:water_level") in ("dry", "awash", "hull_showing")
            or any("yes" in tags.get(k, "") for k in ("wreck:visible_at_low_tide", "wreck:visible_at_high_tide"))):
        return "not_safely_submerged_or_protected"
    if (tags.get("seamark:type", "") not in ("", "wreck") or r.get("source") == "fknms"
            or tags.get("man_made") in ("mooring", "pier", "pipeline")
            or tags.get("scuba_diving:entry_point") == "yes"):
        return "not_wreck_position"
    text = " ".join([r["name"], r.get("description", ""), r.get("hazards", ""),
                     *(tags.get(k, "") for k in ("description", "description:en", "note", "wreck:type",
                                                 "wreck:cargo", "seamark:information"))])
    if re.search(r"\b(?:munition\w*|ordnance|military|navy|torpedo\w*|explosive\w*|weapon\w*|"
                 r"war grave|submarine|memorial|protected|restricted|closed|mooring|buoy|shoaled|"
                 r"warship|naval|destroyer|frigate|gunboat|minesweeper|ammunition|unexploded|"
                 r"entry point|shore entry|centroid|unlocated|beached|on land)\b", text, re.I):
        return "restricted_or_unsuitable"
    coords = position(r)
    if not coords or all(round(q, 2) == q for q in coords) or r.get("position_from") == "map":
        return "position_uncertain"
    return None


def guide_link(r, aliases):
    kind, _, slug = r["duplicate_of"].partition(":")
    if kind not in ("site", "wreck") or not re.fullmatch(r"[a-z0-9-]+", slug):
        return None
    words = " " + norm(slug) + " "
    # Guide slugs omit articles, tanker prefixes, descriptive suffixes and punctuation.
    guide_names = {re.sub(r"^(?:le |mt )", "", name) for name in aliases}
    guide_names.update(norm(n) for n in [re.sub(r"\s*\([^)]*\)$", "", r["name"]),
                                        re.sub(r"\b([A-Z])\. ([A-Z])\.", r"\1\2", r["name"])])
    if not any(n and f" {n} " in words for n in guide_names):
        return None
    return f"https://scuba.guide/{kind}/{slug}"


def dump(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n",
                    encoding="utf-8", newline="\n")


def catalogue(sub, scuba):
    approved = reviewed()
    sg_by_id = {osm_id(r["osm_url"]): r for r in scuba}
    out = []
    stats = {"submersion": Counter(), "scubaGuide": Counter(), "reconciliation": Counter()}
    sg_candidates = {oid for oid, r in sg_by_id.items() if r["kind"] == "wreck" and r["status"] in ("listed", "duplicate")}
    sub_wrecks = [r for r in sub["sites"] if "wreck" in r.get("types", [])]
    sub_sites = [r for r in sub_wrecks if r.get("kind") != "register"]
    sub_by_osm = {osm_id(r["source_ref"]): r for r in sub_sites if osm_id(r["source_ref"])}
    stats["inputs"] = {"submersion": len(sub["sites"]), "registerWrecks": len(sub_wrecks)-len(sub_sites),
                       "submersionCandidates": len(sub_sites), "scubaGuide": len(scuba),
                       "scubaGuideDecisions": dict(sorted(Counter(f"{r['kind']}:{r['status']}" for r in scuba).items())),
                       "sharedCandidateOSMObjects": len(sg_candidates & {osm_id(r["source_ref"]) for r in sub_sites})}
    # A rejected OSM object cannot re-enter through the other download. For differently
    # keyed records, use the reviewed identity + jurisdiction as a conservative veto.
    blocked = {(r["iso2"], norm(r["name"])) for r in scuba if r["kind"] == "wreck" and r["status"] == "excluded"
               and r["name"] and ("war grave" in r["reason"] or "protected" in r["reason"] or "access=" in r["reason"])}
    sources = (("submersion", sub_sites), ("scubaGuide", [sg_by_id[i] for i in sorted(sg_candidates)]))
    # Check competing published positions *before* dropping rows with weaker dive
    # evidence. Otherwise a rejected candidate can make the other appear uncontested.
    positions = defaultdict(list)
    for src, records in sources:
        for r in records:
            is_sub = src == "submersion"
            sg = sg_by_id.get(osm_id(r["source_ref"]), {}) if is_sub else r
            coords = position(r)
            if not coords:
                continue
            for name in names(r, json.loads(sg.get("tags_json", "{}"))):
                key = (r["country_code"] if is_sub else r["iso2"], name)
                if key in approved:
                    positions[key].append(coords)
    disputed = {key for key, pts in positions.items()
                if any(dist(a, b) > MAX_SEPARATION_M for i, a in enumerate(pts) for b in pts[:i])}
    for src, records in sources:
        tally = stats[src]
        for r in records:
            is_sub = src == "submersion"
            oid = osm_id(r["source_ref"] if is_sub else r["osm_url"])
            sg = sg_by_id.get(oid, {})
            tags = json.loads(sg.get("tags_json", "{}"))
            cc = r["country_code"] if is_sub else r["iso2"]
            aliases = names(r, tags)
            reason = unsuitable(r, tags)
            # A matching download can supply a restriction as well as a positive ID.
            if not reason and oid in sub_by_osm:
                reason = unsuitable(sub_by_osm[oid], tags)
            if not reason and sg:
                reason = unsuitable(sg, tags)
            if sg.get("status") == "excluded":
                reason = "publisher_rejected"
            elif any((cc, a) in blocked for a in aliases):
                reason = "restricted_identity"
            elif any((cc, a) in disputed for a in aliases):
                reason = "material_position_conflict"
            elif not any((cc, a) in approved for a in aliases) and not reason:
                reason = "identity_or_suitability_not_established"
            if reason:
                tally[reason] += 1
                continue
            ref = {"catalog": src, "id": r["id"] if is_sub else oid,
                   "url": r["source_ref"] if is_sub else r["osm_url"]}
            if is_sub:
                ref.update(lineage=r["source"], trust=r["trust"])
                if r.get("website", "").startswith(("https://", "http://")):
                    ref["website"] = r["website"]
            elif r["status"] == "listed":
                ref["listing"] = r["listing_url"]
            else:
                link = guide_link(r, aliases)
                target = sg_by_id.get(r["duplicate_of"].removeprefix("listing:osm:"))
                if link:
                    ref["guide"] = link
                    match = re.search(r"\(([\d.]+) km\)", r["reason"])
                    if match:
                        ref["guideOffsetKm"] = float(match[1])
                    # A faraway guide pin is not support for the mapped position.
                    if (not match or float(match[1]) > 1.5) and not (
                        tags.get("sport") == "scuba_diving" or tags.get("scuba_diving:divespot") == "yes"
                    ):
                        tally["distant_guide_without_local_dive_evidence"] += 1
                        continue
                elif (target and target["status"] == "listed" and aliases & names(target, json.loads(target["tags_json"]))
                      and position(target) and dist(position(r), position(target)) <= MAX_SEPARATION_M):
                    ref["listing"] = target["listing_url"]
                elif not (tags.get("sport") == "scuba_diving" or
                          # These independently named co-sunk civilian tugs are not aliases.
                          (cc, r["name"], oid) == ("MT", "Tug Boat 10", "node/4159831345")):
                    tally["unresolved_duplicate_link"] += 1
                    continue
                ref["publisherDuplicateOf"] = r["duplicate_of"]
            if not is_sub:
                # The CSV also publishes named nautical seamarks. A listing alone
                # does not make one a dive site. These two named public Maltese
                # dive tugs have a reviewed cross-reference to each other, not aliases.
                named_tugs = cc == "MT" and (r["name"], oid) in (
                    ("St. Michael", "node/13614878294"), ("Tug Boat 10", "node/4159831345"))
                dive_evidence = (oid in sub_by_osm or "guide" in ref or named_tugs or
                                 any("scuba_diving" in k or v == "scuba_diving" for k, v in tags.items()) or
                                 re.search(r"\b(?:scuba|diving|divers?|tauchplatz)\b", " ".join(
                                     tags.get(k, "") for k in ("description", "description:en", "website")), re.I))
                if not dive_evidence:
                    tally["no_dive_site_evidence"] += 1
                    continue
                ref.update(decision=r["status"], osmVersion=int(r["osm_version"]))
            qid = tags.get("wikidata") or (r.get("id","").removeprefix("wikidata_") if r.get("source") == "wikidata" else "")
            out.append({"name": r["name"], "coords": position(r), "cc": cc, "oid": oid, "qid": qid,
                        "names": aliases, "ref": ref, "types": r["types"] if is_sub else [r["kind"]]})
            tally["eligible"] += 1
    return reconcile(out, stats), stats


def reconcile(rows, stats):
    tally = stats["reconciliation"]
    groups = []
    for row in rows:
        shared = [g for g in groups if any((row["oid"] and r["oid"] == row["oid"]) or
                                            (row["qid"] and row["qid"] == r["qid"]) for r in g)]
        nearby = [g for g in groups if all(r["cc"] == row["cc"] and r["names"] & row["names"]
                  and not (r["qid"] and row["qid"] and row["qid"] != r["qid"])
                  and dist(r["coords"], row["coords"]) <= MAX_SEPARATION_M for r in g)]
        match = shared or nearby
        if len(match) > 1:
            raise ValueError(f"Ambiguous match requires identity review: {row['ref']['id']}")
        if match:
            tally["shared_identifier" if shared else "alias_and_proximity"] += 1
            match[0].append(row)
        else:
            groups.append([row])
    result = []
    for g in groups:
        # A conflicting same-name location in the same jurisdiction is not a
        # second dive. Withhold both unless a future review distinguishes them.
        conflict = any(other is not g and a["cc"] == b["cc"] and a["names"] & b["names"]
                       for other in groups for a in g for b in other)
        if conflict or any(dist(a["coords"], b["coords"]) > MAX_SEPARATION_M for a in g for b in g):
            tally["conflicting_groups_withheld"] += 1
            continue
        # Prefer the source's named wreck object over a general dive-spot or a directory
        # position. Never average; every resulting pair is verbatim from an input row.
        primary = min(g, key=lambda r: (r["ref"]["catalog"] != "scubaGuide",
                                        r["ref"].get("decision") == "duplicate", not r["oid"], r["ref"]["id"]))
        classification = next((r for r in g if r["ref"]["catalog"] == "submersion"), primary)
        result.append({"id": "osm:" + primary["oid"] if primary["oid"] else primary["ref"]["id"],
                       "name": primary["name"], "position": primary["coords"], "country": primary["cc"],
                       "positionSource": primary["ref"]["id"], "types": classification["types"],
                       "typeSource": classification["ref"]["id"], "sources": [r["ref"] for r in g]})
    return sorted(result, key=lambda r: r["id"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("open_json", type=Path)
    parser.add_argument("scuba_csv", type=Path)
    args = parser.parse_args()
    for path, digest in [(args.open_json, SUB), (args.scuba_csv, SG)]:
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            parser.error(f"{path.name}: release changed; review before publishing")
    sub = json.loads(args.open_json.read_bytes())
    with args.scuba_csv.open(encoding="utf-8-sig", newline="") as f:
        sg = list(csv.DictReader(line for line in f if not line.startswith("#")))
    sites, stats = catalogue(sub, sg)
    tiles = defaultdict(list)
    overview = {}
    for site in sites:
        x, y = site["position"]
        tiles[f"points/{math.floor((x+180)/5)}_{math.floor((y+90)/5)}"].append(site)
        cell = (math.floor((x+180)/15), math.floor((y+90)/15))
        # A real, guide-linked site is preferable to a centroid or an anonymous count.
        score = any("guide" in ref for ref in site["sources"])
        if cell not in overview or score > overview[cell][0]:
            overview[cell] = (score, site)
    for (x, y), (_, site) in sorted(overview.items()):
        tiles[f"overview/{x//4}_{y//4}"].append(site)
    for key, records in sorted(tiles.items()):
        dump(ROOT / f"{key}.json", records)
    for group in ("points", "overview"):
        for path in (ROOT / group).glob("*.json"):
            if f"{group}/{path.stem}" not in tiles:
                path.unlink()
    dump(ROOT / "index.json", {"tiles": sorted(tiles)})
    dump(ROOT / "wreck-dives.json", {"licence": "ODbL-1.0", "licenceUrl": "https://opendatacommons.org/licenses/odbl/1-0/",
         "attribution": "Submersion contributors and Submersion site research; Scuba Guide; © OpenStreetMap contributors; Wikidata (CC0)",
         "inputs": [{"publisher": "Submersion", "release": "2026.11.18", "url": SUB_URL, "sha256": SUB},
                    {"publisher": "Scuba Guide", "url": SG_URL, "sha256": SG}],
         "sourceLicences": {k:v for k,v in sub["metadata"]["sources"].items() if any(
             ref.get("lineage") == k for s in sites for ref in s["sources"])}, "sites": sites})
    stats["sites"] = len(sites)
    stats["representedInBoth"] = sum(len({ref["catalog"] for ref in s["sources"]}) == 2 for s in sites)
    dump(ROOT / "selection.json", stats)
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
