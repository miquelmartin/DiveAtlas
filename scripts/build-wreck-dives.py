"""Build the general Wrecks catalogue from the two pinned open databases."""
import argparse
import csv
import hashlib
import json
import math
import re
import runpy
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent / "chart" / "wreck-dives" / "v4-20261211"
SUB = "42ae18be44c4fd64e4dbcb675eaaf399b733a5ddea1fecd235783b4a667f19d7"
SG = "5399813a7b88f4503eea2954c54324d476c3db9c6c42fdac6ca91a996dca4021"
RELEASED_CATALOGUE = "a28b168ba396c41562637036983dc9a7aea7ba0a6e6f7400824a974e89f603ef"
CONDITION_SHA = "f43b8f08d53079afddf909428583968347f33a21084fa435c7f9cc2bf6824217"
SUB_URL = "https://github.com/submersion-app/site-catalogue"
SG_URL = "https://scuba.guide/spots"
NEAR = 300  # metres; flag materially different observations, never average them
WITHHOLDING = re.compile(r"\b(?:(?:positions?|locations?|coordinates?)\s+(?:(?:is|are|was|were|has been|have been) )?"
                         r"(?:withheld|redacted|suppressed|not (?:published|republished|disclosed))|"
                         r"(?:redacted|withheld|suppressed) (?:positions?|locations?|coordinates?))\b", re.I)
UNCERTAIN = re.compile(r"\b(?:unlocated|withdrawn|disproved|(?:fully|entirely|completely) (?:salvaged|removed|raised)|"
                       r"(?:wreck|hull|vessel|ship|wreckage) (?:was |has been )?(?:removed|raised)|"
                       r"(?:unknown|unreliable|unconfirmed) position|(?:position|location) (?:is )?"
                       r"(?:unknown|uncertain|unreliable|unconfirmed|unverified|doubtful|not confirmed)|foul ground)\b", re.I)
UNCERTAIN_CLASS = re.compile(r"\b(?:(?:possible|possibly|probable|probably|alleged|reputed|presumed|uncertain|"
                             r"unverified|doubtful) (?:a |an )?(?:vessel |ship)?wreck|"
                             r"(?:vessel |ship |wreck )?type (?:is )?(?:uncertain|unknown|unconfirmed))\b", re.I)
NON_SITE = re.compile(r"\b(?:centroid|report(?:ed)? area|search area|entry point|on land)\b", re.I)
NONWRECK = re.compile(r"^(?:platform|structure|cables/chains/.*|buoy|drill vessel/rig|float/floating structure|"
                      r"light|lighthouse|caisson|mulberry unit|cement/concrete|explosives/.*|concrete|metal structure|"
                      r"structural steel|bombardon|aircraft|airplane|aeroplane|helicopter|anchor|obstruction)$", re.I)
GENERIC = re.compile(r"^(?:wreck|ship|boat|barge|unknown|unnamed|unidentified|wrak|wrack|epave|wreckage|vessel)(?: \d+)?$")
EMBEDDED = re.compile(r"https?://|[°′″]|[-+]?\d{1,3}[.,]\d{3,}|\d+[.,]\d+.*\d+[.,]\d+|[nsew]\s*\d{3,}|\b\d{5,}\b|"
                      r"\b(?:lat(?:itude)?|lon(?:gitude)?|utm|grid ref)\b|\d\s*['\"].*\d", re.I)


def norm(name):
    s = "".join(c for c in unicodedata.normalize("NFKD", name.casefold()) if not unicodedata.combining(c))
    s = re.sub(r"\b(?:wreck of the|wreck of|shipwreck|wreck|wrack|wrak|ss|mv|ms|mfv|sv|sms|hms|uss)\b", " ", s.replace(".", ""))
    return " ".join(re.findall(r"\w+", s))


def distance(a, b):
    lon, lat = map(math.radians, a)
    x, y = map(math.radians, b)
    return 12742000 * math.asin(min(1, math.sqrt(math.sin((y-lat)/2)**2 +
                        math.cos(lat)*math.cos(y)*math.sin((x-lon)/2)**2)))


def clean_name(name):
    return " ".join(name.split()) if name and len(name) <= 135 and not EMBEDDED.search(name) else "Unnamed wreck"


def nonspatial_name(name):
    # Free text can contain a grid reference, chart number, coordinates or a URL.
    # Keep ordinary ship names; never pass arbitrary identifiers through this path.
    if (not name or not any(c.isalpha() for c in name) or re.search(r"\d{3}|[^\w .,'’()/-]", name)
            or "_" in name or len(re.findall(r"\d+", name)) > 1):
        return "Unnamed wreck"
    return clean_name(name)


