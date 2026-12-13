"""Reconcile the pinned open catalogue against UKHO's original register.

The archive is processed in memory. Emit only evidence for accepted points and
aggregate decisions. Never export the register's coordinates or survey narratives.
"""
import argparse
import csv
import hashlib
import io
import json
import re
import runpy
import zipfile
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path
from urllib.request import Request, urlopen

B = runpy.run_path(str(Path(__file__).with_name("build-wreck-dives.py")))
ITEM = "https://datahub.admiralty.co.uk/portal/sharing/rest/content/items/60c0908526b844a68494c038a457e1a7"
DIGEST = "9d02a418f08582dbd9eabd0b8821ec8a877649dfeb9c8a93f514491a01fa04cf"
COMPARISON = "c97dd211cd60cd7ccc5a5e92b8f8c20e479a7f0ef0d17c2c757d1ef1cd096bf2"
SENSORS = {"acoustic sensor","diver sighting","video sensor"}
DETECTION = {"found by multi-beam","found by side scan sonar","found by echo-sounder","found by diver"}
CARGO = set("coal|grain|timber|iron ore|cement|slate|wheat|salt|bricks|ballast|in ballast|ballast only|barley|"
            "oats|flour|stone|wood|lumber|rice|sugar|sand|clay|maize|empty|ore|minerals|fish|foodstuffs: solid|"
            "coke|construction materials|wood: unprocessed and products|clay products|metal: concentrate and products|"
            "ferrous elements and ores: unrefined and refined|natural fibres and materials in general: unprocessed and products".split("|"))
UNRESOLVED = re.compile(r"\b(?:ux[ob]|ammun\w*|muniti\w*|explosives?|ordnance|armament|weapons?|warheads?|"
                        r"depth charges?|minefield|dump(?:ing)? ground|unexploded|toxic|radioactive|chemical|"
                        r"military (?:base|facility)|pipeline|cables?|firing range|"
                        r"(?:cargo|carrying|loaded with) (?:bombs?|shells?|mines?|torpedoes)|bombs|torpedoes|"
                        r"not (?:located|found|detected|a wreck)|disproved|(?:wreck|hull) (?:has been |was )?(?:removed|raised)|"
                        r"reported area|search area|centre of (?:an? |the )?area|centroid)\b",re.I)


def degrees(value):
    match = re.fullmatch(r"(\d+) (\d+(?:\.\d+)?) ([NSEW])",value.strip())
    if not match or float(match[2]) >= 60:
        raise ValueError("Invalid register coordinate encoding")
    return (int(match[1])+float(match[2])/60)*(-1 if match[3] in "SW" else 1)


def reviewed_survey(r):
    history = r["surveying_details"]
    failed = list(re.finditer(r"\bnot (?:located|found|detected)\b",history,re.I))
    year = r.get("last_detection_year","")[:4]
    if not failed or not re.fullmatch(r"20\d{2}",year) or r["last_sensor"] not in SENSORS:
        return history,False
    after = history[failed[-1].end():]
    dates = re.compile(r"(?<![\d.])([0-3]?\d)\.([01]?\d)\.(\d{4}|\d{2})(?![\d.])")
    def calendar(m):
        y = int(m[3])
        if y<100:
            y += 2000 if y<=26 else 1900  # October 2026 archive
        try:
            return date(y,int(m[2]),int(m[1]))
        except ValueError:
            return None
    before = [d for m in dates.finditer(history[:failed[-1].start()]) if (d:=calendar(m))]
    for m in dates.finditer(after):
        d = calendar(m)
        if not before or not d or str(d.year)!=year or max(before)>=d:
            continue
        observation = after[m.end():]
        located = re.search(r"\b(?:(?:wreck|wk) located|bow of (?:wreck|wk) lies)\b",observation,re.I)
        measured = (re.search(r"\b(?:exam['’]?d|examined)\b",after[max(0,m.start()-30):m.end()],re.I)
                    and all(re.search(rf"\b{k}[\s:]+\d",observation,re.I) for k in ("length","width")))
        if located or measured:
            # Only retire earlier negative searches, not earlier hazard or
            # publisher notices or a subsequent withdrawal of the location.
            return re.sub(r"\bnot (?:located|found|detected)\b","earlier search",history[:failed[-1].end()],flags=re.I)+after,True
    return history,False


