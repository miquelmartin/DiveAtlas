"""Compare source roles with v11, without creating a spatial edition.

OSM identity keys are local to one invocation. Only counts leave the join.
Nothing in this command writes source IDs, coordinates, points or tiles.
"""
import argparse
import csv
import hashlib
import io
import json
import math
import re
import runpy
import secrets
import unicodedata
import zipfile
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
B = runpy.run_path(str(HERE / "build-wreck-dives.py"))
BASE = HERE.parent / "chart" / "wreck-dives" / "v11-20261213" / "wrecks.json"
BASE_DIGEST = B["RELEASED_CATALOGUE"]
SOURCE_NOTICE = HERE / "evidence" / "source-condition-observations.json"
OBJECT = re.compile(r"(node|way|relation)/[1-9]\d*")
CONDITIONS = {"residual hazardous material", "current hazard reported", "publisher withholds location",
              "hull removed", "condition under investigation"}


def canonical(text):
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def source_bytes(path, digest, text=False):
    data = path.read_bytes()
    if text:
        data = data.replace(b"\r\n", b"\n")
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Unexpected source edition")
    return data


def valid_fix(row):
    try:
        x, y = float(row["lon"]), float(row["lat"])
    except (ValueError, KeyError, TypeError):
        return False
    return math.isfinite(x) and math.isfinite(y) and -180 <= x < 180 and -85 < y < 85 and bool(x or y)


def token_function():
    salt = secrets.token_bytes(32)
    def token(namespace, value):
        return hashlib.blake2b((namespace + "\0" + value).encode(), key=salt, digest_size=16).digest()
    return token


def subject_keys(names, country, token):
    if not country:
        return set()
    return {token("subject", country + "\0" + key) for n in names
            if (key:=canonical(n)) and not B["GENERIC"].fullmatch(key)}


def observation_claim(observation, token):
    required = ("publisher", "title", "reportedBy", "publicationDate", "jurisdiction", "scope", "finding")
    if not all(isinstance(observation.get(k), str) and observation[k].strip() for k in required):
        raise ValueError("Incomplete source observation provenance")
    date.fromisoformat(observation["publicationDate"])
    if not re.fullmatch(r"[A-Z]{2}", observation["jurisdiction"]):
        raise ValueError("Expected an ISO jurisdiction")
    if observation["scope"] not in {"individual site", "regional"} or observation["finding"] not in CONDITIONS:
        raise ValueError("Unsupported observation scope or finding")
    if observation["scope"] == "regional":
        return None
    if not isinstance(observation.get("subjectName"),str) or not canonical(observation["subjectName"]):
        raise ValueError("Individual observation lacks a source-authored subject")
    subjects = subject_keys([observation["subjectName"]], observation["jurisdiction"], token)
    if not subjects:
        raise ValueError("Individual observation lacks a distinctive source-authored subject")
    key, = subjects
    return key, observation["finding"]


def source_condition(row,tags):
    structured = B["source_concern"]({"hazards":row.get("hazards","")},
                                     {k:v for k,v in tags.items() if k not in {"description","note"}})
    if structured:
        return True
    for text in (row.get("description",""),tags.get("note",""),tags.get("description","")):
        for clause in re.split(r"[.;\n]",text):
            if (re.search(r"\bsite hazard:|\b(?:(?:site|wreck) (?:still )?contains|present|remains?|confirmed|has been found)\b",
                          clause,re.I) and B["source_concern"]({"description":clause},{})):
                return True
    return False