def osm_role(shape,tags):
    seamark = tags.get("seamark:type","")
    if (re.search("buoy|beacon|mooring",seamark,re.I) or tags.get("man_made") in {"mooring","buoy"}
            or tags.get("scuba_diving:entry_point") == "yes"):
        return "marker or entry"
    if shape != "node":
        return "non-node; not a published site point"
    if seamark not in {"","wreck","hulk"}:
        return "source classifies another feature at this point"
    if tags.get("historic") == "wreck" or seamark == "wreck":
        return "wreck feature node"
    return "ambiguous role"


def source_point(r):
    try:
        x,y = float(r["lon"]),float(r["lat"])
    except (ValueError,TypeError,KeyError):
        return None
    return [x,y] if -180 <= x < 180 and -85 < y < 85 and (x or y) else None


def source_concern(r,tags):
    # Names, cargo manifests, nicknames and past service are not site warnings.
    warnings = {v.strip().casefold().replace("_"," ") for field in (tags.get("hazard",""),r.get("hazards",""))
                for v in field.split(";")}
    if warnings & {"radiation","radioactive","radioactive material"}:
        return "Source explicitly reports a radiological site hazard."
    if (warnings & {"explosives","unexploded ordnance","ordnance","uxo","minefield"}
            or tags.get("scuba_diving:dangers:explosives","").casefold() in {"yes","present","confirmed"}):
        return "Source explicitly reports an explosive site hazard."
    if (tags.get("landuse")=="military" or tags.get("military") in {
            "base","naval_base","airfield","barracks","range","danger_area","training_area","nuclear_explosion_site"}):
        return "Source classifies the feature as a military installation or range."
    if (tags.get("man_made") in {"pipeline","submarine_cable","offshore_platform"}
            or tags.get("seamark:type") in {"pipeline","cable_submarine"}):
        return "Source classifies the feature as infrastructure, not a historical wreck."
    warning = r"(?:(?:unexploded|live) (?:ordnance|munitions?|ammunition|bombs?)|uxo|radioactive (?:material|contamination))"
    for text in (r.get("hazards",""),r.get("description",""),tags.get("note",""),tags.get("description","")):
        for clause in re.split(r"[.;\n]",text):
            clause = re.sub(rf"\b(?:no(?: evidence of)?|without|cleared of|free of)\s+{warning}\b|"
                            rf"\b{warning}\s+(?:(?:is|was|were|has been|have been) )?not (?:found|present)\b",
                            "",clause,flags=re.I)
            if (re.search(rf"\b{warning}\b",clause,re.I)
                    and (clause.strip().casefold()==r.get("hazards","").strip().casefold()
                         or re.fullmatch(warning,clause.strip(),re.I)
                         or re.search(rf"\b(?:site hazard:|(?:site|wreck) (?:still )?contains|"
                                      rf"(?:survey|divers?) (?:found|observed|reported))\s+[^.;]{{0,40}}\b{warning}\b|"
                                      rf"\b{warning}\b\s+(?:(?:is|are|has been|have been) )?"
                                      rf"(?:present|remains?|confirmed|observed|found)\b",clause,re.I))):
                return "Source explicitly reports hazardous material at the site."
    return None


