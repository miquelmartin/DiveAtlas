"""Build the general Wrecks catalogue from the two pinned open databases."""
import argparse
import csv
import hashlib
import json
import math
import re
import runpy
import subprocess
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent / "chart" / "wreck-dives" / "v4-20261211"
SUB = "42ae18be44c4fd64e4dbcb675eaaf399b733a5ddea1fecd235783b4a667f19d7"
SG = "5399813a7b88f4503eea2954c54324d476c3db9c6c42fdac6ca91a996dca4021"
RELEASED_CATALOGUE = "a28b168ba396c41562637036983dc9a7aea7ba0a6e6f7400824a974e89f603ef"
SUB_URL = "https://github.com/submersion-app/site-catalogue"
SG_URL = "https://scuba.guide/spots"
SCAPA = dict(zip(("dresden", "coln", "karlsruhe", "brummer", "kronprinz wilhelm", "markgraf", "konig"),
                 ("Dresden", "Cöln", "Karlsruhe", "Brummer", "Kronprinz Wilhelm", "Markgraf", "König")))
PERMIT = "https://www.orkneyharbours.com/documents/dive-permit-request"
HISTORY = "https://scapaflowwrecks.com/wrecks/"
SCREENED_EDITIONS = (
    (ROOT / "wrecks.json", "c04db224d488c369e16f7914a4e0ff1e454a6e2341649979dd46eb1faef84e76"),
    (ROOT.parent / "sources" / "wikidata-great-lakes-20261211.json", "a47f20cf786280db8bebf781bfc4017fe5ffcd2484bab793f5a386dfa38edc6b"),
    (ROOT.parent / "sources" / "catalogue-site-observations-20261211.json", "3ff1b9fdeb6124c7de889489930ad9cc6d6f0c9ef2c575b9bb1486e29edad2a7"),
)
NEAR = 300  # metres; flag materially different observations, never average them
SENSITIVE = re.compile(r"\b(?:ammunition|munitions?|ordnance|uxo|explosives?|unexploded|warheads?|"
                       r"weapons? dump|bombs|torpedoes|torpedos|missiles|minefield|depth charges?|"
                       r"(?:naval|military|submarine|missile)[ -](?:base|facility|installation|range)|"
                       r"firing[ -]range|chemical weapons?|radioactive|radiation|"
                       r"subsea (?:power|communications?)|pipeline|submarine cable)\b", re.I)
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
    s = re.sub(r"\b(?:wreck of the|wreck of|shipwreck|wreck|wrack|wrak|ss|mv|ms|mfv|sv)\b", " ", s.replace(".", ""))
    key = " ".join(re.findall(r"\w+", s))
    return {"countesse of erne": "countess of erne"}.get(key, key)


def distance(a, b):
    lon, lat = map(math.radians, a)
    x, y = map(math.radians, b)
    return 12742000 * math.asin(min(1, math.sqrt(math.sin((y-lat)/2)**2 +
                        math.cos(lat)*math.cos(y)*math.sin((x-lon)/2)**2)))


def published_geometry(*editions):
    """Only site observations from a reviewed, compatible publication enter the join."""
    if any(edition["licence"] not in {"ODbL-1.0","CC0-1.0"} for edition in editions):
        raise ValueError("Incompatible geometry partition licence")
    points, identities, refs, site_ids = {}, {}, {}, set()
    for site in (site for edition in editions for site in edition["sites"]):
        if "position" not in site:
            continue
        x, y = site["position"]
        if (site["positionStatus"] != "approximate" or not (x or y)
                or not all(type(v) in {int,float} and math.isfinite(v) for v in (x,y))
                or not (-180 <= x < 180 and -85 < y < 85)):
            raise ValueError("Invalid published position")
        if not site["id"] or site["id"] in site_ids:
            raise ValueError("Duplicate or missing published site identity")
        site_ids.add(site["id"])
        primary = []
        for ref in site["sources"]:
            if not ref.get("id"):
                continue
            key = (ref["catalog"], ref["id"])
            if ref["catalog"] not in {"submersion","scubaGuide"}:
                raise ValueError("Unrecognised geometry source catalogue")
            if identities.setdefault(key, site["id"]) != site["id"]:
                raise ValueError("Conflicting published identity")
            refs[key] = ref
            if ref["id"] == site["positionSource"]:
                primary.append(key)
        if len(primary) != 1 or primary[0] in points:
            raise ValueError("Missing or ambiguous position provenance")
        points[primary[0]] = [x, y]
    return points, identities, refs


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
    if tags.get("historic") == "wreck" or seamark == "wreck":
        return "wreck feature node"
    return "ambiguous role"


