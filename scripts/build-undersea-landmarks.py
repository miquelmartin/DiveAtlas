"""Refresh the public label snapshot (Python 3 + Shapely 2; no app credentials)."""

import json
import math
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

from shapely.geometry import LineString, Point, Polygon

SERVICE = "https://services2.arcgis.com/C8EMgrsFcRFL6LrL/arcgis/rest/services/Undersea_Features/FeatureServer"
OUTPUT = Path(__file__).resolve().parents[1] / "chart" / "undersea-landmarks.json"


def query(layer, **params):
    url = f"{SERVICE}/{layer}/query?{urlencode(params)}"
    with urlopen(url, timeout=90) as response:
        body = json.load(response)
    if "error" in body:
        raise ValueError(body["error"])
    return body


def unwrap(coords, start=None):
    points = []
    for x, y in coords:
        if start is not None:
            x += 360 * round((start - x) / 360)
        points.append((x, y))
        start = x
    return points


def km(a, b):
    lon, lat = map(math.radians, a)
    x, y = map(math.radians, b)
    h = math.sin((lat-y)/2)**2 + math.cos(lat)*math.cos(y)*math.sin((lon-x)/2)**2
    return 12742 * math.asin(min(1, math.sqrt(h)))


def label_position(geometry):
    kind, parts = geometry["type"], geometry["coordinates"]
    if kind == "Point":
        return Point(parts), 0
    if kind == "MultiPoint":
        return Point(parts[0]), 0  # An actual supplied point, not their average.
    if kind in ("LineString", "MultiLineString"):
        paths = [unwrap(path) for path in ([parts] if kind == "LineString" else parts)]
        length, path = max((sum(km(a, b) for a, b in zip(p, p[1:])), p) for p in paths)
        return LineString(path).interpolate(0.5, normalized=True), length
    if kind in ("Polygon", "MultiPolygon"):
        polygons = []
        for rings in ([parts] if kind == "Polygon" else parts):
            shell = unwrap(rings[0])
            polygons.append(Polygon(shell, [unwrap(r, shell[0][0]) for r in rings[1:]]))
        poly = max(polygons, key=lambda p: p.area * math.cos(math.radians(p.centroid.y)))
        return poly.representative_point(), 0  # Within the surface, even for concave shapes.
    raise ValueError(f"Unexpected Gazetteer geometry {kind}")


def min_zoom(category, length):
    if category in ("Trench", "Ridge", "Ridges", "Rise"):
        return 0 if length >= 1000 else 2 if length >= 400 else 4
    if category in ("Basin", "Trough", "Plateau", "Abyssal Plain", "Seamount Chain"):
        return 4
    if category in ("Seamount", "Seamounts", "Canyon", "Canyons", "Guyot", "Deep"):
        return 6
    return 7


def main():
    records = {}
    for layer in range(3):
        ids = sorted(query(layer, where="1=1", returnIdsOnly="true", f="json")["objectIds"])
        for offset in range(0, len(ids), 200):
            batch = ids[offset:offset+200]
            rows = query(layer, objectIds=",".join(map(str, batch)), outSR=4326,
                         outFields="NAME,TYPE,FEATURE_ID,OBJECTID", f="geojson")["features"]
            if {r["properties"]["OBJECTID"] for r in rows} != set(batch):
                raise ValueError("Incomplete Gazetteer batch; refusing partial snapshot")
            for row in rows:
                p = row["properties"]
                fid, name, category = p["FEATURE_ID"], p["NAME"], p["TYPE"]
                # Some IDs occur in several layers. Prefer a supplied point to a
                # derived position, then a point on the line to one in the area.
                if fid in records:
                    continue
                point, length = label_position(row["geometry"])
                xy = [(point.x + 180) % 360 - 180, point.y]
                if not name or not all(math.isfinite(v) for v in xy):
                    raise ValueError(f"Invalid Gazetteer feature {fid}")
                # The official map's label expression joins NAME + TYPE (except UNKNOWN).
                label = name if category == "UNKNOWN" else f"{name} {category}"
                props = {"name": label, "z": min_zoom(category, length)}
                if props["z"] <= 2:
                    # In a crowded ocean basin, keep long trenches before adjacent ridges.
                    props["rank"] = props["z"] + (0 if category == "Trench" else 0.5) + round(100/(length+1), 3)
                shape = {"type": "Point", "coordinates": [round(v, 6) for v in xy]}
                records[fid] = {"type": "Feature", "id": fid, "properties": props, "geometry": shape}
    collection = {"type": "FeatureCollection", "attribution": "IHO-IOC GEBCO Gazetteer of Undersea Feature Names, www.gebco.net"}
    header = json.dumps(collection, ensure_ascii=False)[:-1]
    lines = [json.dumps(records[i], ensure_ascii=False, separators=(",", ":"), allow_nan=False)
             for i in sorted(records)]
    OUTPUT.write_bytes((header + ',"features":[\n' + ",\n".join(lines) + "\n]}\n").encode())
    print(f"{len(lines)} label positions, {OUTPUT.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