def identify(r, sub, tags):
    name = clean_name(r["name"])
    cc = (r.get("country_code") if sub else r["iso2"]) or ""
    url = r["source_ref"] if sub else r["osm_url"]
    oid = url.removeprefix("https://www.openstreetmap.org/") if url.startswith("https://www.openstreetmap.org/") else ""
    source = r["source"] if sub else "osm"
    key = r["id"] if sub else oid
    catalog = "submersion" if sub else "scubaGuide"
    desc = r.get("description", "")
    reason = r.get("reason", "").casefold()
    role = desc.split(",")[0]
    year = re.search(r"\blost ((?:1[4-9]|20)\d{2})\b", desc, re.I)
    year = int(year[1]) if year else None
    names = {n for n in (r["name"],*(n.strip() for k,v in tags.items() if k in {"name","official_name","alt_name","seamark:name"} or k.startswith("name:")
                                        for n in v.split(";"))) if n and clean_name(n)!="Unnamed wreck"}
    aliases = {norm(n) for n in names
               if n and clean_name(n) != "Unnamed wreck" and norm(n) and not GENERIC.fullmatch(norm(n))}
    qid = tags.get("wikidata") or (key.removeprefix("wikidata_") if source == "wikidata" else "")
    if not re.fullmatch(r"Q[1-9]\d*", qid):
        qid = ""
    register = r.get("kind") == "register"
    decision = r.get("status", "")
    # Read location/status evidence, not the values of arbitrary OSM tags.
    text = " ".join((name, desc, r.get("hazards",""), reason,
                     *(tags.get(k,"") for k in ("description","note","fixme","wreck:location","location_status","position_status"))))
    access = tags.get("access", "")
    veto = ""
    if (re.match(r"(business|facility|name of a business|french sports-facility)", reason)
        or (source in {"ukho","noaa_reefs","fwc","nms_ie"} and NONWRECK.fullmatch(role))
        or tags.get("wreck:type","").lower() in {"aircraft","airplane","plane","helicopter","drone","train","tractor","van",
                                                 "vehicle","motor_vehicle","freightcar","motorbike","digger","car","steam hoist"}
        or tags.get("military")=="tank"
        or tags.get("man_made") in {"pipeline","pier","mooring","offshore_platform"}
        or tags.get("seamark:type") in {"pipeline","cable_submarine","obstruction"}):
        veto = "non_wreck_or_unsubstantiated_reef"
    if (not sub and not (tags.get("historic") == "wreck" or tags.get("seamark:type") == "wreck"
                         or decision in {"listed","duplicate"})):
        veto = "unsubstantiated_feature"
    holds = set()
    position_status = {str(s.get(k,"")).strip().casefold() for s in (r,tags)
                       for k in ("position_status","location_status","wreck:location")}
    site_notes = "\n".join((reason,desc,tags.get("note",""),tags.get("description",""),tags.get("wreck:location","")))
    if WITHHOLDING.search(site_notes+"\n"+name) or (position_status | {decision}) & {"withheld","suppressed","redacted","not published"}:
        holds.add("publisher position withholding")
    concern = source_concern({"hazards":r.get("hazards","")} if source=="ukho" else r,tags)
    if concern:
        holds.add("DiveAtlas safety screen")
    location_notes = [reason.strip(),tags.get("wreck:location","").strip(),desc.strip()]
    uncertain = bool(any(UNCERTAIN.fullmatch(value) for value in location_notes) or
                     (position_status | {decision}) & {"withdrawn","removed","raised","disproved","unlocated","unknown"})
    non_site_point = bool(any(NON_SITE.fullmatch(value) for value in location_notes) or reason.startswith("on land") or source == "fknms"
                          or r.get("water") == "land" or r.get("water_type") == "land"
                          or tags.get("scuba_diving:entry_point") == "yes")
    ref = {"catalog":catalog, "lineage":source}
    mentions = [word for word in ("withdrawn","removed","raised","salvaged","unlocated","doubtful","war grave","protected historic wreck")
                if re.search(rf"\b{word}\b", text, re.I)]
    if tags.get("heritage") or "historic_wreck" in tags.get("seamark:restricted_area:category",""):
        mentions.append("heritage designation")
    if UNCERTAIN_CLASS.search(text):
        mentions.append("uncertain vessel classification")
    if mentions:
        ref["statusMentions"] = mentions
    if sub:
        ref.update(trust=r["trust"], kind="register" if register else "site")
    else:
        ref.update(decision=decision, osmVersion=int(r["osm_version"]))
        if reason and decision == "excluded":
            # Only publish known decision classes, not the publisher's free-text suffix.
            ref["decisionReason"] = next((label for label in (
                "no name", "hull shows above water", "visible at high tide", "on land", "visible at low tide",
                "access=no", "open ocean", "generic name only", "on the shoreline", "possible war grave",
                "access=private", "protected historic wreck") if reason.startswith(label)), "other publisher decision")
    feature_role = osm_role(oid.split("/",1)[0],tags) if oid else None
    identity_note = bool(re.search(r"\b(?:possibly|probably|presumed|(?:uncertain|doubtful|unconfirmed) identity|"
                                   r"identity (?:is )?(?:uncertain|unconfirmed)|unidentified)\b",text,re.I))
    if tags.get("verified","").casefold().startswith("no") or tags.get("wreck:location") == "estimate":
        ref.setdefault("statusMentions",[]).append("unverified or estimated source observation")
    return dict(raw=r, tags=tags, sub=sub, key=key, oid=oid, qid=qid, name=name, cc=cc, names=names, aliases=aliases, year=year,
                identity_note=identity_note, url=url,
                feature_role=feature_role,
                veto=veto, holds=holds, concern=concern, uncertain=uncertain, non_site_point=non_site_point,
                access=access, ref=ref, types=r.get("types",[]) if sub else [r["kind"]])


