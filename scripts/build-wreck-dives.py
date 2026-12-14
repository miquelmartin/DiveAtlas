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
PUBLIC_MAP_INPUT = HERE/"evidence"/"public-wreck-map-input.json"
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
            or tags.get("scuba_diving:entry_point") == "yes" or tags.get("scuba_diving:shot_line")=="yes"):
        return "marker or entry"
    if shape != "node":
        return "non-node; not a published site point"
    if seamark not in {"","wreck","hulk"}:
        return "source classifies another feature at this point"
    if tags.get("historic") == "wreck" or seamark == "wreck":
        return "wreck feature node"
    return "ambiguous role"


HULL = "wreck-feature point"
REPORTED = "reported wreck locality"
AREA = "representative wreck area"
GUIDE = "associated dive-site point"
ENTRY = "wreck-linked entry point"
MOORING = "wreck-linked mooring"
BUOY = "wreck-linked buoy"
SHOT = "wreck-linked shot line"


def discovery_role(row,tags,*,linked=False):
    """Classify what a publisher's point represents; do not read a position or a contents report."""
    guide = "osm_type" in row
    vessel = row.get("kind")=="wreck" if guide else "wreck" in row.get("types",())
    target = row.get("duplicate_of","")
    name = norm(tags.get("wreck:name",""))
    named_target = bool((name and not GENERIC.fullmatch(name)) or re.fullmatch(r"Q[1-9]\d*",tags.get("wreck:wikidata","")))
    linked = linked or named_target or bool(re.fullmatch(r"wreck:[a-z0-9-]+",target))
    if not (vessel or linked):
        return None
    if (tags.get("man_made") in {"pipeline","submarine_cable","offshore_platform"}
            or tags.get("seamark:type") in {"pipeline","cable_submarine","obstruction"}
            or tags.get("military") in {"tank","base","naval_base","airfield","barracks","range","danger_area","training_area"}
            or tags.get("wreck:type","").lower() in {"aircraft","airplane","helicopter","tank","vehicle"}):
        return None
    seamark = tags.get("seamark:type","")
    proxy = (ENTRY if tags.get("scuba_diving:entry_point")=="yes" else
             SHOT if tags.get("scuba_diving:shot_line")=="yes" else
             MOORING if tags.get("man_made")=="mooring" or "mooring" in seamark else
             BUOY if tags.get("man_made")=="buoy" or "buoy" in seamark or "beacon" in seamark else None)
    on_land = row.get("water")=="land" or row.get("water_type")=="land" or row.get("reason","").casefold().startswith("on land")
    if proxy:
        return proxy if linked and (not on_land or proxy==ENTRY) else None
    if on_land or tags.get("man_made")=="pier":
        return None
    if row.get("source")=="osm" or guide:
        shape = row["osm_type"] if guide else row.get("source_ref","").removeprefix("https://www.openstreetmap.org/").partition("/")[0]
        if osm_role(shape,tags)=="wreck feature node":
            return HULL
        if shape in {"way","relation"} and seamark in {"","wreck","hulk"}:
            return AREA
        if seamark not in {"","wreck","hulk"}:
            return None
        return GUIDE if linked or vessel else None
    if not row.get("source_ref"):
        return None
    if row.get("source")=="wikidata":
        # Confirm statement scope separately before using a Wikidata coordinate.
        return REPORTED
    if row.get("source")=="fknms":
        # A visitor programme does not establish that each point is the buoy itself.
        return GUIDE
    return GUIDE if row.get("kind")=="site" or row.get("source") in {"curated","research"} else REPORTED