def osm_projection(row, twins, token):
    tags = json.loads(row["tags_json"])
    oid = f"{row['osm_type']}/{row['osm_id']}"
    if not OBJECT.fullmatch(oid) or row["osm_url"]!="https://www.openstreetmap.org/"+oid:
        raise ValueError("Invalid source object identity")
    names = [row["name"], *(r["name"] for r in twins if r.get("country_code")==row["iso2"]),
             *(n for k,v in tags.items() if k in {"name","alt_name","official_name"} or k.startswith("name:")
               for n in v.split(";"))]
    subjects = subject_keys(names, row["iso2"], token)
    holds, withdrawn = set(), False
    for r in (row, *twins):
        # A report about present site condition is distinct from a ship biography.
        if source_condition(r,tags):
            holds.add("source condition notice")
        status = {str(s.get(k,"")).strip().casefold() for s in (r,tags) for k in ("position_status","location_status","status")}
        withdrawn |= bool(status & {"withdrawn","removed","raised","disproved","unlocated","unknown"})
        # A source decision about the point is distinct from a vessel biography.
        withdrawn |= any(B["UNCERTAIN"].fullmatch(v) or B["NON_SITE"].fullmatch(v)
                         for v in (r.get("reason","").strip(),tags.get("wreck:location","").strip()))
        if status & {"withheld","suppressed","redacted","not published"} or B["WITHHOLDING"].search(
                "\n".join((r.get("reason",""),r.get("description",""),tags.get("note",""),tags.get("description","")))):
            holds.add("publisher withholds location")
    role = B["osm_role"](row["osm_type"],tags)
    reason = row.get("reason","").casefold()
    if (row.get("water")=="land" or reason.startswith(("on land","business or facility","facility","french sports-facility"))
            or tags.get("military")=="tank" or tags.get("man_made")=="pier"
            or tags.get("seamark:type")=="obstruction" or tags.get("wreck:type","").lower() in {
                "aircraft","airplane","plane","helicopter","drone","train","tractor","van","vehicle","motor_vehicle",
                "freightcar","motorbike","digger","car","steam hoist"}):
        role = "not a vessel site"
    if any(t.get("water_type")=="land" or t.get("position_from")=="map" for t in twins):
        role = "not a vessel site"
    duplicate = row.get("duplicate_of","")
    target = duplicate.removeprefix("listing:osm:")
    return dict(key=token("object",oid), subjects=subjects, holds=holds,
                qid=token("wikidata",tags["wikidata"]) if re.fullmatch(r"Q[1-9]\d*",tags.get("wikidata","")) else None,
                target=token("object",target) if duplicate.startswith("listing:osm:") and OBJECT.fullmatch(target) else None,
                listing=token("listing",duplicate) if duplicate.startswith(("site:","wreck:")) else None,
                site=role=="wreck feature node" and not withdrawn)