def catalogue(sub, scuba, *, observe_register, observations, register_notices, wikidata_sites, wikidata_points, inventory_sites):
    sg = {r["osm_url"]:r for r in scuba}
    rows = []
    for r in sub["sites"]:
        classified = r["source"]=="wikidata" and r["id"].removeprefix("wikidata_") in wikidata_sites
        if "wreck" in r.get("types", []) or classified:
            twin = sg.get(r["source_ref"], {})
            row = identify(r, True, json.loads(twin.get("tags_json","{}")))
            if classified and "wreck" not in row["types"]:
                row["types"] = [*row["types"],"wreck"]
                row["ref"]["classificationEvidence"] = "Wikidata: instance of shipwreck"
            if twin:
                decision = identify(twin, False, json.loads(twin["tags_json"]))
                if twin["kind"]!="wreck" and twin.get("status") == "excluded" and decision["veto"] == "non_wreck_or_unsubstantiated_reef":
                    row["veto"] = "publisher_nonwreck"
                row["holds"].update(decision["holds"])
                row["concern"] = row["concern"] or decision["concern"]
                row["uncertain"] |= decision["uncertain"]
                row["non_site_point"] |= decision["non_site_point"]
            rows.append(row)
    for r in scuba:
        if r["kind"] == "wreck":
            if r["osm_url"]!=f"https://www.openstreetmap.org/{r['osm_type']}/{r['osm_id']}":
                raise ValueError("Inconsistent source object identity")
            rows.append(identify(r, False, json.loads(r["tags_json"])))
    for row in rows:
        notices = register_notices.get(row["key"],set())
        if "publisher position withholding" in notices:
            row["holds"].add("publisher position withholding")
        if "survey reports hazardous material" in notices:
            row["holds"].add("DiveAtlas safety screen")
            row["concern"] = "The primary survey reports hazardous material at the site."
        row["survey_review"] = next((s for s in ("related register survey needs review","reported site condition unresolved")
                                     if s in notices),None)
        if row["oid"] and row["feature_role"] != "wreck feature node":
            row["non_site_point"] = True
    stats = {"inputWreckRows":dict(Counter(r["ref"]["catalog"] for r in rows)),
             "registerRows":sum(r["ref"].get("kind") == "register" for r in rows), "excludedRows":Counter(),
             "positionStatus":Counter(), "publicationHolds":Counter()}
    # Identity and safeguards precede any reading of numeric positions. Shared
    # publisher IDs, not matching names alone, propagate exclusions across sources.
    parent = list(range(len(rows)))
    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    def union(a,b):
        parent[find(b)] = find(a)
    ids, by_oid = {}, {}
    for i,r in enumerate(rows):
        if r["oid"]:
            by_oid[r["oid"]] = i
        keys = [("osm",r["oid"]),("wikidata",r["qid"])]
        for space, key in keys:
            if key:
                union(ids.setdefault((space,key),i), i)
    strong = parent.copy()
    possible_duplicates = []
    listings = defaultdict(list)
    for i,r in enumerate(rows):
        dup = r["raw"].get("duplicate_of","")
        if not dup:
            continue
        target = by_oid.get(dup.removeprefix("listing:osm:")) if dup.startswith("listing:osm:") else None
        if target is not None:
            other = rows[target]
            possible_duplicates.append((i,target))
            if r["cc"] == other["cc"] and r["aliases"] & other["aliases"] and not (
                    r["qid"] and other["qid"] and r["qid"] != other["qid"]):
                union(i,target)
            # A directory can use one listing for a multi-wreck dive. An
            # incompatible listing is not evidence against the feature's fix.
        elif dup.startswith(("site:","wreck:")) and r["aliases"]:
            listings[dup].append(i)
            for a in r["aliases"]:
                union(ids.setdefault(("guide",r["cc"],dup,a),i),i)
        elif dup.startswith("listing:osm:") and (target_row := sg.get("https://www.openstreetmap.org/"+dup[12:])) and (
                target_row["kind"] != "wreck" and r["raw"].get("status") == "duplicate"):
            # A dive-site listing may cover a larger area than the wreck.
            # Keep the reviewed wreck feature, never adopt the area's position.
            continue
    tentative = defaultdict(set)
    for i,r in enumerate(rows):
        if r["qid"]: tentative[find(i)].add(r["qid"])
    disputed = [i for i in range(len(rows)) if len(tentative[find(i)])>1]
    for i in disputed: parent[i] = strong[i]
    def groups():
        result = defaultdict(list)
        for i,r in enumerate(rows):
            result[find(i)].append(r)
        return result
    first = groups()
    roles = runpy.run_path(str(HERE/"review-wreck-source-roles.py"))
    token = roles["token_function"]()
    subjects = defaultdict(set)
    for group,members in first.items():
        for r in members:
            for subject in roles["subject_keys"](r["names"],r["cc"],token):
                subjects[subject].add(group)
    for o in observations:
        claim = roles["observation_claim"](o,token)
        if claim is None:
            continue
        subject,finding = claim
        matches = subjects.get(subject,set())
        if not matches:
            raise ValueError("An individual source observation could not be reconciled; no spatial export")
        for group in matches:
            for r in first[group]:
                if len(matches)!=1:
                    r["holds"].add("source condition identity unresolved")
                elif finding=="hull removed":
                    r["uncertain"] = True
                    r["ref"].setdefault("statusMentions",[]).append("hull removed")
                elif finding=="publisher withholds location":
                    r["holds"].add("publisher position withholding")
                else:
                    r["holds"].add("site-specific hazard under review" if finding=="condition under investigation" else "DiveAtlas safety screen")
                    r["concern"] = f"{finding.capitalize()} ({o['publisher']}, {o['publicationDate']})."
    # A possible alternate report of a restricted subject cannot supply a
    # fallback point. Uncertain cross-register identity is not a positive join.
    restricted = {group for group,members in first.items() if any(r["holds"] or r["survey_review"] or
                  "hull removed" in r["ref"].get("statusMentions",()) for r in members)}
    possible = [{find(a),find(b)} for a,b in possible_duplicates]
    possible.extend({find(i) for i in ii} for ii in listings.values())
    # Alias and publisher-duplicate links may form chains. A link can make
    # an alternate unsafe to publish without establishing that it is the hull.
    aliases = defaultdict(set)
    countries = {}
    for group,members in first.items():
        countries[group] = {r["cc"] for r in members if r["cc"]}
        for r in members:
            for a in r["aliases"]:
                aliases[a].add(group)
    links = defaultdict(set)
    for matches in (*subjects.values(),*possible,*aliases.values()):
        for i in matches:
            links[i].update(j for j in matches if i!=j and
                            (not countries[i] or not countries[j] or countries[i] & countries[j]))
    queue = list(restricted)
    while queue:
        for group in links[queue.pop()]-restricted:
            restricted.add(group)
            queue.append(group)
            for r in first[group]:
                r["holds"].add("source condition identity unresolved")

    for g in first.values():
        holds = {why for r in g for why in r["holds"]}
        protected = bool(holds)
        survey_review = any(r["survey_review"] for r in g)
        for r in g:
            r["protected"] = protected
            r["holds"] |= holds
            r["pos"] = None
            if protected or survey_review or r["non_site_point"] or r["veto"] or r["uncertain"]:
                continue
            # Geometry must come from the actual feature, never the guide, a
            # namesake, or a register area's centre. Reviews add evidence only.
            raw,ref = r["raw"],r["ref"]
            lineage = ref["lineage"]
            if lineage=="wikidata" and r["qid"] not in wikidata_points:
                r["register_only"],r["register_decision"] = True,"coordinate statement scope or current status unresolved"
                continue
            decision,survey = observe_register(r["key"]) if lineage=="ukho" else (None,None)
            if ref["lineage"] == "ukho" and not survey:
                # Numeric precision (including a previously published pin) is
                # not evidence that anyone observed a hull in a reported area.
                r["register_only"] = True
                r["register_decision"] = decision
                continue
            if survey:
                ref.update(survey)
                r["identity_note"] |= bool(survey.get("uncertainIdentification"))
            reef = lineage in {"fwc","noaa_reefs"} and re.search(
                r"\b(?:ship|vessel|barge|tug|tanker|boat|freighter)\b",raw.get("description","").split(",")[0],re.I)
            inventory_role = inventory_sites.get(r["key"]) if lineage in {"nms_ie","awois"} else None
            located_inventory = False
            if inventory_role:
                # Check the publisher's coordinates only after all restrictions
                # have propagated. Never use a different point as a fallback.
                coords,source = inventory_role
                point = source_point(raw)
                located_inventory = bool(point and all(abs(float(v)-x)<=0.00000051 for v,x in zip(coords,point)))
                if located_inventory:
                    ref["featureRole"] = source
                else:
                    r["register_only"],r["register_decision"] = True,"catalogue and observed position disagree"
            direct_site = bool(r["url"]) and lineage in {"research","curated","wikidata"} and ref.get("kind")=="site"
            if (survey or reef or located_inventory or direct_site or r["feature_role"]=="wreck feature node"
                    or lineage=="wikidata" and r["qid"] in wikidata_sites):
                r["pos"] = source_point(raw)
                r["invalid_point"] = r["pos"] is None
                if r["pos"] and raw.get("position_from")=="map":
                    ref["featureRole"] = "approximate site observation read from publisher map"
    # Consolidate only corroborated site observations across different
    # lineages. Same-name neighbours, co-located debris and different members
    # of one directory dive are not identities. Require mutual uniqueness.
    by_name = defaultdict(set)
    for group,g in first.items():
        if not any(r["pos"] for r in g):
            continue
        for r in g:
            for name in r["aliases"]:
                if r["cc"]:
                    by_name[(r["cc"],name)].add(group)
    neighbours = defaultdict(set)
    for same in by_name.values():
        for a in same:
            for b in same:
                if a>=b:
                    continue
                left,right = first[a],first[b]
                separate_origins = not ({r["ref"]["lineage"] for r in left} & {r["ref"]["lineage"] for r in right})
                def values(group,field):
                    return {r[field] for r in group if r[field]}
                if any(values(left,k) and values(right,k) and not values(left,k)&values(right,k) for k in ("qid","year")):
                    continue
                agree = separate_origins and any(distance(r["pos"],s["pos"])<=2 for r in left if r["pos"] for s in right if s["pos"])
                def dates(g):
                    result = set()
                    for r in g:
                        value = r["tags"].get("wreck:date_sunk") or r["ref"].get("reportedLossDate")
                        if value:
                            for fmt in ("%Y-%m-%d","%Y%m%d","%d %B %Y","%B %d, %Y"):
                                try:
                                    result.add(datetime.strptime(value,fmt).date())
                                    break
                                except ValueError:
                                    continue
                    return result
                if agree or dates(left)&dates(right):
                    neighbours[a].add(b)
                    neighbours[b].add(a)
    for a,others in neighbours.items():
        if len(others)==1 and neighbours[next(iter(others))]=={a}:
            union(a,next(iter(others)))
    first = groups()
    def primary_order(r):
        return (r["feature_role"] != "wreck feature node", r["sub"], not r["qid"], r["raw"].get("status") != "listed", r["key"])
    sites = []
    for g in first.values():
        veto = next((r["veto"] for r in g if r["veto"]), "")
        if veto:
            stats["excludedRows"][veto] += len(g)
            continue
        ordered = sorted(g,key=primary_order)
        p = next((r for r in ordered if r["pos"]), ordered[0])
        classification = min((r for r in g if r["types"]),key=lambda r:(not r["sub"],r["ref"].get("kind")=="register",r is not p,r["key"]))
        status = "approximate"
        pts = [r["pos"] for r in g if r["pos"]]
        if any(r["protected"] for r in g):
            status = "not published"
        elif survey_review := next((r["survey_review"] for r in g if r["survey_review"]),None):
            status = survey_review
        elif not pts:
            status = ("source point is not a wreck site" if all(r["non_site_point"] for r in g) else
                      "position not established" if any(r["uncertain"] for r in g) else
                      next((r["register_decision"] for r in g if r.get("register_only")),None) or
                      ("invalid source coordinate" if any(r.get("invalid_point") for r in g) else
                       "no source observation of a wreck-site point"))
        pinned = status == "approximate"
        record = {"name":p["name"] if pinned else nonspatial_name(p["name"]), "types":classification["types"], "positionStatus":status}
        holds = sorted({why for r in g for why in r["holds"]})
        if holds:
            record["publicationHolds"] = holds
            stats["publicationHolds"].update(holds)
            concerns = sorted({r["concern"] for r in g if r["concern"]})
            if concerns:
                record["siteConcernEvidence"] = concerns
        if pinned and (any(r["identity_note"] or r["uncertain"] for r in g)
                       or len({r["year"] for r in g if r["year"]})>1 or len({r["qid"] for r in g if r["qid"]})>1):
            record["identityNote"] = "Source identification or loss details are uncertain; the pin represents the observed wreck."
        if pinned and any(distance(p["pos"],q)>NEAR for q in pts):
            record["positionNote"] = "Published observations disagree. Only the attributed wreck-site observation is plotted."
        if p["cc"]:
            record["country"] = p["cc"]
        refs = []
        for r in g:
            ref = dict(r["ref"])
            if not pinned:
                ref = {k:v for k,v in ref.items() if k in {"catalog","lineage","trust","kind","decision",
                                                           "decisionReason","statusMentions"}}
            else:
                ref.update(id=r["key"],url=r["url"])
                if r["oid"] and r["non_site_point"]:
                    ref["featureRole"] = "not a wreck-site point"
                if not r["sub"]:
                    raw = r["raw"]
                    if raw.get("listing_url"): ref["listing"] = raw["listing_url"]
                    if re.fullmatch(r"(?:site|wreck):[a-z0-9-]+",raw.get("duplicate_of","")):
                        ref["guide"] = SG_URL.removesuffix("/spots")+"/"+raw["duplicate_of"].replace(":","/")
                        offset=re.search(r"\(([\d.]+) km\)",raw.get("reason",""))
                        if offset: ref["guideOffsetKm"] = float(offset[1])
            if ref not in refs: refs.append(ref)
        record["sources"] = refs
        record["typeSource"] = classification["key"] if pinned else classification["ref"]["catalog"]
        if pinned:
            record.update(id="osm:"+p["oid"] if p["oid"] else p["key"], position=p["pos"], positionSource=p["key"])
        access = sorted({r["access"] for r in g if r["access"] in {"no","private","permit","permissive","yes","customers","unknown"}})
        if access: record["sourceAccess"] = access
        years = sorted({r["year"] for r in g if r["year"]})
        if years: record["reportedLossYears"] = years
        stats["positionStatus"][status] += 1
        sites.append(record)
    collocated = defaultdict(list)
    for r in sites:
        if "position" in r:
            collocated[tuple(r["position"])].append(r)
    for cohort in collocated.values():
        if len(cohort)>1:
            for r in cohort:
                r["positionNote"] = "Distinct vessel records share this reported position; it does not resolve separate hulls."
    # Non-positional IDs are catalogue-local: never serialize source object IDs,
    # feature URLs, tags, original coordinates, geocoded names or spatial tile keys.
    for n,r in enumerate(sorted((s for s in sites if "position" not in s),key=lambda s:json.dumps(s,sort_keys=True)),1):
        r["id"] = f"record-{n:05}"
    stats["unplottedReasons"] = Counter(" + ".join(r.get("publicationHolds",[])) or r["positionStatus"]
                                       for r in sites if "position" not in r)
    stats.update(records=len(sites), pins=sum("position" in s for s in sites), mergedSourceRows=len(rows)-sum(stats["excludedRows"].values())-len(sites))
    return sorted(sites,key=lambda s:s["id"]),stats