def discovery_counts(sub,guide):
    """Source-row counts only. No subject lookup, geometry, material notes or speculative pin total."""
    by_url = {r["osm_url"]:r for r in guide}
    wreck_objects = {r["osm_url"].removeprefix("https://www.openstreetmap.org/") for r in guide
                     if r["kind"]=="wreck" and osm_role(r["osm_type"],json.loads(r["tags_json"]))=="wreck feature node"}
    def role(raw,twin):
        tags = json.loads(twin["tags_json"]) if twin else {}
        target = (twin or {}).get("duplicate_of","").removeprefix("listing:osm:")
        return discovery_role(raw,tags,linked=target in wreck_objects)
    counts = defaultdict(Counter)
    for r in sub["sites"]:
        if "wreck" in r.get("types",()):
            counts[r["source"]][role(r,by_url.get(r.get("source_ref"))) or "no established role"]+=1
    for r in guide:
        value = role(r,r)
        if value or r["kind"]=="wreck":
            counts["scubaGuide"][value or "no established role"]+=1
    return {"spatialExport":False,"unit":"publisher observations before deduplication and position withholding",
            "sourceRoles":dict(sorted(counts.items()))}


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
    text = " ".join((name,desc,reason,tags.get("description",""),tags.get("note","")))
    access = tags.get("access", "")
    veto = ""
    if (re.match(r"(business|facility|name of a business|french sports-facility)", reason)
        or tags.get("wreck:type","").lower() in {"aircraft","airplane","plane","helicopter","drone","train","tractor","van",
                                                 "vehicle","motor_vehicle","freightcar","motorbike","digger","car","steam hoist"}
        or tags.get("military")=="tank"
        or tags.get("man_made") in {"pipeline","submarine_cable","offshore_platform"}
        or tags.get("seamark:type") in {"pipeline","cable_submarine","obstruction"}):
        veto = "non_wreck_or_unsubstantiated_reef"
    holds = set()
    position_status = {str(s.get(k,"")).strip().casefold() for s in (r,tags)
                       for k in ("position_status","location_status","wreck:location")}
    site_notes = "\n".join((reason,desc,tags.get("note",""),tags.get("description",""),tags.get("wreck:location","")))
    if WITHHOLDING.search(site_notes+"\n"+name) or (position_status | {decision}) & {"withheld","suppressed","redacted","not published"}:
        holds.add("publisher position withholding")
    uncertain = bool(position_status & {"withdrawn","removed","raised","disproved","unlocated","unknown"})
    non_site_point = bool(reason.startswith("on land") or r.get("water")=="land" or r.get("water_type")=="land")
    ref = {"catalog":catalog, "lineage":source}
    mentions = [word for word in ("war grave","protected historic wreck")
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
    identity_note = bool(re.search(r"\b(?:(?:uncertain|doubtful|unconfirmed) identity|"
                                   r"identity (?:is )?(?:uncertain|unconfirmed)|unidentified (?:wreck|ship|vessel))\b",text,re.I)
                         or UNCERTAIN_CLASS.search(text))
    if tags.get("verified","").casefold().startswith("no") or tags.get("wreck:location") == "estimate":
        ref.setdefault("statusMentions",[]).append("unverified or estimated source observation")
    return dict(raw=r, tags=tags, sub=sub, key=key, oid=oid, qid=qid, name=name, cc=cc, names=names, aliases=aliases, year=year,
                identity_note=identity_note, url=url,
                feature_role=feature_role,
                veto=veto, holds=holds, uncertain=uncertain, non_site_point=non_site_point,
                access=access, ref=ref, types=r.get("types",[]) if sub else [r["kind"]])


def catalogue(sub, scuba, *, public_points, location_reports=(), withheld_keys=(), withdrawn_keys=(), wikidata_sites=(), wikidata_points=()):
    """Reconcile catalogue metadata with a separately distributable ordinary chart-point product.

    Never fall back to raw input geometry. In mixed inventories a wreck's
    own fix (or its marker) may itself disclose a protected weapons location.
    """
    sg = {r["osm_url"]:r for r in scuba}
    hulls = {url for url,r in sg.items() if r["kind"]=="wreck" and
             osm_role(r["osm_type"],json.loads(r["tags_json"]))=="wreck feature node"}
    def role(raw,twin,tags):
        target = (twin or {}).get("duplicate_of","")
        return discovery_role(raw,tags,linked=target.startswith("listing:osm:") and
                              "https://www.openstreetmap.org/"+target[12:] in hulls)
    rows = []
    for r in sub["sites"]:
        classified = r["source"]=="wikidata" and r["id"].removeprefix("wikidata_") in wikidata_sites
        if "wreck" in r.get("types", []) or classified:
            twin = sg.get(r["source_ref"], {})
            tags = json.loads(twin.get("tags_json","{}"))
            row = identify(r, True, tags)
            row["placement"] = role(r,twin,tags) if not classified else REPORTED
            if classified and "wreck" not in row["types"]:
                row["types"] = [*row["types"],"wreck"]
                row["ref"]["classificationEvidence"] = "Wikidata: instance of shipwreck"
            if twin:
                decision = identify(twin, False, json.loads(twin["tags_json"]))
                if twin["kind"]!="wreck" and twin.get("status") == "excluded" and decision["veto"] == "non_wreck_or_unsubstantiated_reef":
                    row["veto"] = "publisher_nonwreck"
                row["holds"].update(decision["holds"])
                row["uncertain"] |= decision["uncertain"]
                row["non_site_point"] |= decision["non_site_point"]
            rows.append(row)
    for r in scuba:
        tags = json.loads(r["tags_json"])
        placement = role(r,r,tags)
        if r["kind"] == "wreck" or placement:
            if r["osm_url"]!=f"https://www.openstreetmap.org/{r['osm_type']}/{r['osm_id']}":
                raise ValueError("Inconsistent source object identity")
            row = identify(r,False,tags)
            row["placement"] = placement
            if placement and r["kind"]!="wreck":
                row["types"] = ["wreck"]
            rows.append(row)
    for row in rows:
        key=row["ref"]["catalog"],row["key"]
        if key in withheld_keys:
            row["holds"].add("publisher position withholding")
        if key in withdrawn_keys:
            row["uncertain"]=True
    withdrawn_objects={r["oid"] for r in rows if r["oid"] and r["uncertain"]}
    for r in rows:
        r["uncertain"] |= r["oid"] in withdrawn_objects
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
        if r["placement"] in {ENTRY,BUOY,MOORING,SHOT}:
            target_id = r["tags"].get("wreck:wikidata","")
            r["qid"] = target_id if re.fullmatch(r"Q[1-9]\d*",target_id) else ""
            if target_name:=r["tags"].get("wreck:name","").strip():
                r["name"] = clean_name(target_name)
                r["names"].add(target_name)
                r["aliases"].add(norm(target_name))
            else:
                r["name"] = "Unnamed wreck"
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
            proxy_target = r["placement"] in {ENTRY,BUOY,MOORING,SHOT,GUIDE,AREA} and other["placement"]==HULL
            if (not r["cc"] or not other["cc"] or r["cc"]==other["cc"]) and (proxy_target or r["aliases"] & other["aliases"]) and not (
                    r["qid"] and other["qid"] and r["qid"] != other["qid"]):
                union(i,target)
            # A directory can use one listing for a multi-wreck dive. An
            # incompatible listing is not evidence against the feature's fix.
        elif dup.startswith("wreck:") and r["placement"] in {ENTRY,BUOY,MOORING,SHOT}:
            listings[dup].append(i)
            union(ids.setdefault(("wreck listing",r["cc"],dup),i),i)
        elif dup.startswith(("site:","wreck:")) and r["aliases"]:
            listings[dup].append(i)
            for a in r["aliases"]:
                union(ids.setdefault(("guide",r["cc"],dup,a),i),i)
        elif dup.startswith("listing:osm:") and (target_row := sg.get("https://www.openstreetmap.org/"+dup[12:])) and (
                target_row["kind"] != "wreck" and r["raw"].get("status") == "duplicate"):
            # A dive-site listing may cover a larger area than the wreck.
            # Keep the reviewed wreck feature, never adopt the area's position.
            continue
    hull_names = defaultdict(set)
    for i,r in enumerate(rows):
        if r["placement"]==HULL:
            for name in r["aliases"]:
                hull_names[r["cc"],name].add(find(i))
    for i,r in enumerate(rows):
        target = norm(r["tags"].get("wreck:name",""))
        if r["placement"] in {ENTRY,BUOY,MOORING,SHOT} and r["cc"] and target and not GENERIC.fullmatch(target):
            matches = hull_names[r["cc"],target]
            if len(matches)==1:
                match, = matches
                if not (r["qid"] and rows[match]["qid"] and r["qid"]!=rows[match]["qid"]):
                    union(i,match)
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
    def subject(name,country):
        return country," ".join(unicodedata.normalize("NFKC",name).casefold().split())
    subjects = defaultdict(set)
    for group,members in first.items():
        for r in members:
            for name in r["names"]:
                if r["cc"] and not GENERIC.fullmatch(norm(name)):
                    subjects[subject(name,r["cc"])].add(group)
    for o in location_reports:
        if o.get("finding") not in {"hull removed","publisher withholds location"}:
            continue
        if o.get("scope")!="individual site":
            continue
        if not all(o.get(k) for k in ("subjectName","jurisdiction","publisher","reportedBy","publicationDate","title")):
            raise ValueError("Incomplete location-report provenance")
        datetime.fromisoformat(o["publicationDate"])
        finding = o["finding"]
        matches = subjects.get(subject(o["subjectName"],o["jurisdiction"]),set())
        if not matches:
            raise ValueError("An individual source observation could not be reconciled; no spatial export")
        for group in matches:
            for r in first[group]:
                if len(matches)!=1:
                    r["holds"].add("location report identity unresolved")
                elif finding=="hull removed":
                    r["uncertain"] = True
                    r["ref"].setdefault("statusMentions",[]).append("hull removed")
                elif finding=="publisher withholds location":
                    r["holds"].add("publisher position withholding")
    # A possible alternate report of a restricted subject cannot supply a
    # fallback point. Uncertain cross-register identity is not a positive join.
    restricted = {group for group,members in first.items() if any(r["holds"] or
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
                r["holds"].add("location report identity unresolved")

    for g in first.values():
        holds = {why for r in g for why in r["holds"]}
        protected = bool(holds)
        for r in g:
            r["protected"] = protected
            r["holds"] |= holds
            r["pos"] = None
            if protected or (r["non_site_point"] and r["placement"]!=ENTRY) or r["veto"] or r["uncertain"] or not r["placement"]:
                continue
            ref = r["ref"]
            supplied = public_points.get((ref["catalog"],r["key"]))
            associated = supplied is not None and supplied.get("role") in {ENTRY,BUOY,MOORING,SHOT,GUIDE,AREA}
            if ref["lineage"]=="wikidata" and r["qid"] not in wikidata_points and not associated:
                r["register_only"],r["register_decision"] = True,"coordinate statement scope or current status unresolved"
                continue
            if supplied is not None:
                # The public product supplies the position and any more precise
                # role for this same observation, not an approval to use raw lat/lon.
                r["pos"] = source_point(supplied)
                if r["pos"] is None:
                    raise ValueError("Invalid position in public chart input")
                if supplied.get("role"):
                    if supplied["role"]==HULL and r["placement"] in {ENTRY,BUOY,MOORING,SHOT,AREA}:
                        raise ValueError("A representative location is not a hull observation")
                    r["placement"] = supplied["role"]
                ref["featureRole"] = r["placement"]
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
                if values(left,"qid") and values(right,"qid") and not values(left,"qid") & values(right,"qid"):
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
                dates_l,dates_r = dates(left),dates(right)
                if (dates_l & dates_r) or (agree and not (dates_l and dates_r)):
                    neighbours[a].add(b)
                    neighbours[b].add(a)
    for a,others in neighbours.items():
        if len(others)==1 and neighbours[next(iter(others))]=={a}:
            union(a,next(iter(others)))
    first = groups()
    def primary_order(r):
        return (r["placement"]!=HULL,r["sub"],not r["qid"],r["raw"].get("status")!="listed",r["key"])
    sites = []
    for g in first.values():
        veto = next((r["veto"] for r in g if r["veto"]), "")
        if veto:
            stats["excludedRows"][veto] += len(g)
            continue
        ordered = sorted(g,key=primary_order)
        p = next((r for r in ordered if r["pos"]), ordered[0])
        status = "approximate"
        pts = [r["pos"] for r in g if r["pos"]]
        if any(r["protected"] for r in g):
            status = "not published"
        elif not pts:
            status = ("source point is not a wreck site" if all(r["non_site_point"] for r in g) else
                      "position not established" if any(r["uncertain"] for r in g) else
                      next((r["register_decision"] for r in g if r.get("register_only")),None) or
                      ("invalid source coordinate" if any(r.get("invalid_point") for r in g) else
                       "no distributable wreck-associated point"))
        pinned = status == "approximate"
        public_members = [r for r in ordered if r["pos"]] if pinned else ordered
        classification = min((r for r in public_members if r["types"]),key=lambda r:(not r["sub"],r["ref"].get("kind")=="register",r is not p,r["key"]))
        named = next((r for r in public_members if r["placement"]==HULL),p)
        types = [t for t in classification["types"] if t in {"wreck","artificial_reef","reef","wall","lake","river","cave"}]
        record = {"name":named["name"] if pinned else nonspatial_name(named["name"]), "types":types or ["wreck"], "positionStatus":status}
        holds = sorted({why for r in g for why in r["holds"]})
        if holds:
            record["publicationHolds"] = holds
            stats["publicationHolds"].update(holds)
        if pinned and (any(r["identity_note"] or r["uncertain"] for r in g)
                       or len({r["year"] for r in g if r["year"]})>1 or len({r["qid"] for r in g if r["qid"]})>1):
            record["identityNote"] = "Source identification or loss details are uncertain."
        if pinned and any(distance(p["pos"],r["pos"])>NEAR for r in g if r["pos"] and r["placement"]==p["placement"]):
            record["positionNote"] = "Source locations differ. The pin uses the attributed observation, not an average."
        if p["cc"]:
            record["country"] = p["cc"]
        refs = []
        for r in public_members:
            ref = dict(r["ref"])
            if not pinned:
                ref = {k:v for k,v in ref.items() if k in {"catalog","lineage","trust","kind","decision",
                                                           "decisionReason","statusMentions"}}
            else:
                ref.update(id=r["key"],url=r["url"])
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
            record.update(id="osm:"+p["oid"] if p["oid"] else p["key"], position=p["pos"], positionSource=p["key"],
                          locationRole=p["placement"])
        access = sorted({r["access"] for r in public_members if r["access"] in {"no","private","permit","permissive","yes","customers","unknown"}})
        if access: record["sourceAccess"] = access
        years = sorted({r["year"] for r in public_members if r["year"]})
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
    stats["locationRoles"] = Counter(s["locationRole"] for s in sites if "position" in s)
    return sorted(sites,key=lambda s:s["id"]),stats


def encoded(obj):
    return (json.dumps(obj,ensure_ascii=False,separators=(",",":"),allow_nan=False)+"\n").encode()


def dump(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encoded(obj))


def publication(sites, licences, extra_inputs, *, geometry_credit=None):
    def public_record(site):
        if "position" in site:
            if site["positionStatus"]!="approximate" or site.get("publicationHolds") or site.get("siteConcernEvidence"):
                raise ValueError("A held record cannot carry a published position")
            if geometry_credit:
                return {**site,"locationPublisher":geometry_credit["publisher"],"locationPublication":geometry_credit["url"]}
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
                   {"publisher":"Scuba Guide","url":SG_URL,"sha256":SG}, *extra_inputs,
                   *([geometry_credit] if geometry_credit else [])],
         "sourceLicences":licences,"sites":[public_record(s) for s in sites]}


def write_candidate(directory, catalogue, stats):
    """Partition an already public catalogue. Never load or substitute source geometry here."""
    digest = hashlib.sha256(encoded(catalogue)).hexdigest()
    if not PUBLIC_MAP_INPUT.is_file() or json.loads(PUBLIC_MAP_INPUT.read_bytes()).get("catalogueSha256")!=digest:
        raise ValueError("Spatial publication differs from the verified edition")
    sites = catalogue["sites"]
    pins=[s for s in sites if "position" in s]
    if (len(sites)!=stats["records"] or len(pins)!=stats["pins"] or len({s["id"] for s in sites})!=len(sites)
            or any(s.get("publicationHolds") or s.get("siteConcernEvidence") for s in sites)):
        raise ValueError("Invalid public catalogue; refusing tile output")
    directory.mkdir(parents=True, exist_ok=False)
    tiles=defaultdict(list)
    def cell(pos,span):
        return math.floor((pos[0]+180)/span),math.floor((pos[1]+90)/span)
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
    added,merged = reconcile(current,former)
    removed,split = reconcile(former,current)
    return {"formerPins":len(former),"provisionalPoints":len(current),
            "newWithoutFormerSource":lineages(added),"formerWithoutCurrentSource":lineages(removed),
            "formerWithMultipleCurrentRecords":split,"currentWithMultipleFormerRecords":merged}


def public_map_input(path,manifest=PUBLIC_MAP_INPUT):
    # Pin a source product as a whole; never store per-wreck admission decisions.
    # An unreviewed local file or a copy of the active chart is not a new source.
    if not manifest.is_file():
        raise ValueError("No verified public geometry input for this edition. The mixed source files are not a "
                         "distributable chart-point product: a hull or linked marker can also locate a protected "
                         "weapons store. No raw positions were read for export.")
    spec=json.loads(manifest.read_bytes())
    if (spec.get("inputDigests")!=[SUB,SG] or not spec.get("publisher") or not spec.get("licence")
            or not spec.get("url","").startswith("https://") or not all(
                re.fullmatch(r"[a-f0-9]{64}",spec.get(k,"")) for k in ("sha256","catalogueSha256"))):
        raise ValueError("Incomplete or incompatible public geometry provenance")
    if path is None:
        raise ValueError("Supply the edition's pinned public chart-point product with --public-map")
    data=path.read_bytes()
    if hashlib.sha256(data).hexdigest()!=spec["sha256"]:
        raise ValueError("Public geometry digest mismatch")
    points={}
    withheld,withdrawn=set(),set()
    payload=json.loads(data)
    seen=set()
    for r in payload["observations"]:
        key=r["catalog"],r["id"]
        if key in seen or key[0] not in {"submersion","scubaGuide"} or not key[1]:
            raise ValueError("Invalid or repeated public observation identity")
        seen.add(key)
        if r.get("status") in {"withheld","withdrawn"}:
            if set(r)!={"catalog","id","status"}:
                raise ValueError("Unexpected field on nonspatial source observation")
            (withheld if r["status"]=="withheld" else withdrawn).add(key)
        else:
            if (set(r)!={"catalog","id","role","lat","lon"} or source_point(r) is None
                    or r["role"] not in {HULL,ENTRY,BUOY,MOORING,SHOT,GUIDE,AREA,REPORTED}):
                raise ValueError("Invalid public observation")
            points[key]=r
    return points,withheld,withdrawn,payload.get("locationReports",[]),{k:spec[k] for k in ("publisher","licence","url","sha256")}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("open_json",type=Path)
    parser.add_argument("scuba_csv",type=Path)
    parser.add_argument("--public-map",type=Path,help="Publisher's pinned public geometry product, not the mixed register")
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--output",type=Path,help="Create a new directory of ordinary public chart tiles")
    mode.add_argument("--review-only",action="store_true",help="Count source observation roles without reading or exporting fixes")
    args=parser.parse_args()
    if args.output:
        try:
            points,withheld,withdrawn,reports,geometry_credit = public_map_input(args.public_map)
        except ValueError as exc:
            parser.error(str(exc))
    for path,digest in ((args.open_json,SUB),(args.scuba_csv,SG)):
        if hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
            parser.error(f"{path.name}: release changed; review before publishing")
    sub=json.loads(args.open_json.read_bytes())
    with args.scuba_csv.open(encoding="utf-8-sig",newline="") as f:
        guide = list(csv.DictReader(line for line in f if not line.startswith("#")))
    if args.review_only:
        print(json.dumps(discovery_counts(sub,guide),indent=2))
        return
    publisher = runpy.run_path(str(HERE/"wreck-publisher-roles.py"))
    wiki,wiki_points,wiki_digest = publisher["wiki_roles"](sub)
    sites,stats=catalogue(sub,guide,public_points=points,location_reports=reports,withheld_keys=withheld,withdrawn_keys=withdrawn,
                         wikidata_sites=wiki,wikidata_points=wiki_points)
    release=publication(sites,sub["metadata"]["sources"],[{"publisher":"Wikidata contributors",
                        "licence":"CC0-1.0","sha256":wiki_digest}],geometry_credit=geometry_credit)
    write_candidate(args.output,release,stats)
    print(json.dumps({"records":stats["records"],"pins":stats["pins"],"locationRoles":stats["locationRoles"],
                      "catalogueSha256":hashlib.sha256(encoded(release)).hexdigest()}))


if __name__=="__main__":
    main()