def source_point(r):
    try:
        x,y = float(r["lon"]),float(r["lat"])
    except (ValueError,TypeError,KeyError):
        return None
    return [x,y] if -180 <= x < 180 and -85 < y < 85 and (x or y) else None


def historical_review_text(text):
    """Ignore historical manifest descriptions, not warnings about the wreck."""
    parts = re.split(r"(?<=[.!?;])\s+|\n+",text)
    manifest = re.compile(r"(?:^\s*\|?\s*(?:ship[ _])?cargo\s*[=:]|\b(?:cargo of|"
                          r"(?:was |had been )?(?:carrying(?!\s+(?:out|on)\b)|laden with|loaded with)|carried a (?:load|cargo) of)\b)",re.I)
    site = re.compile(r"\b(?:today|currently|still|remain(?:s|ing)? (?:on|in|aboard|at)|"
                      r"visible|observed|found|seen|present|aboard the wreck|on (?:the )?(?:wreck|seabed)|"
                      r"(?:(?:the )?wreck|divers?|survey\w*) (?:contains?|found|reports?|confirmed)|"
                      r"contaminat\w*|leak\w*|withheld|restricted|exclusion|clearance)\b",re.I)
    return " ".join(part if not (m:=manifest.search(part)) or site.search(part)
                    else part[:m.start()] for part in parts)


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
            if re.fullmatch(rf"(?:(?:the (?:wreck|site) (?:still )?contains|site hazard:) )?{warning}"
                            rf"(?: (?:is present|present|remains?|confirmed|has been found))?"
                            rf"(?: (?:aboard|on (?:board|site|the wreck)|at the site))?",clause.strip(),re.I):
                return "Source explicitly reports hazardous material at the site."
    return None


def match_site_reviews(guide,reviews):
    # Resolve a bibliographic assessment to one object in the pinned edition.
    # Fail on namesakes; never publish the object ID, URL or a spatial key.
    matched = {}
    for review in reviews:
        rows = [r for r in guide if r["kind"]=="wreck" and r["name"]==review["name"]
                and r["iso2"]==review["country"] and r["osm_type"]==review["shape"]]
        if len(rows)!=1:
            raise ValueError(f"Unmatched or ambiguous casualty assessment: {review['name']}")
        if not review["citation"] or not review["finding"] or EMBEDDED.search(review["finding"]+" "+review["citation"]):
            raise ValueError(f"Expected nonspatial evidence and citation for {review['name']}")
        oid = rows[0]["osm_type"]+"/"+rows[0]["osm_id"]
        if oid in matched or review["status"] not in {"documented","under review"}:
            raise ValueError("Invalid casualty assessment")
        matched[oid] = review
    return matched