def encoded(obj):
    return (json.dumps(obj,ensure_ascii=False,separators=(",",":"),allow_nan=False)+"\n").encode()


def dump(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encoded(obj))


def publication(sites, licences, extra_inputs):
    def public_record(site):
        if "position" in site:
            if site["positionStatus"]!="approximate" or site.get("publicationHolds") or site.get("siteConcernEvidence"):
                raise ValueError("A held record cannot carry a published position")
            return site
        # A name and condition-specific reason together form a subject lookup,
        # even without coordinates. Keep the specific reasons in aggregate QA.
        public = {k:site[k] for k in ("id","name","country","types","typeSource","sourceAccess","reportedLossYears")
                  if k in site}
        public["sources"] = [{k:v for k,v in ref.items() if k in {"catalog","lineage","trust","kind","decision",
                                                                   "decisionReason","statusMentions"}}
                             for ref in site["sources"]]
        public["positionStatus"] = "not published"
        return public
    return {"licence":"ODbL-1.0","licenceUrl":"https://opendatacommons.org/licenses/odbl/1-0/",
         "attribution":"Submersion and its credited source contributors; Scuba Guide; © OpenStreetMap contributors",
         "inputs":[{"publisher":"Submersion","release":"2026.11.18","url":SUB_URL,"sha256":SUB},
                   {"publisher":"Scuba Guide","url":SG_URL,"sha256":SG}, *extra_inputs],
         "sourceLicences":licences,"sites":[public_record(s) for s in sites]}


