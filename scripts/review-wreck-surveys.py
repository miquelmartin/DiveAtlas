"""Export nonspatial corroboration for the pinned Submersion register points."""
import argparse
import hashlib
import json
import runpy
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

SOURCE = "https://ows.emodnet-humanactivities.eu/wfs"
METADATA = "https://emodnet.ec.europa.eu/geonetwork/srv/api/records/108ef240-fa6e-4b83-8569-09b509e2959d"
SUB = "42ae18be44c4fd64e4dbcb675eaaf399b733a5ddea1fecd235783b4a667f19d7"
B = runpy.run_path(str(Path(__file__).with_name("build-wreck-dives.py")))
SENSORS = {"acoustic sensor","diver sighting","video sensor"}


def corroborate(features, accepted, fields):
    results,seen,ambiguous = {},set(),set()
    for feature in features:
        r = feature["properties"]
        if feature.get("geometry") is not None or set(r)!=set(fields):
            raise ValueError("Expected only the requested nonspatial fields")
        key = "ukho_"+r["wreck_id"]
        if key not in accepted:
            continue
        if key in seen:
            ambiguous.add(key)
        seen.add(key)
        primary = accepted[key]
        if any((r[field] or "").strip().casefold()!=primary[attr].strip().casefold()
               for field,attr in (("position_m","positionMethod"),("type","vesselType"))):
            continue
        sensor = next((v for v in (r["last_senso"],r["original_s"]) if v in SENSORS),None)
        if sensor:
            results[key] = dict(surveyEvidence=sensor,positionMethod=r["position_m"],vesselType=r["type"])
    return {k:v for k,v in results.items() if k not in ambiguous}


def review(snapshot, primary):
    data = snapshot.read_bytes()
    if hashlib.sha256(data).hexdigest() != SUB:
        raise ValueError("Unexpected Submersion snapshot")
    candidates = {r["id"]:r for r in json.loads(data)["sites"] if r["source"] == "ukho" and "wreck" in r["types"]}
    evidence = json.loads(primary.read_bytes())
    if not isinstance(evidence.get("records"),dict):
        raise ValueError("Corroboration requires a reviewed primary record projection, not aggregate decisions")
    if evidence["submersionSha256"]!=SUB or not evidence["records"].keys() <= candidates.keys():
        raise ValueError("Primary survey evidence does not match the catalogue")
    # This derivative can describe a published observation, never authorize one.
    released = (B["ROOT"].parent/"v11-20261213"/"wrecks.json").read_bytes().replace(b"\r\n",b"\n")
    if hashlib.sha256(released).hexdigest()!=B["RELEASED_CATALOGUE"]:
        raise ValueError("Not the released public catalogue")
    public = {ref["id"] for site in json.loads(released)["sites"] if "position" in site for ref in site["sources"]
              if ref["lineage"]=="ukho" and "id" in ref}
    accepted = evidence["records"]
    if not accepted.keys() <= public:
        raise ValueError("Corroboration cannot export unpublished source identities")
    fields = ("wreck_id","type","original_s","last_senso","position_m")
    values = lambda seq: "(" + ",".join(repr(x) for x in seq) + ")"
    base = ["wreck_cate IN ('Dangerous wreck','Non-dangerous wreck')",
            "status IN ('Live','historic','n/a')", "water_leve = 'always under water/submerged'",
            f"(last_senso IN {values(sorted(SENSORS))} OR original_s IN {values(sorted(SENSORS))})"]
    query = urlencode(dict(service="WFS",version="2.0.0",request="GetFeature",typeNames="emodnet:wwshipwrecks",
                           propertyName=",".join(fields),outputFormat="application/json",count=30000,CQL_FILTER=" AND ".join(base)))
    with urlopen(Request(SOURCE+"?"+query,headers={"User-Agent":"DiveAtlas/1.1 source review"}),timeout=120) as resp:
        response = json.load(resp)
    if response["numberMatched"] != len(response["features"]):
        raise ValueError("Incomplete survey attribute response")
    kept = corroborate(response["features"],accepted,fields)
    if not kept:
        raise ValueError("No matching observations")
    return {"licence":"CC-BY-4.0","attribution":"EMODnet Human Activities / AND-International; UK Hydrographic Office",
            "source":METADATA,"submersionSha256":SUB,"primaryArchiveSha256":evidence["archiveSha256"],"records":dict(sorted(kept.items()))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot",type=Path)
    parser.add_argument("primary",type=Path,help="Nonspatial evidence from the primary register reconciliation")
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    result = review(args.snapshot,args.primary)
    with args.output.open("x",encoding="utf-8",newline="\n") as out:
        out.write(json.dumps(result,ensure_ascii=False,separators=(",",":"))+"\n")
    print(len(result["records"]), "corroborated surveys")
