"""List publisher-linked reading for already published OSM wreck observations."""
import argparse
import csv
import hashlib
import json
import re
import runpy
from pathlib import Path
from urllib.parse import quote


HERE = Path(__file__).resolve().parent
B = runpy.run_path(str(HERE / "build-wreck-dives.py"))
RELEASE = B["ROOT"].parent / "v11-20261213" / "wrecks.json"
LANGUAGE = re.compile(r"[a-z]{2,12}(?:-[a-z0-9]{1,12})*")


def reading_links(tags):
    links = set()
    if re.fullmatch(r"Q[1-9]\d*",tags.get("wikidata","")):
        links.add("https://www.wikidata.org/wiki/"+tags["wikidata"])
    for key,value in tags.items():
        if key=="wikipedia":
            language,_,title = value.partition(":")
        elif key.startswith("wikipedia:"):
            language = key.removeprefix("wikipedia:")
            title = value.removeprefix(language+":")
        else:
            continue
        if LANGUAGE.fullmatch(language) and title.strip() and not re.search(r"[\x00-\x1f]",title):
            links.add(f"https://{language}.wikipedia.org/wiki/"+quote(title.strip().replace(" ","_"),safe=""))
    return sorted(links)


def references(guide,release):
    public = {s["positionSource"] for s in release["sites"] if "position" in s and
              any(r["lineage"]=="osm" and r.get("id")==s["positionSource"] and r["catalog"]=="scubaGuide"
                  for r in s["sources"])}
    records = {}
    for r in guide:
        key = r["osm_type"]+"/"+r["osm_id"]
        if key not in public:
            continue
        if key in records:
            raise ValueError("Duplicate published source identity")
        links = reading_links(json.loads(r["tags_json"]))
        if links:
            records[key] = links
    return dict(sorted(records.items()))


def review(snapshot):
    data = RELEASE.read_bytes().replace(b"\r\n",b"\n")
    if hashlib.sha256(data).hexdigest()!=B["RELEASED_CATALOGUE"]:
        raise ValueError("Not the released public catalogue")
    if hashlib.sha256(snapshot.read_bytes()).hexdigest()!=B["SG"]:
        raise ValueError("Unexpected Scuba Guide snapshot")
    with snapshot.open(encoding="utf-8-sig",newline="") as src:
        links = references(csv.DictReader(line for line in src if not line.startswith("#")),json.loads(data))
    return {"attribution":"Source links: Scuba Guide / OpenStreetMap contributors (ODbL). No article text or positions.",
            "guideSha256":B["SG"],"publishedCatalogueSha256":B["RELEASED_CATALOGUE"],"readingLinks":links}


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot",type=Path)
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    result = review(args.snapshot)
    with args.output.open("x",encoding="utf-8",newline="\n") as out:
        out.write(json.dumps(result,ensure_ascii=False,separators=(",",":"))+"\n")
    print(len(result["readingLinks"]),"published objects with optional reading links")