def write_candidate(directory, catalogue, stats):
    if hashlib.sha256(encoded(catalogue)).hexdigest()!=RELEASED_CATALOGUE:
        raise ValueError("Spatial publication differs from the verified edition")
    sites = catalogue["sites"]
    directory.mkdir(parents=True, exist_ok=False)
    tiles=defaultdict(list)
    def cell(pos,span):
        return math.floor((pos[0]+180)/span),math.floor((pos[1]+90)/span)
    pins=[s for s in sites if "position" in s]
    for level,span,spacing in (("overview",60,20),("regional",10,2),("points",1,0)):
        seen=set()
        for s in sorted(pins,key=lambda s:(not any("guide" in r for r in s["sources"]),s["id"])):
            if spacing:
                k=cell(s["position"],spacing)
                if k in seen: continue
                seen.add(k)
            x,y=cell(s["position"],span)
            tiles[f"{level}/{x}_{y}"].append(s)
    for k,data in tiles.items(): dump(directory/f"{k}.json",data)
    dump(directory/"index.json",{"cells":{level:sorted(k.split("/")[1] for k in tiles if k.startswith(level+"/"))
                                        for level in ("points","regional","overview")}})
    dump(directory/"wrecks.json",catalogue)
    dump(directory/"selection.json",stats)


