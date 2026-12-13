"""Reconcile the pinned open catalogue against UKHO's original register.

The archive is processed in memory. The standalone command exports only counts.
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
UNRESOLVED = re.compile(r"\b(?:not (?:located|found|detected|a wreck)|disproved|(?:wreck|hull) (?:has been |was )?(?:removed|raised)|"
                        r"reported area|search area|centre of (?:an? |the )?area|centroid)\b",re.I)

def site_notices(r):
    history = "\n".join((r["surveying_details"],r["general_comments"],r["markers"]))
    notices = set()
    if B["WITHHOLDING"].search(history+"\n"+r["circumstances_of_loss"]):
        notices.add("publisher position withholding")
    # These are observations at the site, not descriptions of the voyage.
    # Geological shell and a hull's shell plating are not ammunition.
    sediment = r"(?:sand|mud|gravel|chalk|rock|clay|shingle|silt|pebbles?|stones?)"
    neutral = rf"\b(?:broken|sea|marine) shells?\b|\bshell (?:plating|plates?|expansion|grit)\b|" \
              rf"\b{sediment}[\s,/&+-]+(?:(?:and|with|some|fine|broken) )*shells?\b|" \
              rf"\bshells?[\s,/&+-]+(?:and )?{sediment}\b|" \
              r"\b(?:empty|spent) shell (?:cases?|casings?)\b|\btorpedo (?:tubes?|boats?|hatch|hits?|damage|explosion)\b|" \
              r"\b(?:bomb|shell) (?:explosion )?damage\b|\b(?:hit|struck|damaged) by (?:a |the )?torpedo\b|" \
              r"\bdispersed by gunpowder\b|\bphosphor bronze\b|\b(?:protection|protected \w+|preservation) ordinance\b"
    notes = re.sub(neutral," ",B["historical_review_text"](history),flags=re.I)
    # Past clearance work is not evidence that material is still present.
    # Keep an unresolved survey observation separate from an affirmative finding.
    material = r"(?:ammo|ammunition|cordite|projectiles?|ordnance|warheads?|white phosphorus)"
    for clause in re.split(r"[;\n]|\.(?!\d)",notes):
        if re.search(rf"\b(?:the (?:wreck|hull|hold|site) (?:still|currently) contains|"
                     rf"(?:divers?|surveyors?) (?:observed|found))\s+{material}\b",clause,re.I):
            notices.add("survey reports hazardous material")
            continue
        explicit = re.search(r"\b(?:live|unexploded)\s+(?:[\w-]+\s+){0,2}"
                             r"(?:mines?|torpedo(?:es|s)?|shells?|rounds?|charges?|rockets?|munitions?|ordnance|"
                             r"devices?|ammunition|bombs?|projectiles?|grenades?|warheads?)\b",clause,re.I)
        if explicit and not re.search(r"\b(?:no|without)\s+(?:evidence of )?(?:live|unexploded)\b",clause,re.I):
            # A survey describing a specific unexploded item is a site
            # observation. Past clearance or uncertain scope is not a
            # finding that the material remains at the hull.
            if re.search(r"\b(?:still (?:present|aboard)|remain(?:s|ing)? aboard|"
                         r"divers? (?:observed|found|saw)|(?:survey|inspection) (?:confirmed|found))\b",clause,re.I):
                notices.add("survey reports hazardous material")
            else:
                notices.add("survey material needs interpretation")
            continue
        if not re.search(r"\b(?:ammo|ammunition|ordnance|cordite|gunpowder|ordinance|bombs?|shells?|torpedo(?:es)?|"
                         r"live rounds?|detonators?|projectiles?|warheads?|white phosphorus|radioactive|ux[ob]|"
                         r"explosives|munitions?|minefield|depth charges?|unexploded|"
                         r"(?:hazardous|dangerous) (?:material|substances?)|(?:bomb|mine|ordnance) disposal|"
                         r"disposal (?:unit|team|operation))\b",clause,re.I):
            continue
        if (not re.search(r"\b(?:removed|cleared|recovered|disposed|no|not)\b",clause,re.I)
                and re.search(rf"\b(?:live|unexploded)\s+(?:[\w-]+\s+){{0,2}}(?:shells?|rounds?|ordnance|munitions?|bombs?|torpedoes)\b|"
                              rf"\b{material}\b[^.;\n]{{0,65}}\b(?:found|seen|present|remains?)\b|"
                              rf"\b(?:found|observed|identified)\b[^.;\n]{{0,65}}\b{material}\b",clause,re.I)):
            notices.add("survey reports hazardous material")
        else:
            # Unknown is not a negative finding. These publisher survey
            # fields mix observations, clearance reports and casualty history;
            # this quarantine cannot authorize a production edition.
            notices.add("survey material needs interpretation")
    return notices


def degrees(value):
    match = re.fullmatch(r"(\d+) (\d+(?:\.\d+)?) ([NSEW])",value.strip())
    if not match or float(match[2]) >= 60:
        raise ValueError("Invalid register coordinate encoding")
    return (int(match[1])+float(match[2])/60)*(-1 if match[3] in "SW" else 1)


def survey_dates(text):
    for m in re.finditer(r"(?<![\d.])([0-3]?\d)\.([01]?\d)\.(\d{4}|\d{2})(?![\d.])",text):
        y = int(m[3])
        if y<100:
            y += 2000 if y<=26 else 1900  # October 2026 archive
        try:
            yield m.start(),date(y,int(m[2]),int(m[1]))
        except ValueError:
            continue


def current_survey(r):
    def conflicts(text):
        return sorted({m.start() for pattern in (UNRESOLVED,B["UNCERTAIN"]) for m in pattern.finditer(text)})
    history = r["surveying_details"]
    if conflicts(r["general_comments"]) or conflicts(r["markers"]):
        return False,False
    negatives = conflicts(history)
    if not negatives:
        return True,False
    recorded = r.get("last_detection_year","")
    if r["last_sensor"] not in SENSORS or not re.fullmatch(r"(?:19|20)\d{2}(?:\d{4})?",recorded):
        return False,False
    dates = list(survey_dates(history))
    for offset in negatives:
        prior = [d for i,d in dates if i<offset]
        # A dated entry after the last correction must agree with the
        # structured sensor record. Report order or an older sensor alone
        # cannot establish that the hull was subsequently observed.
        if not prior or not any(i>offset and d>max(prior) and
                (recorded==d.strftime("%Y%m%d") or
                 recorded in {str(d.year),str(d.year)+"0000"} and d.year>max(prior).year)
                for i,d in dates):
            return False,False
    return True,True


def identity_matches(catalog, matches):
    # The caller already matched the register key. Never break ties by
    # interpreting the catalogue's generated casualty description.
    return [r for r in matches if r["name"].strip().casefold()==catalog["name"].strip().casefold()]


def casualty_key(name,year,vessel):
    name = B["norm"](name)
    if name and not B["GENERIC"].fullmatch(name) and vessel and re.fullmatch(r"(?:1[4-9]|20)\d{2}",year):
        return name,year,vessel.casefold()


def other_notices(row, reports):
    for other in reports:
        if other["wreck_id"] == row["wreck_id"] or (row["flag"] and other["flag"] and row["flag"] != other["flag"]):
            continue
        warnings = site_notices(other)
        if warnings:
            if row["date_sunk"] == other["date_sunk"]:
                yield from warnings
            else:
                # The year and class agree, but a different reported date is
                # not enough to assign another casualty's warning as fact.
                yield "related register survey needs review"


def evaluate(catalog, rows):
    matches = identity_matches(catalog,rows)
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
    notices = site_notices(r)
    for reason in ("publisher position withholding","survey reports hazardous material","survey material needs interpretation"):
        if reason in notices:
            return reason,None
    current,redetected = current_survey(r)
    if not current:
        return "current site observation unresolved",None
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
    if re.fullmatch(r"(?:1[4-9]|20)\d{2}(?:0[1-9]|1[012])(?:0[1-9]|[12]\d|3[01])",r["date_sunk"]):
        result["reportedLossDate"] = r["date_sunk"]
    if measured: result["hullDetection"] = measured
    if redetected: result["redetectedAfterSearch"] = True
    if re.search(r"\b(?:possibly|probably|presumed|identity (?:unknown|uncertain|unconfirmed))\b",r["surveying_details"],re.I):
        result["uncertainIdentification"] = True
    return "matched observed hull", result


def prepare(snapshot, derivatives=None):
    if hashlib.sha256(snapshot).hexdigest()!=B["SUB"]:
        raise ValueError("Unexpected Submersion snapshot")
    catalog = json.loads(snapshot)["sites"]
    records = {r["id"]:r for r in catalog if r["source"]=="ukho" and "wreck" in r.get("types",[])}
    derived = defaultdict(list)
    for r in catalog:
        if r["id"] in (derivatives or {}):
            derived[B["norm"](r["name"])].append((r["id"],derivatives[r["id"]]))
    with urlopen(Request(ITEM+"/data",headers={"User-Agent":"DiveAtlas/1.1 public wreck register review"}),timeout=120) as resp:
        data = resp.read()
    if hashlib.sha256(data).hexdigest()!=DIGEST:
        raise ValueError("UKHO archive changed; review the new release")
    grouped,related = defaultdict(list),defaultdict(list)
    wanted = {B["norm"](r["name"]) for r in records.values()} - {""}
    notices = defaultdict(set)
    with zipfile.ZipFile(io.BytesIO(data)) as archive, archive.open("Wrecks.txt") as f:
        csv.field_size_limit(2**30)
        reader = csv.DictReader(io.TextIOWrapper(f,encoding="utf-8-sig",newline=""),delimiter="\t")
        for r in reader:
            for key,year in derived.get(B["norm"](r["name"]),()):
                if year and r["date_sunk"][:4] and r["date_sunk"][:4]!=year:
                    continue
                if site_notices(r):
                    # The other inventory explicitly credits this publisher,
                    # but name/year do not establish which survey was copied.
                    notices[key].add("related register survey needs review")
            key = "ukho_"+r["wreck_id"]
            if key in records: grouped[key].append(r)
            casualty = casualty_key(r["name"],r["date_sunk"][:4],r["type"])
            if casualty and casualty[0] in wanted: related[casualty].append(r)
    for key,catalog in records.items():
        matches = grouped[key]
        matched = identity_matches(catalog,matches)
        warnings = set().union(*(site_notices(row) for row in matched))
        for row in matched:
            casualty = casualty_key(row["name"],row["date_sunk"][:4],row["type"])
            warnings.update(other_notices(row,related.get(casualty,())))
        if warnings:
            notices[key] = warnings
    def observe(key):
        if key in notices:
            return "source survey restriction or unresolved condition",None
        return evaluate(records[key],grouped[key])
    return records.keys(),notices,observe


def reconcile(snapshot, previously_lost):
    keys,notices,observe = prepare(snapshot)
    admitted,counts,prior = {},Counter(),Counter()
    for key in keys:
        decision,ref = observe(key)
        counts[decision]+=1
        if key in previously_lost: prior[decision]+=1
        if ref:
            admitted[key]=ref
    if sum(prior.values()) != len(previously_lost):
        raise ValueError("Unaccounted former UKHO record")
    return {"licence":"OGL-UK-3.0","attribution":"Contains UK Hydrographic Office information licensed under the Open Government Licence v3.0.",
            "source":ITEM,"archiveSha256":DIGEST,"submersionSha256":B["SUB"],
            "comparisonEdition":COMPARISON,"formerRegisterPinDecisions":dict(sorted(prior.items())),
            "allRegisterDecisions":dict(sorted(counts.items())),"records":dict(sorted(admitted.items()))},notices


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
    result,_ = reconcile(args.snapshot.read_bytes(),prior)
    # A register ID is itself a locator. During this edition review, export
    # aggregate decisions, not a lookup list for newly eligible records.
    result.pop("records")
    with args.output.open("x",encoding="utf-8",newline="\n") as out:
        out.write(json.dumps(result,ensure_ascii=False,separators=(",",":"))+"\n")
    print(result["allRegisterDecisions"],result["formerRegisterPinDecisions"])
