"""Build the immutable NOAA SST normals edition from NCEI accession 0282469."""
import calendar
import gzip
import hashlib
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

import h5py
import numpy as np


source, output = map(Path, sys.argv[1:])


def normals(period, digest, count):
    path = source / f"1991-2020-SST_Normals-{period}_mean-std.nc"
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError(f"{path}: expected NOAA accession 0282469 version 1.1")
    dataset = h5py.File(path, "r")
    np.testing.assert_array_equal(dataset["time"][:], np.arange(1, count + 1))
    np.testing.assert_array_equal(dataset["lat"][:], np.arange(-89.875, 90, .25))
    np.testing.assert_array_equal(dataset["lon"][:], np.arange(.125, 360, .25))
    return dataset


def tenths(series, mask):
    np.testing.assert_array_equal(series == fill, np.broadcast_to(mask, series.shape))
    if not np.all(mask | ((series > -5) & (series < 45))):
        raise ValueError("Invalid temperature")
    return np.where(mask, -9999, np.rint(series * 10)).astype("<i2")


def save(name, array):
    packed = gzip.compress(array.tobytes(), compresslevel=6, mtime=0)
    (output / name).write_bytes(packed)
    print(name, len(packed), flush=True)


monthly = normals("Monthly", "242fcc9e45c92c0c0073c3610ce0c15aeb4d9f0263b9079e7bf24ddcf4407129", 12)
daily = normals("Daily", "69baaa401dd7ca695bd42fad14d5c467bd8a4b550a92aaa8ff4a8a4dffc1ff35", 366)
fill = monthly["norm"].attrs["_FillValue"][0]
mask = monthly["norm"][0] == fill
output.mkdir(parents=True, exist_ok=False)
start = 0
for month in range(1, 13):
    end = start + calendar.monthrange(2000, month)[1]
    mean = tenths(monthly["norm"][month - 1], mask)
    days = tenths(daily["norm"][start:end], mask)
    # Per-cell day-to-day changes compress well and reconstruct every
    # published daily value to the same precision as the monthly grid.
    delta = np.diff(days, axis=0, prepend=mean[None]).astype("i1")
    np.testing.assert_array_equal(mean + delta.cumsum(axis=0, dtype="<i2"), days)
    save(f"{month}.gz", mean)
    save(f"{month}-days.gz", delta.transpose(1, 2, 0))
    start = end

palette = ET.parse(source / "GHRSST_Sea_Surface_Temperature.xml")
entries = palette.findall('.//ColorMap[@units="°C"]/Entries/ColorMapEntry[@transparent="false"]')
rows = []
for entry in entries:
    lo, hi = entry.attrib["value"][1:-1].split(",")
    rgb = [int(channel) for channel in entry.attrib["rgb"].split(",")]
    rows.append([None if lo == "-INF" else float(lo), *rgb])
if len(rows) != 215 or rows[1][0] != 0 or rows[-1][0] != 32 or hi != "+INF":
    raise ValueError("Unexpected GIBS palette")
(output / "colours.json").write_text(json.dumps(rows, separators=(",", ":")) + "\n", encoding="ascii")