def evaluate(catalog, matches):
    # The archive contains a few duplicate keys. Resolve only by matching the
    # original vessel identity and site semantics, not by proximity.
    year = re.search(r"\blost (\d{4})\b",catalog.get("description",""),re.I)
    vessel = catalog.get("description","").split(",")[0].strip().casefold()
    matches = [r for r in matches if r["name"].strip().casefold()==catalog["name"].strip().casefold()
               and vessel and r["type"].strip().casefold()==vessel and (not year or r["date_sunk"][:4]==year[1])]
    if len(matches)!=1:
        return "identity needs review",None
    r, = matches
    if (r["water_level_effect"]!="always under water/submerged" or r["limits"].strip() or
        re.search(r"\s&\s|\b(?:multiple wrecks|wreck group)\b",r["name"],re.I) or
        r["obstruction_category"] or r["status"].casefold() not in {"","live","historic","not fully surveyed"} or
        r["wreck_category"] not in {"dangerous wreck","non-dangerous wreck","distributed remains of wreck"}):
        return "not a qualifying individual hull point",None
    sensor = next((r[f] for f in ("last_sensor","original_sensor") if r[f] in SENSORS),None)
    measured = next((v.strip() for v in r["depth_method"].split(",") if v.strip() in DETECTION),None)
    if not (sensor or measured):
        return "no direct hull detection in structured fields",None
    survey,redetected = reviewed_survey(r)
    notes = " ".join([survey,*(r[k] for k in ("cargo","type","circumstances_of_loss","general_comments","markers"))])
    # A cable can be a unit of distance or part of the wreck's own anchors.
    # Strip only those phrases; another infrastructure reference still counts.
    notes = re.sub(r"\b\d+(?:[.,]\d+)? cables? (?=[NESW]{1,3} of\b)|\banchors?,? with cable\b", " ",notes,flags=re.I)
    identification = notes+" "+r["name"]
    if (UNRESOLVED.search(notes) or B["WITHHOLDING"].search(identification) or B["SENSITIVE"].search(notes)
            or B["UNCERTAIN"].search(identification) or re.search(r"\b(?:withheld|redacted|suppressed|not for publication)\b",identification,re.I)):
        return "survey narrative needs individual review",None
    cargo = {s.strip() for s in r["cargo"].casefold().split(",")} - {""}
    fishing = (r["type"].casefold() in {"fishing vessel","trawler","stern trawler","beam trawler"} and
               re.search(r"\b(?:fishing (?:grounds|trip|gear|nets?)|while fishing|catch of|trawling|fish hold)\b",notes,re.I))
    passenger = re.search(r"\b(?:on (?:a |her )?passenger (?:voyage|service)|carrying \d+ passengers)\b",
                          r["circumstances_of_loss"],re.I)
    # A positively identified, measured fishing hull need not have a cargo
    # manifest. Require evidence in the primary survey, not just its class.
    measured_fishing_hull = (r["type"] in {"fishing vessel","trawler","beam trawler","stern trawler"}
                             and r["last_sensor"] in SENSORS and measured
                             and all(re.fullmatch(r"\d+(?:\.\d+)?",r.get(k,"")) and float(r[k])>0
                                     for k in ("sonar_length","sonar_width"))
                             and re.search(r"\b(?:identified as|identification confirmed|positively identified)\b",
                                           r["surveying_details"],re.I))
    if not (cargo and cargo<=CARGO or not cargo and (fishing or passenger or measured_fishing_hull)):
        return "cargo or site context needs review",None
    if B["NONWRECK"].fullmatch(r["type"]) or not r["type"]:
        return "vessel identity not established",None
    if not r["position_method"].strip() or r["horizontal_datum"]!="WGD 2" or not r["surveying_details"].strip():
        return "observed hull; source fix needs review",None
    if not r["longitude"].endswith((" E"," W")) or not r["latitude"].endswith((" N"," S")):
        return "observed hull; source fix needs review",None
    coords = [degrees(r["longitude"]),degrees(r["latitude"])]
    if any(abs(x-float(catalog[k]))>0.00000051 for x,k in zip(coords,("lon","lat"))):
        return "catalogue and observed position disagree",None
    result = {"surveyEvidence":sensor or measured,"vesselType":r["type"],"positionMethod":r["position_method"]}
    if measured: result["hullDetection"] = measured
    if redetected: result["redetectedAfterSearch"] = True
    if cargo: result["recordedCargo"] = r["cargo"]
    if re.search(r"\b(?:possibly|probably|presumed|identity (?:unknown|uncertain|unconfirmed))\b",identification,re.I):
        result["uncertainIdentification"] = True
    return "matched observed hull", result