def compare_objects(rows, old, claims, has_fix, external_subjects=None):
    parents = {r["key"]:r["key"] for r in rows}
    if len(parents)!=len(rows):
        raise ValueError("Duplicate primary source object")
    def root(k):
        while k!=parents[k]:
            parents[k] = parents[parents[k]]
            k = parents[k]
        return k
    def join(a,b):
        parents[root(a)] = root(b)
    by_id, identities, secondary = {r["key"]:r for r in rows}, {}, []
    for r in rows:
        if r["qid"]:
            join(r["key"],identities.setdefault(r["qid"],r["key"]))
        if r["listing"]:
            for subject in r["subjects"]:
                secondary.append((r["key"],identities.setdefault((r["listing"],subject),r["key"])))
        other = by_id.get(r["target"])
        if other and r["subjects"] & other["subjects"]:
            secondary.append((r["key"],other["key"]))
    strong = parents.copy()
    for a,b in secondary:
        join(a,b)
    qids = defaultdict(set)
    for r in rows:
        if r["qid"]:
            qids[root(r["key"])].add(r["qid"])
    # Never choose between conflicting identities by iteration order. Only
    # the explicit source identities survive in a disputed duplicate chain.
    disputed = {k for k in parents if len(qids[root(k)])>1}
    for k in disputed:
        parents[k] = strong[k]

    groups, subjects = defaultdict(list), defaultdict(set)
    for r in rows:
        identity = root(r["key"])
        groups[identity].append(r)
        for subject in r["subjects"]:
            subjects[subject].add(identity)
    for subject,keys in (external_subjects or {}).items():
        for key in keys:
            subjects[subject].add(root(identities[key]) if key in identities else key)
    notices, joins = defaultdict(set), Counter()
    for claim in claims:
        if claim is None:
            joins["regional; not assigned to a site"] += 1
            continue
        subject, finding = claim
        matches = subjects.get(subject,set())
        if len(matches)==1:
            identity, = matches
            notices[identity].add(finding)
            joins["unique source identity" if identity in groups else "other source only"] += 1
        else:
            joins["ambiguous" if matches else "unmatched"] += 1
            for identity in matches:
                notices[identity].add("identity unresolved")

    structural, previous, potential_groups = set(), set(), 0
    dispositions = Counter()
    for identity, members in groups.items():
        keys = {r["key"] for r in members if r["site"]}
        previous.update(r["key"] for r in members if r["key"] in old)
        conditions = notices[identity].union(*(r["holds"] for r in members))
        if conditions:
            dispositions[" + ".join(sorted(conditions))] += 1
        elif not keys:
            dispositions["no qualifying source role"] += 1
        elif keys := {k for k in keys if has_fix(k)}:
            structural.update(keys)
            potential_groups += 1
            dispositions["site role and valid fix"] += 1
        else:
            dispositions["no valid source fix"] += 1
    return {"sourceObjectsCompared":len(rows),"sourceIdentityGroups":len(groups),"subjectJoins":dict(joins),
            "groupDecisions":dict(dispositions),
            "roleAndNoticeGroups":potential_groups,"roleAndNoticeObjects":len(structural),
            "v11PrimaryObjectsInExtract":len(previous),"overlapObjects":len(structural & old),
            "additionalRoleObjects":len(structural-old),"formerObjectsWithoutRole":len(previous-structural),
            "v11PrimaryObjectsOutsideExtract":len(old-previous)}


def compare(sub, guide, baseline, observations):
    token = token_function()
    old = set()
    for s in baseline["sites"]:
        if "position" not in s:
            continue
        ref, = (r for r in s["sources"] if r.get("id")==s["positionSource"])
        if ref["lineage"]=="osm":
            oid = ref.get("url","").removeprefix("https://www.openstreetmap.org/")
            if not OBJECT.fullmatch(oid):
                raise ValueError("Missing canonical OSM position provenance")
            old.add(token("object",oid))
    twins = defaultdict(list)
    for r in sub["sites"]:
        if r["source"]=="osm":
            twins[r["source_ref"]].append(r)
    rows, source_rows = [], {}
    for r in guide:
        if r["kind"]!="wreck":
            continue
        row = osm_projection(r,twins.get(r["osm_url"],()),token)
        rows.append(row)
        source_rows[row["key"]] = r
    external = defaultdict(set)
    guide_urls = {r["osm_url"] for r in source_rows.values()}
    for r in sub["sites"]:
        if "wreck" not in r.get("types",()) or r["source"]=="osm" and r["source_ref"] in guide_urls:
            continue
        key = (token("wikidata",r["id"].removeprefix("wikidata_")) if r["source"]=="wikidata"
               else token("external",r["source"]+"\0"+r["id"]))
        for s in subject_keys([r["name"]],r.get("country_code",""),token):
            external[s].add(key)
    return compare_objects(rows,old,[observation_claim(o,token) for o in observations],
                           lambda k:valid_fix(source_rows[k]),external)


