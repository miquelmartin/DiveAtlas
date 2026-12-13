"""Export nonspatial corroboration for the pinned Submersion register points."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

SOURCE = "https://ows.emodnet-humanactivities.eu/wfs"
METADATA = "https://emodnet.ec.europa.eu/geonetwork/srv/api/records/108ef240-fa6e-4b83-8569-09b509e2959d"
SUB = "42ae18be44c4fd64e4dbcb675eaaf399b733a5ddea1fecd235783b4a667f19d7"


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
    # This derivative can corroborate an accepted observation, never authorize one.
    accepted = evidence["records"]
    sensors = ("acoustic sensor","diver sighting","video sensor")
    fields = ("wreck_id","date_sunk","type","original_s","last_senso","position_m")
    values = lambda seq: "(" + ",".join(repr(x) for x in seq) + ")"
    base = ["wreck_cate IN ('Dangerous wreck','Non-dangerous wreck')",
            "status IN ('Live','historic','n/a')", "water_leve = 'always under water/submerged'",
            f"(last_senso IN {values(sensors)} OR original_s IN {values(sensors)})"]
    notes = "strConcat(general_co,strConcat(surveying_,markers))"
    exclusions = ("ordnance","uxo","unexploded","munition","explosive","depth charge","missile","warhead","shells",
                  "weapons","torpedoes","torpedos","bombs","minefield","mine dump","chemical","radioactive",
                  "pipeline","submarine cable","firing range","naval base","withheld","redacted","suppressed",
                  "not published","wreck removed","wreck not found","disproved","position doubtful","centroid")
    def request_rows(i):
        query = urlencode(dict(service="WFS",version="2.0.0",request="GetFeature",typeNames="emodnet:wwshipwrecks",
                               propertyName=",".join(fields),outputFormat="application/json",count=30000,
                               CQL_FILTER=" AND ".join([*base,*(f"{notes} NOT ILIKE '%{s}%'" for s in exclusions[i:i+8]),
                                                       *(f"circumstan NOT ILIKE '%{s}%'" for s in ("withheld","redacted","suppressed","not published"))])))
        with urlopen(Request(SOURCE+"?"+query,headers={"User-Agent":"DiveAtlas/1.1 source review"}),timeout=120) as resp:
            response = json.load(resp)
        if response["numberMatched"] != len(response["features"]):
            raise ValueError("Incomplete survey attribute response")
        rows = {}
        for feature in response["features"]:
            r = feature["properties"]
            if feature.get("geometry") is not None or set(r) != set(fields):
                raise ValueError("Expected only the requested nonspatial fields")
            key = "ukho_"+r["wreck_id"]
            if key not in accepted or not r["position_m"] or r["position_m"] == "n/a":
                continue
            desc = candidates[key].get("description","")
            match = re.search(r"\blost (\d{4})\b",desc,re.I)
            if not match or not re.fullmatch(match[1]+r"(?:\d{4})?",r["date_sunk"] or ""):
                continue
            if not r["type"] or r["type"].casefold() != desc.split(",")[0].casefold():
                continue
            if key in rows:
                raise ValueError("Duplicate register identity")
            rows[key] = dict(surveyEvidence=next(v for v in (r["last_senso"],r["original_s"]) if v in sensors),
                             positionMethod=r["position_m"],vesselType=r["type"])
        return rows
    kept = request_rows(0)
    for i in range(8,len(exclusions),8):
        rows = request_rows(i)
        kept = {k:v for k,v in kept.items() if rows.get(k)==v}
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