def identify(r, sub, tags, published_ids):
    name = clean_name(r["name"])
    cc = (r.get("country_code") if sub else r["iso2"]) or ""
    url = r["source_ref"] if sub else r["osm_url"]
    oid = url.removeprefix("https://www.openstreetmap.org/") if url.startswith("https://www.openstreetmap.org/") else ""
    source = r["source"] if sub else "osm"
    key = r["id"] if sub else oid
    catalog = "submersion" if sub else "scubaGuide"
    screened_identity = (catalog,key) in published_ids
    desc = r.get("description", "")
    reason = r.get("reason", "").casefold()
    role = desc.split(",")[0]
    year = re.search(r"\blost ((?:1[4-9]|20)\d{2})\b", desc, re.I)
    year = int(year[1]) if year else None
    aliases = {norm(n) for n in (name, tags.get("name:en",""), *tags.get("alt_name","").split(";"))
               if n and clean_name(n) != "Unnamed wreck" and norm(n) and not GENERIC.fullmatch(norm(n))}
    qid = tags.get("wikidata") or (key.removeprefix("wikidata_") if source == "wikidata" else "")
    if not re.fullmatch(r"Q[1-9]\d*", qid):
        qid = ""
    fleet_name = norm(name).removeprefix("sms ")
    context = " ".join((r.get("region", ""), desc, r.get("duplicate_of",""), tags.get("description","")))
    fleet = (fleet_name if cc == "GB" and fleet_name in SCAPA
             and re.search(r"scapa|orkney|orkaden", context, re.I)
             and (norm(name).startswith("sms ") or year == 1919 or re.search(r"high seas fleet|hochseeflotte",context,re.I))
             else "")
    if fleet:
        aliases.add(fleet)
    register = r.get("kind") == "register"
    decision = r.get("status", "")
    # Read location/status evidence, not the values of arbitrary OSM tags.
    text = " ".join((name, desc, r.get("hazards",""), reason,
                     *(tags.get(k,"") for k in ("description","note","fixme","wreck:location","location_status","position_status"))))
    access = tags.get("access", "")
    veto = ""
    if (re.match(r"(business|facility|name of a business|french sports-facility)", reason)
        or NONWRECK.fullmatch(role) and not (role.casefold()=="drill vessel/rig" and screened_identity)
        or re.search(r"\b(?:not a wreck|disproved|duplicate in error|erroneous identification)\b", desc, re.I)
        or re.search(r"\b(?:aircraft wreck|airplane|aeroplane|helicopter|plane wreck|bomber wreck)\b",name,re.I)
        or tags.get("wreck:type","").lower() in {"aircraft","airplane","plane","helicopter","drone","train","tractor","van",
                                                 "vehicle","motor_vehicle","freightcar","motorbike","digger","car","steam hoist"}
        or tags.get("military")=="tank"
        or tags.get("man_made") in {"pipeline","pier","mooring","offshore_platform"}
        or tags.get("seamark:type") in {"pipeline","cable_submarine","obstruction"}
        or (source in {"noaa_reefs", "fwc"} and not re.search(r"\b(?:ship|vessel|barge|tug|tanker|boat|freighter)\b", role+" "+name,re.I))):
        veto = "non_wreck_or_unsubstantiated_reef"
    if (not sub and not (tags.get("historic") == "wreck" or tags.get("seamark:type") == "wreck"
                         or decision in {"listed","duplicate"})):
        veto = "unsubstantiated_feature"
    holds = set()
    position_status = {str(s.get(k,"")).strip().casefold() for s in (r,tags)
                       for k in ("position_status","location_status")}
    if WITHHOLDING.search(text) or (position_status | {decision}) & {"withheld","suppressed","redacted","not published"}:
        holds.add("publisher position withholding")
    concern = source_concern(r,tags)
    if concern:
        holds.add("DiveAtlas safety screen")
    uncertain = bool(UNCERTAIN.search(text) or (position_status | {decision}) & {"withdrawn"}
                     or "unknown" in position_status
                     or re.search(r"(?:^|[,;])\s*(?:raised|removed)\b", desc, re.I))
    non_site_point = bool(NON_SITE.search(text) or r.get("position_from") == "map" or source == "fknms"
                          or r.get("water") == "land" or r.get("water_type") == "land"
                          or tags.get("scuba_diving:entry_point") == "yes" or re.search(r"\b(?:mooring|buoy)\b",name,re.I))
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
    return dict(raw=r, tags=tags, sub=sub, key=key, oid=oid, qid=qid, name=name, cc=cc, aliases=aliases, year=year, fleet=fleet,
                identity_note=identity_note, url=url,
                feature_role=feature_role,
                veto=veto, holds=holds, concern=concern, uncertain=uncertain, non_site_point=non_site_point,
                access=access, ref=ref, types=r.get("types",[]) if sub else [r["kind"]])


