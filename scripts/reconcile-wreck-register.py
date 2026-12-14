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
CONDITIONS = runpy.run_path(str(Path(__file__).with_name("wreck-survey-conditions.py")))
SURVEY_FIELDS = ("surveying_details","general_comments","markers")
UKHO = "UK Hydrographic Office"


class UnqualifiedPublication(ValueError):
    def __init__(self):
        super().__init__("Unverified source statement coverage; no spatial edition or prospective pin counts. "
                         "Use --review-conditions for nonspatial evidence counts.")


def publisher_notices(r):
    text = "\n".join(r.get(k,"") for k in (*SURVEY_FIELDS,"circumstances_of_loss"))
    return {"publisher position withholding"} if B["WITHHOLDING"].search(text) else set()


def site_notices(r,publisher=UKHO):
    if notices := publisher_notices(r):
        return notices
    fields = {k:r.get(k,"") for k in SURVEY_FIELDS}
    if notice := anonymous_reading(fields,publisher)["notice"]:
        return {notice}
    # An absence of a supported notice is not authority to export. The
    # edition-level gate remains closed even for rows with recognized evidence.
    raise UnqualifiedPublication()


def anonymous_reading(fields,publisher=UKHO):
    if fields.keys()!=set(SURVEY_FIELDS):
        raise ValueError("Condition review requires exactly the three survey fields")
    # Classes are anonymous within a packet. Two different materials must not
    # become the same object just because their original names are suppressed.
    classes = {}
    explicitly_active = set()
    def neutral(match):
        name = match[0].casefold()
        category = f"material{classes.setdefault(name,len(classes)+1)}"
        if name.startswith(("unexploded ","live ","armed ","radioactive ")) or name in {"uxo","uxb"}:
            explicitly_active.add(category)
        return category
    anonymous = {k:CONDITIONS["MATERIAL"].sub(neutral,CONDITIONS["remove_measurements"](v)) for k,v in fields.items()}
    clearance_covers = {(f"material{i}",f"material{j}") for a,i in classes.items() for b,j in classes.items()
                        if a!=b and CONDITIONS["covers"](a,b)}
    return CONDITIONS["read_report_evidence"](publisher,anonymous,ukho_dates=publisher==UKHO,
                                              explicitly_active=explicitly_active,clearance_covers=clearance_covers)


def audit_conditions(rows,prior_screen=None):
    """Compare evidence without retaining subjects, coordinates, excerpts or individual outcomes."""
    counts,coverage,events,flagged_states = Counter(),Counter(),Counter(),Counter()
    roles,readings,disputed,guard = Counter(),Counter(),Counter(),Counter()
    def flagged(fields):
        return bool(prior_screen({**fields,"circumstances_of_loss":""})-{"publisher position withholding"})
    for fields in rows:
        reading = anonymous_reading(fields)
        try:
            notices = site_notices(fields)
        except UnqualifiedPublication:
            if reading["notice"]:
                raise ValueError("Guard lost a supported publication notice")
            guard["edition unqualified"] += 1
        else:
            if notices=={"publisher position withholding"}:
                guard["explicit publisher withholding"] += 1
            elif reading["notice"] and notices=={reading["notice"]}:
                guard[reading["notice"]] += 1
            else:
                raise ValueError("Unexpected publication decision for an unqualified edition")
        roles.update(reading["evidence"])
        readings[reading["disposition"]]+=1
        statements = tuple(CONDITIONS["statements"](UKHO,fields,ukho_dates=True))
        state = CONDITIONS["disposition"](statements)
        counts[state] += 1
        events.update(f"{s.finding}: {'dated report' if s.reported else 'no attributable report date'}" for s in statements)
        if prior_screen is None or not flagged(fields):
            continue
        flagged_states[state] += 1
        gaps,signals = set(),0
        for field,text in fields.items():
            for reported,clause in CONDITIONS["clauses"](text):
                isolated = dict.fromkeys(SURVEY_FIELDS,"")
                isolated[field] = clause
                if not flagged(isolated):
                    continue
                signals += 1
                remainder = CONDITIONS["contrary_remainder"](clause)
                if (not CONDITIONS["interpret"](UKHO,field,reported,clause)
                        and (remainder==clause or flagged({**isolated,field:remainder}))):
                    gaps.add("dated" if reported else "date not attributable")
        key = ("prior signal spans clauses" if not signals else "uninterpreted: "+" and ".join(sorted(gaps)) if gaps else
               "explicit statement or other context throughout")
        coverage[key] += 1
        if gaps:
            evidence = reading["evidence"]
            if evidence & {"physical finding","qualified finding","affirmative risk assessment","qualified risk assessment"}:
                disputed["specific finding or assessment"] += 1
            elif "unclassified physical inventory" in evidence:
                disputed["unclassified inventory only or with other evidence"] += 1
            else:
                disputed["other evidence only" if evidence else "no recognized assertion"] += 1
    result = {"primaryRows":sum(counts.values()),"interpretations":dict(sorted(counts.items())),
              "assertions":dict(sorted(events.items())),
              "anonymousReportReadings":dict(sorted(readings.items())),"rowsByEvidenceRole":dict(sorted(roles.items())),
              "publicationGuardOutcomes":dict(sorted(guard.items()))}
    if prior_screen is not None:
        result.update(priorFlaggedPrimaryRows=sum(coverage.values()),priorCoverage=dict(sorted(coverage.items())),
                      priorInterpretations=dict(sorted(flagged_states.items())),disputedFullReports=dict(sorted(disputed.items())))
    return result