def compare_register(sub, baseline, rows, register, external_condition=lambda r:False):
    """Count structured observations, not publication decisions. Do not retain coordinates in the join."""
    catalog = {r["id"]:r for r in sub["sites"] if r["source"]=="ukho" and "wreck" in r.get("types",())}
    names = {canonical(c["name"]) for c in catalog.values()}
    old = {s["positionSource"] for s in baseline["sites"] if s.get("position") and
           any(r.get("id")==s["positionSource"] and r["lineage"]=="ukho" for r in s["sources"])}
    observations, other_notices = defaultdict(list), defaultdict(list)
    for r in rows:
        name = canonical(r["name"])
        if name not in names:
            continue
        # A publisher can report a condition on a second survey of the same
        # casualty. The identity of this observation is entirely nonspatial.
        subject = (name,r.get("date_sunk",""),canonical(r["type"]))
        notice_text = {k:r.get(k,"") for k in ("surveying_details","general_comments","markers")}
        notices = register["site_notices"]({**notice_text,"circumstances_of_loss":""})
        if (notices and name and not B["GENERIC"].fullmatch(name) and subject[2]
                and re.fullmatch(r"\d{8}",subject[1]) and not subject[1].endswith("00")):
            other_notices[subject].append((r.get("flag",""),notices))
        key = "ukho_"+r["wreck_id"]
        c = catalog.get(key)
        if not c or name!=canonical(c["name"]):
            continue
        observations[key].append((r,subject,notices))

    counts, decisions, survey_conflicts = Counter(), Counter(), Counter()
    for key,c in catalog.items():
        matches = observations[key]
        if len(matches)!=1:
            decisions["no unique source identity"] += 1
            counts["formerWithoutStructuredMatch" if key in old else "neither"] += 1
            continue
        r,subject,direct = matches[0]
        notices = set(direct)
        if external_condition(c):
            notices.add("external condition or unresolved subject")
        for text in (r.get("circumstances_of_loss",""),c.get("description","")):
            if B["WITHHOLDING"].search(text):
                notices.add("publisher position withholding")
        if source_condition(c,{}):
            notices.add("source condition notice")
        for flag,reported in other_notices.get(subject,()):
            if not (flag and r.get("flag") and flag!=r["flag"]):
                notices.update(reported)
        role = (r["water_level_effect"]=="always under water/submerged" and not r["limits"].strip()
                and not r["obstruction_category"] and r["status"].casefold() in {"","live","historic","not fully surveyed"}
                and r["wreck_category"] in {"dangerous wreck","non-dangerous wreck","distributed remains of wreck"}
                and r["type"] and not B["NONWRECK"].fullmatch(r["type"])
                and not re.search(r"\s&\s|\b(?:multiple wrecks|wreck group)\b",r["name"],re.I))
        observed = r["last_sensor"] in register["SENSORS"] or r["original_sensor"] in register["SENSORS"] or any(
            v.strip() in register["DETECTION"] for v in r["depth_method"].split(","))
        # Inspect notices independently of eligibility. Do not compare the
        # coordinates of subjects of direct reports or publisher restrictions.
        matched_fix = False
        if (not notices and role and observed and valid_fix(c) and r["horizontal_datum"]=="WGD 2" and r["position_method"].strip()
                and r["longitude"].endswith((" E"," W")) and r["latitude"].endswith((" N"," S"))):
            matched_fix = all(abs(register["degrees"](r[k])-float(c[j]))<=0.00000051
                              for k,j in (("longitude","lon"),("latitude","lat")))
        eligible = matched_fix
        if eligible and register["UNRESOLVED"].search("\n".join(r.get(k,"") for k in ("surveying_details","general_comments","markers"))):
            # A survey series can include both an unsuccessful search and a
            # later detection. Do not decide chronology from its language.
            survey_conflicts["overlap" if key in old else "additional"] += 1
        decision = (" + ".join(sorted(notices)) if notices else "structured observation" if eligible else
                    "no qualifying direct observation and matching fix")
        decisions[decision] += 1
        counts["overlap" if eligible and key in old else "additional" if eligible else
               "formerWithoutStructuredMatch" if key in old else "neither"] += 1
    return {"registerRows":len(catalog),"v11PrimaryRegisterPoints":len(old),"primaryDecisions":dict(decisions),
            "matchingFixesWithSearchOrSiteCorrectionInSurveySeries":dict(survey_conflicts),**counts}