def catalogue(sub, scuba, *, geometry, surveys, contexts, histories=None, site_reviews=(), register_notices=None):
    points, published_ids, public_refs = geometry
    histories = histories or {}
    reviews = match_site_reviews(scuba,site_reviews)
    sg = {r["osm_url"]:r for r in scuba}
    documented = {other:oid for oid,ctx in contexts.items() for other in ctx.get("alsoReports",[])}
    statements = {s["id"]:s for ctx in contexts.values() if (s := ctx.get("pointStatement"))}
    rows = []
    for r in sub["sites"]:
        if "wreck" in r.get("types", []) or r["id"] in statements and r["source"]=="wikidata":
            twin = sg.get(r["source_ref"], {})
            row = identify(r, True, json.loads(twin.get("tags_json","{}")), published_ids)
            if twin:
                decision = identify(twin, False, json.loads(twin["tags_json"]), published_ids)
                if twin["kind"]!="wreck" and twin.get("status") == "excluded" and decision["veto"] == "non_wreck_or_unsubstantiated_reef":
                    row["veto"] = "publisher_nonwreck"
                row["holds"].update(decision["holds"])
                row["concern"] = row["concern"] or decision["concern"]
                row["uncertain"] |= decision["uncertain"]
                row["non_site_point"] |= decision["non_site_point"]
            rows.append(row)
    for r in scuba:
        if r["kind"] == "wreck":
            rows.append(identify(r, False, json.loads(r["tags_json"]), published_ids))
    for row in rows:
        notices = (register_notices or {}).get(row["key"],set()) if row["ref"]["lineage"]=="ukho" else set()
        if "publisher position withholding" in notices:
            row["holds"].add("publisher position withholding")
        if "survey reports hazardous material" in notices:
            row["holds"].add("DiveAtlas safety screen")
            row["concern"] = "The primary survey reports hazardous material at the site."
        row["survey_review"] = next((s for s in ("individual site review pending","related register survey needs review","survey material needs interpretation")
                                     if s in notices),None)
        if review := reviews.get(row["oid"]):
            row["concern"] = f"{review['finding']} ({review['citation']})"
            row["holds"].add("site-specific hazard under review" if review["status"]=="under review" else "DiveAtlas safety screen")
        if row["oid"] and row["feature_role"] != "wreck feature node":
            row["non_site_point"] = True
        if contexts.get(row["oid"],{}).get("publication")=="not the hull position":
            row["non_site_point"] = True
        if contexts.get(row["oid"],{}).get("publication")=="removed":
            row["uncertain"] = True
            row["ref"].setdefault("statusMentions",[]).append("hull removed")
        # A safety finding about this particular casualty, not the separate
        # land record or a rule about wartime merchant ships generally.
        if row["cc"]=="EG" and norm(row["name"])=="thistlegorm":
            row["holds"].add("DiveAtlas safety screen")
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
        keys = [("osm",r["oid"]),("wikidata",r["qid"]),("documented fleet identity",r["fleet"]),
                ("documented vessel",contexts.get(r["oid"],{}).get("identity")),
                ("related source observation",documented.get(r["key"]) or (r["oid"] if contexts.get(r["oid"],{}).get("alsoReports") else "")),
                ("published",published_ids.get((r["ref"]["catalog"],r["key"])))]
        for space, key in keys:
            if key:
                union(ids.setdefault((space,key),i), i)
    distinct_tugs = {"node/13614878294","node/4159831345"}
    for i,r in enumerate(rows):
        dup = r["raw"].get("duplicate_of","")
        if not dup:
            continue
        target = by_oid.get(dup.removeprefix("listing:osm:")) if dup.startswith("listing:osm:") else None
        if target is not None:
            other = rows[target]
            if r["cc"] == other["cc"] and r["aliases"] & other["aliases"] and not (
                    r["qid"] and other["qid"] and r["qid"] != other["qid"]):
                union(i,target)
            elif {r["oid"],other["oid"]} != distinct_tugs:
                r["uncertain"] = True
        elif dup.startswith(("site:","wreck:")) and r["aliases"]:
            for a in r["aliases"]:
                union(ids.setdefault(("guide",r["cc"],dup,a),i),i)
        elif dup.startswith("listing:osm:") and (target_row := sg.get("https://www.openstreetmap.org/"+dup[12:])) and (
                target_row["kind"] != "wreck" and r["raw"].get("status") == "duplicate"):
            # A dive-site listing may cover a larger area than the wreck.
            # Keep the reviewed wreck feature, never adopt the area's position.
            continue
        else:
            r["uncertain"] = True
    def groups():
        result = defaultdict(list)
        for i,r in enumerate(rows):
            result[find(i)].append(r)
        return result
    first = groups()
    def published_identity(r):
        return published_ids.get((r["ref"]["catalog"],r["key"]))

    for g in first.values():
        holds = {why for r in g for why in r["holds"]}
        protected = bool(holds)
        survey_review = any(r["survey_review"] for r in g)
        register_context = next((surveys[r["key"]].get("evidence") for r in g
                                 if r["ref"]["lineage"]=="ukho" and r["key"] in surveys),None)
        for r in g:
            r["protected"] = protected
            r["holds"] |= holds
            key = (r["ref"]["catalog"],r["key"])
            r["pos"] = None
            if protected or survey_review or r["non_site_point"] or r["veto"] or r["uncertain"]:
                continue
            # Geometry must come from the actual feature, never the guide, a
            # namesake, or a register area's centre. Reviews add evidence only.
            raw,ref = r["raw"],r["ref"]
            checked = contexts.get(r["oid"],{})
            survey = surveys.get(r["key"])
            if ref["lineage"] == "ukho" and not survey:
                # Numeric precision (including a previously published pin) is
                # not evidence that anyone observed a hull in a reported area.
                r["register_only"] = True
                continue
            if survey:
                ref.update(survey)
                r["identity_note"] |= bool(survey.get("uncertainIdentification"))
            if checked.get("evidence"):
                ref["evidence"] = checked["evidence"]
            reef = ref["lineage"] in {"fwc","noaa_reefs"} and re.search(
                r"\b(?:ship|vessel|barge|tug|tanker|boat|freighter)\b",raw.get("description","").split(",")[0],re.I)
            if st := statements.get(r["key"]):
                if ref["lineage"]!="wikidata" or r["key"] not in documented or source_point(raw)!=st["position"]:
                    raise ValueError("Reviewed coordinate statement differs from the pinned observation")
                r["pos"] = source_point(raw)
                ref.update(statement=st["statement"],precisionDegrees=st["precisionDegrees"],
                           evidence=contexts[documented[r["key"]]]["evidence"])
                r["url"] = st["url"]
            elif survey:
                # The primary register was compared to this exact snapshot,
                # not to a potentially stale point in a previous edition.
                r["pos"] = source_point(raw)
            elif key in points:
                r["pos"] = points[key]
            elif reef:
                r["pos"] = source_point(raw)
            elif r["feature_role"] == "wreck feature node":
                # The node supplies the geometry. Its entire cargo field is
                # irrelevant to the site role; specific hazard claims are
                # screened separately, before any geometry is consulted.
                evidence = histories.get(r["oid"]) or register_context
                if checked.get("publication")!="site" and not evidence:
                    r["context_unresolved"] = True
                    continue
                if evidence:
                    ref.setdefault("evidence",evidence)
                r["pos"] = source_point(raw)
                r["invalid_point"] = r["pos"] is None
    def primary_order(r):
        return (r["feature_role"] != "wreck feature node", r["sub"], r["raw"].get("status") != "listed", r["key"])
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
                      "register position not verified for publication" if any(r.get("register_only") for r in g) else
                      "invalid source coordinate" if any(r.get("invalid_point") for r in g) else
                      "independent site context unresolved" if any(r.get("context_unresolved") for r in g) else
                      "no screened site position")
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
        if pinned and (note := contexts.get(p["oid"] or documented.get(p["key"]),{}).get("observationNote")):
            record["positionNote"] = note
        if p["cc"]:
            record["country"] = p["cc"]
        refs = []
        for r in g:
            ref = dict(r["ref"])
            known = public_refs.get((r["ref"]["catalog"],r["key"]))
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
                if known: ref.update({k:known[k] for k in ("id","url","website","listing","guide","guideOffsetKm",
                                                 "statement","precisionDegrees","evidence","nationalRegisterId","surveyEvidence",
                                                 "positionMethod","vesselType","casualtyEvidence") if k in known and k not in ref})
            if ref not in refs: refs.append(ref)
        record["sources"] = refs
        record["typeSource"] = classification["key"] if pinned else classification["ref"]["catalog"]
        if pinned:
            record.update(id=published_identity(p) or ("osm:"+p["oid"] if p["oid"] else p["key"]), position=p["pos"], positionSource=p["key"])
        access = sorted({r["access"] for r in g if r["access"] in {"no","private","permit","permissive","yes","customers","unknown"}})
        if access: record["sourceAccess"] = access
        years = sorted({r["year"] for r in g if r["year"]})
        if years: record["reportedLossYears"] = years
        fleet = next((r["fleet"] for r in g if r["fleet"]),None)
        if fleet:
            record.update(name="SMS "+SCAPA[fleet], history=HISTORY, accessReference=PERMIT,
                          accessNote="Harbour permit includes owner permission." if fleet in {"dresden","coln","brummer"}
                          else "Separate owner permission required in addition to harbour permission.")
            if years and years != [1919]:
                record["identityNote"] = "The fleet was scuttled in 1919; a source loss date disagrees."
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