def original_rows():
    with urlopen(Request(ITEM+"/data",headers={"User-Agent":"DiveAtlas/1.1 public wreck register review"}),timeout=120) as resp:
        data = resp.read()
    if hashlib.sha256(data).hexdigest()!=DIGEST:
        raise ValueError("UKHO archive changed; review the new release")
    with zipfile.ZipFile(io.BytesIO(data)) as archive, archive.open("Wrecks.txt") as f:
        csv.field_size_limit(2**30)
        yield from csv.DictReader(io.TextIOWrapper(f,encoding="utf-8-sig",newline=""),delimiter="\t")


def condition_review(snapshot,prior_screen=None):
    if hashlib.sha256(snapshot).hexdigest()!=B["SUB"]:
        raise ValueError("Unexpected Submersion snapshot")
    keys = {r["id"] for r in json.loads(snapshot)["sites"] if r["source"]=="ukho" and "wreck" in r.get("types",())}
    # Select the entire input edition, not former pins, known cases or an approval list.
    matched = set()
    def fields():
        for r in original_rows():
            key = "ukho_"+r["wreck_id"]
            if key in keys:
                matched.add(key)
                yield {k:r[k] for k in SURVEY_FIELDS}
    result = audit_conditions(fields(),prior_screen)
    if keys!=matched:
        raise ValueError("Incomplete primary register coverage")
    return {"archiveSha256":DIGEST,"spatialExport":False,"catalogueKeys":len(keys),**result}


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
    if notices:
        reason = ("publisher position withholding" if "publisher position withholding" in notices
                  else "source survey restriction or unresolved condition")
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
    # This gate applies to the whole archive, before returning *any* candidate
    # geometry. The missing coverage is not an exclusion for a named subject.
    require_condition_coverage()
    if hashlib.sha256(snapshot).hexdigest()!=B["SUB"]:
        raise ValueError("Unexpected Submersion snapshot")
    catalog = json.loads(snapshot)["sites"]
    records = {r["id"]:r for r in catalog if r["source"]=="ukho" and "wreck" in r.get("types",[])}
    derived = defaultdict(list)
    for r in catalog:
        if r["id"] in (derivatives or {}):
            derived[B["norm"](r["name"])].append((r["id"],derivatives[r["id"]]))
    grouped,related = defaultdict(list),defaultdict(list)
    wanted = {B["norm"](r["name"]) for r in records.values()} - {""}
    notices = defaultdict(set)
    for r in original_rows():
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


def require_condition_coverage():
    raise UnqualifiedPublication()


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
