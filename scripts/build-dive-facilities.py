"""Rebuild v1 from Scuba Guide's published ODbL CSV (path in argv[1])."""
import csv
import hashlib
import json
import math
import re
import sys
from collections import defaultdict
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1] / "chart/dive-facilities/v1-20261212"
SHA256 = "5399813a7b88f4503eea2954c54324d476c3db9c6c42fdac6ca91a996dca4021"
# Reviewed physical entry objects. An entry method on a reef or wreck describes
# how to reach the *site*; it does not locate the entry or the boat departure.
ENTRIES = {
    "node/384934491": "Cliff entry/exit ladder",
    "node/663869711": "Cliff entry/exit ladder",
    "node/306105649": "Beach entry",
    "node/613742457": "Entry 1, via steps",
    "node/613753248": "Entry 2, over stones",
    **dict.fromkeys(("node/838074735", "node/7902532875", "node/7902532876",
                     "node/7902532882"), "Numbered shore entry at Boschmolenplas"),
    "way/265359572": "Metal steps for diver access",
    **dict.fromkeys((f"way/{i}" for i in range(1531265019, 1531265024)),
                    "Floating pier for diver access"),
}
SERVICES = {
    "Equipment rental": ("rental",), "Training": ("courses", "education"),
    "Guided dives": ("guided_tours",), "Air fills": ("air_fill", "air_filling", "airfill"),
    "Nitrox fills": ("nitrox_filling",), "Oxygen fills": ("oxygen_filling",),
    "Trimix fills": ("trimix_filling",), "Equipment servicing": ("equipment_service",),
    "Equipment repairs": ("repair",), "Equipment sales": ("sales",),
    "Boat dives": ("boatdives",), "Shore dives": ("shore_dives",),
}
DETAILS = {
    "operator": "Operator", "opening_hours": "Listed hours", "access": "Access",
    "access:conditional": "Access conditions", "fee": "Fee", "wheelchair": "Wheelchair access",
    "bicycle": "Bicycles", "motor_vehicle": "Motor vehicles", "horse": "Horses",
    "fishing": "Fishing", "mooring": "Mooring", "scuba_diving:dangers": "Recorded hazards",
    "scuba_diving:organization": "Listed affiliation", "scuba_diving:organisation": "Listed affiliation",
    "scuba_diving:spoken_languages": "Listed languages", "scuba_diving:payment": "Payment",
}


def website(value):
    if re.fullmatch(r"(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(?:/[^ ;]*)?", value):
        value = "https://" + value
    parsed = urlsplit(value)
    if (parsed.scheme in ("https", "http") and parsed.hostname and "." in parsed.hostname
            and not parsed.username and not re.search(r"[\s;\\]", value)):
        return value


def osm_records(csv_path):
    if hashlib.sha256(csv_path.read_bytes()).hexdigest() != SHA256:
        raise ValueError("Different source snapshot: review tags and publish a new version")
    with csv_path.open(encoding="utf-8-sig", newline="") as stream:
        next(stream)  # Licence notice before CSV header
        for row in csv.DictReader(stream):
            tags = json.loads(row["tags_json"])
            oid = f'{row["osm_type"]}/{row["osm_id"]}'
            if tags.get("amenity") == "dive_centre":
                kind = "centre"
            elif oid in ENTRIES and tags.get("sport") == "scuba_diving":
                kind = "shore"
            else:
                continue
            details = {label: tags[k] for k, label in DETAILS.items() if k in tags}
            record = {"kind": kind, "name": tags.get("name") or tags.get("name:en") or "Unnamed dive centre",
                      "position": [float(row["lon"]), float(row["lat"])],
                      "source": "OpenStreetMap", "url": row["osm_url"], "details": details}
            urls = (v.strip() for key in ("operator:website", "website", "contact:website", "url")
                    for v in tags.get(key, "").split(";"))
            if link := next(filter(None, map(website, urls)), None):
                record["website"] = link
            if kind == "centre":
                services = [label for label, keys in SERVICES.items()
                            if any(tags.get(f"scuba_diving:{k}") == "yes" for k in keys)]
                if services:
                    details["Tagged services"] = ", ".join(services)
            else:
                details["Entry"] = ENTRIES[oid]
            yield record


def build(path):
    tiles = defaultdict(lambda: defaultdict(list))
    records = [*osm_records(path), *json.loads((ROOT / "cape-peninsula.json").read_text(encoding="utf-8"))]
    for r in records:
        x, y = r["position"]
        key = f"{math.floor((x+180)/2)}_{math.floor((y+90)/2)}"
        tiles["centres" if r["kind"] == "centre" else "access"][key].append(r)
    for layer, groups in tiles.items():
        folder = ROOT / layer
        folder.mkdir(exist_ok=True)
        for key, rows in groups.items():
            dump(folder / f"{key}.json", sorted(rows, key=lambda r: r["url"]))
        dump(folder / "index.json", sorted(groups))
        print(f"{layer}: {sum(map(len, groups.values()))} records in {len(groups)} tiles")


def dump(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