def write_candidate(directory, sites, stats, licences, extra_inputs=()):
    catalogue = {"licence":"ODbL-1.0","licenceUrl":"https://opendatacommons.org/licenses/odbl/1-0/",
         "attribution":"Submersion and its credited source contributors; Scuba Guide; © OpenStreetMap contributors",
         "inputs":[{"publisher":"Submersion","release":"2026.11.18","url":SUB_URL,"sha256":SUB},
                   {"publisher":"Scuba Guide","url":SG_URL,"sha256":SG}, *extra_inputs],
         "sourceLicences":licences,"sites":sites}
    if hashlib.sha256(encoded(catalogue)).hexdigest()!=RELEASED_CATALOGUE:
        raise ValueError("Spatial output is limited to exact v11 reproduction; the source-role comparison is counts only")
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


def screened_editions():
    editions = []
    for path, digest in SCREENED_EDITIONS:
        data = path.read_bytes().replace(b"\r\n",b"\n")
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"{path.name}: screened geometry changed; verify scope and provenance")
        editions.append(json.loads(data))
    return editions


def extra_inputs():
    # Give the archival digest, not a bulk download of superseded observations.
    return [{"publisher":publisher,"licence":licence,"sha256":digest}
            for (_,digest),(publisher,licence) in zip(SCREENED_EDITIONS[1:], (
                ("Wikidata contributors","CC0-1.0"),
                ("Submersion, Scuba Guide, UKHO, OpenStreetMap contributors; survey metadata: EMODnet / AND-International",
                 "ODbL-1.0; UKHO: OGL-3.0; EMODnet attributes: CC-BY-4.0")))]