def compare_release(baseline, sites):
    former = [s for s in baseline["sites"] if "position" in s]
    current = [s for s in sites if "position" in s]
    def keys(s):
        return {(r["catalog"],r["id"]) for r in s["sources"] if r.get("id")}
    def reconcile(a,b):
        owners = {key:s["id"] for s in b for key in keys(s)}
        counts = [len({owners[k] for k in keys(s) if k in owners}) for s in a]
        return [s for s,n in zip(a,counts) if not n],sum(n>1 for n in counts)
    def lineages(records):
        return Counter(next(r["lineage"] for r in s["sources"] if r["id"]==s["positionSource"]) for s in records)
    held = {(s.get("country"),norm(s["name"])) for s in baseline["sites"] if
            s.get("publicationHolds") and norm(s["name"]) and not GENERIC.fullmatch(norm(s["name"]))}
    added,merged = reconcile(current,former)
    removed,split = reconcile(former,current)
    return {"formerPins":len(former),"provisionalPoints":len(current),
            "newWithoutFormerSource":lineages(added),"formerWithoutCurrentSource":lineages(removed),
            "formerWithMultipleCurrentRecords":split,"currentWithMultipleFormerRecords":merged,
            "priorWithholdingOrConditionNameOverlaps":sum((s.get("country"),norm(s["name"])) in held for s in current)}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("open_json",type=Path)
    parser.add_argument("scuba_csv",type=Path,nargs="?",help="Required except for the nonspatial UKHO condition review")
    parser.add_argument("--conditions",type=Path,default=HERE/"evidence"/"source-condition-observations.json",
                        help="Complete nonspatial source observation corpus for the verified comparison")
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--output", type=Path, help="Reserved for a verified spatial edition; candidate export is blocked")
    mode.add_argument("--review-only", action="store_true", help="Report final decision counts and digest without exporting any positions or source IDs")
    mode.add_argument("--review-source-roles", action="store_true",
                      help="Compare source-native roles with v11, without applying the v11 overrides or exporting locations")
    mode.add_argument("--review-conditions",action="store_true",help="Count primary survey assertions without evaluating any fix")
    args=parser.parse_args()
    register = runpy.run_path(str(HERE/"reconcile-wreck-register.py"))
    if args.review_conditions:
        print(json.dumps(register["condition_review"](args.open_json.read_bytes()),indent=2))
        return
    if args.scuba_csv is None:
        parser.error("The Scuba Guide input is required for catalogue modes")
    try:
        register["require_condition_coverage"]()
    except ValueError as exc:
        parser.error(str(exc))
    evidence = args.conditions.read_bytes().replace(b"\r\n",b"\n")
    if hashlib.sha256(evidence).hexdigest()!=CONDITION_SHA:
        parser.error("The full review corpus is required; supply the matching nonspatial source file with --conditions. "
                     "Do not substitute the earlier partial observations.")
    if args.review_source_roles:
        review = runpy.run_path(str(HERE/"review-wreck-source-roles.py"))["review"]
        print(json.dumps(review(args.open_json,args.scuba_csv,args.conditions),indent=2,sort_keys=True))
        return
    for path,digest in ((args.open_json,SUB),(args.scuba_csv,SG)):
        if hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
            parser.error(f"{path.name}: release changed; review before publishing")
    # Keep notices private, including when there are two reports for one casualty.
    sub=json.loads(args.open_json.read_bytes())
    publisher = runpy.run_path(str(HERE/"wreck-publisher-roles.py"))
    inventory,additional,derived = publisher["inventories"](sub,WITHHOLDING,source_concern,register["site_notices"])
    _,notices,observe = register["prepare"](args.open_json.read_bytes(),derived)
    for key,conditions in additional.items():
        notices[key].update(conditions)
    wiki,wiki_points,wiki_digest = publisher["wiki_roles"](sub)
    with args.scuba_csv.open(encoding="utf-8-sig",newline="") as f:
        guide = list(csv.DictReader(line for line in f if not line.startswith("#")))
    sites,stats=catalogue(sub,guide,observe_register=observe,observations=json.loads(evidence),
                         register_notices=notices,wikidata_sites=wiki,wikidata_points=wiki_points,inventory_sites=inventory)
    release = publication(sites,sub["metadata"]["sources"],[
        {"publisher":"UK Hydrographic Office","licence":"OGL-UK-3.0","sha256":register["DIGEST"]},
        {"publisher":"National Monuments Service, Ireland","licence":"CC-BY-4.0","sha256":publisher["NMS_SHA"]},
        {"publisher":"NOAA Office of Coast Survey","sha256":publisher["AWOIS_SHA"]},
        {"publisher":"Wikidata contributors (shipwreck classifications)","licence":"CC0-1.0","sha256":wiki_digest},
        {"publisher":"Attributed nonspatial source conditions","sha256":hashlib.sha256(evidence).hexdigest()}])
    baseline = (ROOT.parent/"v11-20261213"/"wrecks.json").read_bytes().replace(b"\r\n",b"\n")
    if hashlib.sha256(baseline).hexdigest()!=RELEASED_CATALOGUE:
        raise ValueError("Unexpected comparison edition")
    print(json.dumps({"spatialExport":False,"provisional":stats,"comparison":compare_release(json.loads(baseline),sites),
                      "comparisonSha256":hashlib.sha256(encoded(release)).hexdigest()},indent=2))


if __name__=="__main__":
    main()