def reconcile(snapshot, previously_lost):
    if hashlib.sha256(snapshot).hexdigest()!=B["SUB"]:
        raise ValueError("Unexpected Submersion snapshot")
    records = {r["id"]:r for r in json.loads(snapshot)["sites"] if r["source"]=="ukho" and "wreck" in r.get("types",[])}
    with urlopen(Request(ITEM+"/data",headers={"User-Agent":"DiveAtlas/1.1 public wreck register review"}),timeout=120) as resp:
        data = resp.read()
    if hashlib.sha256(data).hexdigest()!=DIGEST:
        raise ValueError("UKHO archive changed; review the new release")
    grouped = defaultdict(list)
    with zipfile.ZipFile(io.BytesIO(data)) as archive, archive.open("Wrecks.txt") as f:
        csv.field_size_limit(2**30)
        reader = csv.DictReader(io.TextIOWrapper(f,encoding="utf-8-sig",newline=""),delimiter="\t")
        for r in reader:
            key = "ukho_"+r["wreck_id"]
            if key in records: grouped[key].append(r)
    admitted,counts,prior = {},Counter(),Counter()
    for key,catalog in records.items():
        decision,ref = evaluate(catalog,grouped[key])
        counts[decision]+=1
        if key in previously_lost: prior[decision]+=1
        if ref:
            admitted[key]=ref
    if sum(prior.values()) != len(previously_lost):
        raise ValueError("Unaccounted former UKHO record")
    return {"licence":"OGL-UK-3.0","attribution":"Contains UK Hydrographic Office information licensed under the Open Government Licence v3.0.",
            "source":ITEM,"archiveSha256":DIGEST,"submersionSha256":B["SUB"],
            "comparisonEdition":COMPARISON,"formerRegisterPinDecisions":dict(sorted(prior.items())),
            "allRegisterDecisions":dict(sorted(counts.items())),"records":dict(sorted(admitted.items()))}


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot",type=Path)
    parser.add_argument("initial_candidate",type=Path,help="Initial PR #61 candidate wrecks.json, before this review")
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    baseline = args.initial_candidate.read_bytes().replace(b"\r\n",b"\n")
    digest = hashlib.sha256(baseline).hexdigest()
    if digest!=COMPARISON:
        parser.error("Use the unrevised v7 catalogue at e673b628ae050e2b382eca9e1d0317cd62b651a3")
    old = {s["id"] for s in json.loads((B["ROOT"]/"wrecks.json").read_bytes())["sites"] if s.get("position")}
    current = {s["id"] for s in json.loads(baseline)["sites"] if s.get("position")}
    prior = {k for k in old-current if k.startswith("ukho_")}
    result = reconcile(args.snapshot.read_bytes(),prior)
    with args.output.open("x",encoding="utf-8",newline="\n") as out:
        out.write(json.dumps(result,ensure_ascii=False,separators=(",",":"))+"\n")
    print(result["allRegisterDecisions"],result["formerRegisterPinDecisions"])