def register_counts(sub, baseline, external_condition):
    register = runpy.run_path(str(HERE/"reconcile-wreck-register.py"))
    request = Request(register["ITEM"]+"/data",headers={"User-Agent":"DiveAtlas/1.1 nonspatial source-role audit"})
    with urlopen(request,timeout=120) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest()!=register["DIGEST"]:
        raise ValueError("Unexpected primary register edition")
    csv.field_size_limit(2**30)
    with zipfile.ZipFile(io.BytesIO(data)) as archive, archive.open("Wrecks.txt") as f:
        return compare_register(sub,baseline,csv.DictReader(io.TextIOWrapper(f,encoding="utf-8-sig",newline=""),
                                                            delimiter="\t"),register,external_condition)


def compare_placements(sub,baseline,external_condition=lambda r:False):
    """Reef inventories describe placements; only a vessel placement supplies a hull point."""
    inventory = {"noaa_reefs","fwc"}
    old = {s["positionSource"] for s in baseline["sites"] if "position" in s and
           any(r.get("id")==s["positionSource"] and r["lineage"] in inventory for r in s["sources"])}
    rows = [r for r in sub["sites"] if r["source"] in inventory and "wreck" in r.get("types",())]
    compared, eligible = set(),set()
    for r in rows:
        key = r["id"]
        if key in compared:
            raise ValueError("Duplicate placement inventory identity")
        compared.add(key)
        # This is the inventory's leading materials/placement field. A vessel
        # mentioned in the narrative or a reef named for a ship is not enough.
        material = r.get("description","").partition(",")[0]
        is_vessel = re.search(r"\b(?:ship|vessel|barge|tug|tanker|boat|freighter)\b",material,re.I)
        if (is_vessel and r.get("water_type")!="land" and r.get("position_from")!="map"
                and not external_condition(r) and not source_condition(r,{})
                and not B["WITHHOLDING"].search(r.get("description",""))
                and valid_fix(r)):
            eligible.add(key)
    return {"sourceRows":len(compared),"roleAndFix":len(eligible),"overlap":len(old & eligible),
            "additional":len(eligible-old),"formerWithoutRole":len(old-eligible)}


def review(snapshot, guide_file, conditions=SOURCE_NOTICE):
    runpy.run_path(str(HERE/"reconcile-wreck-register.py"))["require_condition_coverage"]()
    observation_bytes = conditions.read_bytes().replace(b"\r\n",b"\n")
    observations = json.loads(observation_bytes)
    token = token_function()
    subjects = {claim[0] for o in observations if (claim:=observation_claim(o,token))}
    def external_condition(row):
        return bool(subject_keys([row["name"]],row.get("country_code",""),token) & subjects)
    sub = json.loads(source_bytes(snapshot,B["SUB"]))
    data = source_bytes(guide_file,B["SG"]).decode("utf-8-sig")
    guide = csv.DictReader(line for line in io.StringIO(data,newline="") if not line.startswith("#"))
    baseline = json.loads(source_bytes(BASE,BASE_DIGEST,text=True))
    others = Counter(ref["lineage"] for s in baseline["sites"] if "position" in s for ref in s["sources"]
                     if ref.get("id")==s["positionSource"] and ref["lineage"] not in {"osm","ukho","noaa_reefs","fwc"})
    return {"baselineEdition":BASE.parent.name,"baselineCatalogueSha256":BASE_DIGEST,
            "conditionObservationsSha256":hashlib.sha256(observation_bytes).hexdigest(),
            "osmSourceRoles":compare(sub,guide,baseline,observations),
            "ukhoPrimarySourceRoles":register_counts(sub,baseline,external_condition),
            "reefInventoryRoles":compare_placements(sub,baseline,external_condition),
            "v11PrimaryPointsOutsideComparison":dict(others)}


if __name__=="__main__":
    arg = argparse.ArgumentParser(description=__doc__)
    arg.add_argument("snapshot",type=Path)
    arg.add_argument("guide",type=Path)
    args = arg.parse_args()
    print(json.dumps(review(args.snapshot,args.guide),indent=2,sort_keys=True))