def reviewed_register(verified,primary,notices,sub):
    observed = verified["records"]
    fingerprint = hashlib.sha256(json.dumps(observed,sort_keys=True,separators=(",",":")).encode()).hexdigest()
    review = primary["spatialReview"]
    if (verified["allRegisterDecisions"] != primary["allRegisterDecisions"]
            or fingerprint != review["observedEvidenceSha256"]
            or any(observed.get(k) != v for k,v in primary["records"].items())):
        raise ValueError("Register reconciliation differs from the reviewed edition")
    omitted = observed.keys() - primary["records"].keys()
    non_sites = {r["id"] for r in sub["sites"] if r["id"] in omitted and identify(r,True,{}, {})["non_site_point"]}
    pending = omitted - non_sites
    if review["pendingIndividualReviews"] != len(pending) or review["notSitePoints"] != len(non_sites):
        raise ValueError("Unaccounted individual publication review")
    for k in pending:
        notices.setdefault(k,set()).add("individual site review pending")
    return {k:{**v,"evidence":primary["source"]+"?f=pjson"} for k,v in primary["records"].items()}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("open_json",type=Path)
    parser.add_argument("scuba_csv",type=Path)
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--output", type=Path, help="New directory for exact reproduction of the released v11 catalogue")
    mode.add_argument("--review-only", action="store_true", help="Report register decision counts without exporting any positions or source IDs")
    mode.add_argument("--review-source-roles", action="store_true",
                      help="Compare source-native roles with v11, without applying the v11 overrides or exporting locations")
    args=parser.parse_args()
    if args.review_source_roles:
        review = runpy.run_path(str(HERE/"review-wreck-source-roles.py"))["review"]
        print(json.dumps(review(args.open_json,args.scuba_csv),indent=2,sort_keys=True))
        return
    if args.output and args.output.exists():
        parser.error("output already exists")
    for path,digest in ((args.open_json,SUB),(args.scuba_csv,SG)):
        if hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
            parser.error(f"{path.name}: release changed; review before publishing")
    # Keep notices private, including when there are two reports for one casualty.
    register = runpy.run_path(str(HERE/"reconcile-wreck-register.py"))
    verified,notices = register["reconcile"](args.open_json.read_bytes(),set())
    if args.review_only:
        print(json.dumps(verified["allRegisterDecisions"],indent=2))
        return
    primaryfile = ROOT.parent/"sources"/"ukho-site-evidence-v11-20261213.json"
    primarydata = primaryfile.read_bytes().replace(b"\r\n",b"\n")
    primarydigest = hashlib.sha256(primarydata).hexdigest()
    if primarydigest != "59e0da7ebcbc23a3cf044c180e3917506e595ccaf41a5cf93ffbfec163557e86":
        raise ValueError("Primary register evidence changed; review the new projection")
    primary = json.loads(primarydata)
    sub=json.loads(args.open_json.read_bytes())
    surveys = reviewed_register(verified,primary,notices,sub)
    geometry = published_geometry(*screened_editions())
    surveyfile = ROOT.parent/"sources"/"survey-attributes-v11-20261213.json"
    data = surveyfile.read_bytes().replace(b"\r\n",b"\n")
    digest = hashlib.sha256(data).hexdigest()
    if digest != "82231154db45709671964e72104f959c215986f90b09411102a7fcca0e555359":
        raise ValueError("Survey attributes changed; review the new projection")
    emodnet = json.loads(data)
    if not emodnet["records"].keys() <= surveys.keys():
        raise ValueError("Secondary survey references an unapproved primary observation")
    for k in emodnet["records"]:
        surveys[k]["alsoReportedBy"] = emodnet["source"]
    context = json.loads((HERE/"wreck-site-context.json").read_bytes())
    contexts = {}
    for entry in context:
        for oid in entry["objects"]:
            if oid in contexts:
                raise ValueError(f"Duplicate reviewed object {oid}")
            contexts[oid] = entry
    with args.scuba_csv.open(encoding="utf-8-sig",newline="") as f:
        guide = list(csv.DictReader(line for line in f if not line.startswith("#")))
    if not set(contexts) <= {r["osm_type"]+"/"+r["osm_id"] for r in guide}:
        raise ValueError("Reviewed feature is absent from the pinned extract")
    historyfile = ROOT.parent/"sources"/"osm-wreck-histories-v11-20261213.json"
    data = historyfile.read_bytes().replace(b"\r\n",b"\n")
    historydigest = hashlib.sha256(data).hexdigest()
    if historydigest!="fa858f1ffc15ee078bc5f05f4090437585e09778eb95d92d8cf96e068ae1b606":
        raise ValueError("OSM historical evidence changed; review the new projection")
    histories = json.loads(data)
    reviews = json.loads((HERE/"wreck-site-reviews.json").read_bytes())
    sites,stats=catalogue(sub,guide,geometry=geometry,surveys=surveys,contexts=contexts,histories=histories["records"],
                         site_reviews=reviews,register_notices=notices)
    public_ids = {ref["id"] for site in sites if "position" in site for ref in site["sources"]}
    if not (surveys.keys() | histories["records"].keys()) <= public_ids:
        raise ValueError("A publication evidence file would identify an unmapped site")
    if stats["positionStatus"]["individual site review pending"] != primary["spatialReview"]["pendingIndividualReviews"]:
        raise ValueError("An individual review did not remain nonspatial")
    write_candidate(args.output,sites,stats,sub["metadata"]["sources"],[*extra_inputs(),{
        "publisher":emodnet["attribution"],"licence":emodnet["licence"],"sha256":digest,"url":"../sources/"+surveyfile.name},{
        "publisher":primary["attribution"],"licence":primary["licence"],"sha256":primarydigest,"url":"../sources/"+primaryfile.name},{
        "publisher":histories["attribution"],"sha256":historydigest,"url":"../sources/"+historyfile.name}])
    subprocess.run(["node",str(HERE/"build-wreck-groups.mjs"),str(args.output)],check=True)
    (args.output/"credits.html").write_text((HERE/"wreck-credits.html").read_text(encoding="utf-8"),
                                           encoding="utf-8",newline="\n")
    print(json.dumps(stats,indent=2))


if __name__=="__main__":
    main()
