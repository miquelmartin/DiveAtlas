"""Select regional mountain labels from the GeoNames worldwide gazetteer (CC BY 4.0)."""

import argparse
from collections import defaultdict
from hashlib import file_digest
import json
from math import asinh, pi, radians, tan
from pathlib import Path
from zipfile import ZipFile


def recorded_index(cells, span):
    # Rows descend by height. A DEM estimate can win a label but not a record.
    maxima = {}
    for key, rows in sorted(cells.items()):
        for row in rows:
            if len(row) == 5:
                maxima[key] = row[:4]
                break
    return dict(span=span, maxima=maxima)


def summits(rows):
    best = {}
    for row in rows:
        if b"\tT\t" not in row:
            continue
        fields = row.decode("utf-8").split("\t")
        if fields[7] not in {"MT", "PK", "VLC"}:
            continue
        name = fields[1].strip()
        lat, lon = float(fields[4]), float(fields[5])
        height = int(fields[15] or fields[16] or 0)
        if not name or abs(lat) > 85.05113 or not 400 <= height <= 9000:
            continue
        # At z9 one z11 cell is 128 CSS pixels. Keep the highest candidate
        # in each cell, breaking height ties by stable GeoNames identifier.
        x = int((lon+180)/360*2048) % 2048
        y = int((1-asinh(tan(radians(lat)))/pi)*1024)
        candidate = (height, -int(fields[0]), lon, lat, name, not fields[15])
        best[x, y] = max(best.get((x, y), ()), candidate)

    # Each coarser cell inherits one winner, so labels accumulate with zoom.
    levels = {}
    for zoom in range(9, 5, -1):
        parents = {}
        for (x, y), peak in best.items():
            levels[peak] = zoom
            key = x//2, y//2
            parents[key] = max(parents.get(key, ()), peak)
        best = parents
    return levels


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    with ZipFile(args.archive) as archive, archive.open("allCountries.txt") as rows:
        peaks = summits(rows)
    span = 10
    cells = defaultdict(list)
    for (height, _, lon, lat, name, estimate), zoom in sorted(peaks.items(), reverse=True):
        x, y = int((lon+180)//span) % 36, int((lat+90)//span)
        label = [lon, lat, name, height, zoom]
        if estimate:
            label.append(1)
        cells[f"{x}_{y}"].append(label)
    with args.archive.open("rb") as source:
        index = dict(source="GeoNames https://download.geonames.org/export/dump/allCountries.zip",
                     licence="CC BY 4.0 https://creativecommons.org/licenses/by/4.0/",
                     sha256=file_digest(source, "sha256").hexdigest(),
                     peaks=len(peaks), span=span, cells=sorted(cells))
    args.output.mkdir()
    for key, data in {**cells, "index": index, "recorded": recorded_index(cells, span)}.items():
        text = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        (args.output / f"{key}.json").write_text(text+"\n", encoding="utf-8", newline="\n")
    print(f"{len(peaks)} summit labels in {len(cells)} cells")


if __name__ == "__main__":
    main()
