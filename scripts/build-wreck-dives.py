"""Build the general Wrecks catalogue from the two pinned open databases."""
import argparse
import csv
import hashlib
import json
import math
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent / "chart" / "wreck-dives" / "v4-20261211"
SUB = "42ae18be44c4fd64e4dbcb675eaaf399b733a5ddea1fecd235783b4a667f19d7"
SG = "5399813a7b88f4503eea2954c54324d476c3db9c6c42fdac6ca91a996dca4021"
SUB_URL = "https://github.com/submersion-app/site-catalogue/releases/download/2026.11.18/site_catalogue_open.json"
SG_URL = "https://scuba.guide/spots/data/osm-dive-features.csv"
SCAPA = dict(zip(("dresden", "coln", "karlsruhe", "brummer", "kronprinz wilhelm", "markgraf", "konig"),
                 ("Dresden", "Cöln", "Karlsruhe", "Brummer", "Kronprinz Wilhelm", "Markgraf", "König")))
PERMIT = "https://www.orkneyharbours.com/documents/dive-permit-request"
HISTORY = "https://scapaflowwrecks.com/wrecks/"
NEAR = 300  # metres, for corroborating an alias; never average source positions
SENSITIVE = re.compile(r"\b(?:ammun\w*|muniti\w*|ordnance|uxo|explosive\w*|bomb\w*|weapons?|torped\w*|"
                       r"missile\w*|war\s*graves?|memorial|armed|guns?|gunboat|cannon\w*|artillery|mine(?:s|layer|sweeper)?|"
                       r"military|naval|navy|warship|submarine|u[\s-]?boot|u[\s-]?\d+|destroyer|frigate|cruiser|"
                       r"corvette|battleship|escort vessel|landing craft|patrol boat|troopship|man o' war|"
                       r"air force|army|coast guard|chemical|toxic|radioactive|poison|fighter|bomber|"
                       r"restricted|protected|closed|unexploded|hazardous cargo|depth charges?|"
                       r"hms|sms|uss|usns|usaf|rfa|raf|hm[a-z]{1,5}|ijn|kriegsmarine|subsea|pipeline|cables?)\b", re.I)
UNCERTAIN = re.compile(r"\b(?:possibly|probably|alleged|reputed|presumed|uncertain|unverified|unlocated|"
                       r"doubtful|withdrawn|disproved|removed|raised|salvaged|centroid|unknown position|position approximate|"
                       r"position unreliable|position not confirmed|foul ground|entry point|on land)\b", re.I)
NONWRECK = re.compile(r"^(?:platform|structure|cables/chains/.*|buoy|drill vessel/rig|float/floating structure|"
                      r"light|lighthouse|caisson|mulberry unit|cement/concrete|explosives/.*|concrete|metal structure|"
                      r"structural steel|bombardon|aircraft|airplane|aeroplane|helicopter|anchor|obstruction)$", re.I)
CIVIL = re.compile(r"\b(?:motor fishing vessel|fishing (?:vessel|boat)|steam trawler|trawler|"
                   r"sailing (?:vessel|ship)|schooner|barque|brigantine|yacht|barge|dredger|ferry|"
                   r"bulk carrier|container ship|cargo ship|passenger liner|merchant vessel|freighter|pleasure craft|beam trawler|"
                   r"sailboat|coaster|roll on-roll off|ketch|cabin cruiser|tug(?:boat)?)\b", re.I)
GENERIC = re.compile(r"^(?:wreck|ship|boat|barge|unknown|unnamed|unidentified|wrak|wrack|epave|wreckage|vessel)(?: \d+)?$")
EMBEDDED = re.compile(r"https?://|[°′″]|[-+]?\d{1,3}[.,]\d{3,}|\d+[.,]\d+.*\d+[.,]\d+|[nsew]\s*\d{3,}|\b\d{5,}\b|"
                      r"\b(?:lat(?:itude)?|lon(?:gitude)?|utm|grid ref)\b|\d\s*['\"].*\d", re.I)


def norm(name):
    s = "".join(c for c in unicodedata.normalize("NFKD", name.casefold()) if not unicodedata.combining(c))
    s = re.sub(r"\b(?:wreck of the|wreck of|shipwreck|wreck|wrack|wrak|ss|mv|ms|mfv|sv)\b", " ", s.replace(".", ""))
    key = " ".join(re.findall(r"\w+", s))
    return {"countesse of erne": "countess of erne"}.get(key, key)


def reviewed():
    return {(cc, norm(name)) for line in (HERE / "wreck-dive-identities.txt").read_text(encoding="utf-8").splitlines()
            if line and not line.startswith("#") for cc, *names in [[s.strip() for s in line.split("|")]] for name in names}


def distance(a, b):
    lon, lat = map(math.radians, a)
    x, y = map(math.radians, b)
    return 12742000 * math.asin(min(1, math.sqrt(math.sin((y-lat)/2)**2 +
                        math.cos(lat)*math.cos(y)*math.sin((x-lon)/2)**2)))


def point(r):
    try:
        x, y = float(r["lon"]), float(r["lat"])
    except (ValueError, KeyError, TypeError):
        return None
    if -180 <= x < 180 and -85 < y < 85 and (x or y) and not (round(x, 2) == x and round(y, 2) == y):
        return [x, y]


def clean_name(name):
    return " ".join(name.split()) if name and len(name) <= 135 and not EMBEDDED.search(name) else "Unnamed wreck"


def nonspatial_name(name):
    # Free text can contain a grid reference, chart number, coordinates or a URL.
    # Keep ordinary ship names; never pass arbitrary identifiers through this path.
    if (not name or not any(c.isalpha() for c in name) or re.search(r"\d{3}|[^\w .,'’()/-]", name)
            or "_" in name or len(re.findall(r"\d+", name)) > 1):
        return "Unnamed wreck"
    return clean_name(name)


def identify(r, sub, tags, approved):
    name = clean_name(r["name"])
    cc = (r.get("country_code") if sub else r["iso2"]) or ""
    url = r["source_ref"] if sub else r["osm_url"]
    oid = url.removeprefix("https://www.openstreetmap.org/") if url.startswith("https://www.openstreetmap.org/") else ""
    source = r["source"] if sub else "osm"
    key = r["id"] if sub else oid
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
    possible_fleet = cc == "GB" and fleet_name in SCAPA
    context = " ".join((r.get("region", ""), desc, r.get("duplicate_of",""), tags.get("description","")))
    fleet = fleet_name if possible_fleet and re.search(r"scapa|orkney|orkaden", context, re.I) else ""
    if fleet:
        aliases.add(fleet)
    register = r.get("kind") == "register"
    decision = r.get("status", "")
    # "King Cruiser" is the published name of the Thai passenger ferry, not its vessel class.
    text = " ".join([name, desc, r.get("hazards",""), *(str(v) for v in tags.values())])
    if cc == "TH" and norm(name) == "king cruiser":
        text = re.sub(r"king[ _-]+cruiser", "King ferry", text, flags=re.I)
    access = tags.get("access", "")
    veto = ""
    if (re.match(r"(business|facility|name of a business|french sports-facility)", reason)
        or NONWRECK.fullmatch(role) and not (role.casefold()=="drill vessel/rig" and (cc,norm(name)) in approved)
        or re.search(r"\b(?:not a wreck|disproved|duplicate in error|erroneous identification)\b", desc, re.I)
        or re.search(r"\b(?:aircraft wreck|airplane|aeroplane|helicopter|plane wreck|bomber wreck)\b",name,re.I)
        or tags.get("wreck:type","").lower() in {"aircraft","airplane","plane","helicopter","drone","train","tractor","van"}
        or tags.get("man_made") in {"pipeline","pier","mooring","offshore_platform"}
        or tags.get("seamark:type") in {"pipeline","cable_submarine","obstruction"}
        or (source in {"noaa_reefs", "fwc"} and not re.search(r"\b(?:ship|vessel|barge|tug|tanker|boat|freighter)\b", role+" "+name,re.I))):
        veto = "non_wreck_or_unsubstantiated_reef"
    if (not sub and not (tags.get("historic") == "wreck" or tags.get("seamark:type") == "wreck"
                         or decision in {"listed","duplicate"})):
        veto = "unsubstantiated_feature"
    withheld = bool(possible_fleet or (cc=="GB" and norm(name).removeprefix("hms ") in {"royal oak","vanguard","hampshire"})
                    or SENSITIVE.search(text) or "war grave" in reason or "protected" in reason
                    or "position not republished" in reason or "protected" in tags.get("seamark:wreck:category","")
                    or reason.startswith("access=") or (access and access not in {"yes","permissive","unknown"}) or tags.get("military"))
    uncertain = bool(UNCERTAIN.search(text) or not aliases or name == "Unnamed wreck" or
                     re.fullmatch(r"[A-Z]{1,4}[- ]?\d+", name) or
                     r.get("position_from") == "map" or source == "fknms" or r.get("water") == "land" or r.get("water_type") == "land" or reason.startswith("on land") or
                     tags.get("scuba_diving:entry_point") == "yes" or re.search(r"\b(?:mooring|buoy|entry point)\b",name,re.I))
    legacy = any((cc,n) in approved for n in aliases) and (not register)
    # Positive vessel-role evidence is required to publish a new location. Generic
    # chart objects and wartime losses without a separately reviewed identity stay in the catalogue.
    civil = bool(CIVIL.search(" ".join([role, tags.get("wreck:type",""), name if source in {"noaa_reefs","fwc"} else ""])) and
                 (year and (year < 1914 or year > 1950) or not year and
                  (source in {"fwc","noaa_reefs"} or CIVIL.search(tags.get("wreck:type","")))))
    ref = {"catalog": "submersion" if sub else "scubaGuide", "lineage":source}
    mentions = [word for word in ("withdrawn","removed","raised","salvaged","unlocated","doubtful")
                if re.search(rf"\b{word}\b", desc, re.I)]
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
    return dict(raw=r, sub=sub, key=key, oid=oid, qid=qid, name=name, cc=cc, aliases=aliases, year=year, fleet=fleet,
                veto=veto, withheld=withheld, uncertain=uncertain, eligible=legacy or civil, legacy=legacy, role=role,
                access=access, ref=ref, url=url, types=r["types"] if sub else [r["kind"]])


def catalogue(sub, scuba):
    allowed = reviewed()
    sg = {r["osm_url"]:r for r in scuba}
    rows = []
    for r in sub["sites"]:
        if "wreck" in r.get("types", []):
            twin = sg.get(r["source_ref"], {})
            row = identify(r, True, json.loads(twin.get("tags_json","{}")), allowed)
            if twin and twin["kind"] != "wreck" and twin.get("status") == "excluded":
                decision = identify(twin, False, json.loads(twin["tags_json"]), allowed)
                if decision["veto"] == "non_wreck_or_unsubstantiated_reef":
                    row["veto"] = "publisher_nonwreck"
                row["withheld"] |= decision["withheld"]
                row["uncertain"] |= decision["uncertain"]
            rows.append(row)
    for r in scuba:
        if r["kind"] == "wreck":
            rows.append(identify(r, False, json.loads(r["tags_json"]), allowed))
    stats = {"inputWreckRows":dict(Counter(r["ref"]["catalog"] for r in rows)),
             "registerRows":sum(r["ref"].get("kind") == "register" for r in rows), "excludedRows":Counter(),
             "positionStatus":Counter()}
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
        keys = [("osm",r["oid"]),("wikidata",r["qid"]),("fleet",r["fleet"])]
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
                target_row["kind"] != "wreck" and r["legacy"] and r["raw"].get("status") == "duplicate"):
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
    # Propagate restrictions through shared aliases without treating those names
    # as proof of identity or consulting any coordinates for these groups.
    by_name = defaultdict(set)
    names_by_group = {}
    for i,g in first.items():
        names_by_group[i] = {(r["cc"],a) for r in g for a in r["aliases"]}
        for key in names_by_group[i]:
            by_name[key].add(i)
    protected_groups = {i for i,g in first.items() if any(r["withheld"] for r in g)}
    queue = list(protected_groups)
    while queue:
        for key in names_by_group[queue.pop()]:
            for other in by_name.pop(key, ()):
                if other not in protected_groups:
                    protected_groups.add(other)
                    queue.append(other)
    index = defaultdict(list)
    for i,g in first.items():
        protected = i in protected_groups
        for r in g:
            r["protected"] = protected
            r["pos"] = None
        if protected or any(r["veto"] for r in g) or not any(r["eligible"] for r in g):
            continue
        for r in g:
            if not r["uncertain"]:
                r["pos"] = point(r["raw"])
        for key in {(r["cc"],a) for r in g for a in r["aliases"]}:
            index[key].append(i)
    members = {i:list(group) for i,group in first.items()}
    for matches in index.values():
        for n,i in enumerate(matches):
            for j in matches[:n]:
                u,v = find(i),find(j)
                if u == v:
                    continue
                a,b = members[u],members[v]
                years = {r["year"] for r in a+b if r["year"]}
                qids = {r["qid"] for r in a+b if r["qid"]}
                ap,bp = ([r["pos"] for r in g if r["pos"]] for g in (a,b))
                if len(years)<=1 and len(qids)<=1 and ap and bp and all(distance(p,q)<=NEAR for p in ap for q in bp):
                    union(u,v)
                    members[u].extend(members.pop(v))
    final = groups()
    # Ambiguous positions of a same-name wreck are not two confirmed pins.
    rivals, colocated = defaultdict(set), defaultdict(set)
    def primary_order(r):
        return (r["sub"], r["raw"].get("status") != "listed", not r["oid"], r["key"])
    for i,g in final.items():
        if any(r["pos"] for r in g):
            plotted = min((r for r in g if r["pos"]), key=primary_order)
            colocated[tuple(plotted["pos"])].add(i)
            for r in g:
                for a in r["aliases"]:
                    rivals[(r["cc"],a)].add(i)
    sites = []
    for i,g in final.items():
        veto = next((r["veto"] for r in g if r["veto"]), "")
        if veto:
            stats["excludedRows"][veto] += len(g)
            continue
        ordered = sorted(g,key=primary_order)
        p = next((r for r in ordered if r["pos"]), ordered[0])
        classification = min(g,key=lambda r:(not r["sub"],r["ref"].get("kind")=="register",r is not p,r["key"]))
        status = "approximate"
        pts = [r["pos"] for r in g if r["pos"]]
        if any(r["protected"] for r in g):
            status = "not published"
        elif pts and len(colocated[tuple(p["pos"])]) > 1 or any(distance(a,b)>NEAR for k,a in enumerate(pts) for b in pts[:k]) or any(
                len(rivals.get((r["cc"],a),()))>1 for r in g for a in r["aliases"]):
            status = "identity or position conflict"
        elif not any(r["eligible"] for r in g) and not any(r["uncertain"] for r in g):
            status = "not cleared for mapping"
        elif any(r["uncertain"] for r in g) or not pts:
            status = "position not established"
        pinned = status == "approximate"
        record = {"name":p["name"] if pinned else nonspatial_name(p["name"]), "types":classification["types"], "positionStatus":status}
        if p["cc"]:
            record["country"] = p["cc"]
        refs = []
        for r in g:
            ref = dict(r["ref"])
            if not pinned:
                ref.pop("osmVersion",None)
            else:
                ref.update(id=r["key"], url=r["url"])
                raw = r["raw"]
                if r["sub"] and raw.get("website","").startswith("https://"):
                    ref["website"] = raw["website"]
                if not r["sub"]:
                    duplicate = raw.get("duplicate_of","")
                    if raw.get("listing_url"):
                        ref["listing"] = raw["listing_url"]
                    if re.fullmatch(r"(?:site|wreck):[a-z0-9-]+",duplicate) and any(
                            f" {n} " in " "+norm(duplicate.replace("-"," "))+" " for n in r["aliases"]):
                        ref["guide"] = "https://scuba.guide/" + duplicate.replace(":","/")
                        offset=re.search(r"\(([\d.]+) km\)",raw["reason"])
                        if offset: ref["guideOffsetKm"] = float(offset[1])
                    elif duplicate.startswith("listing:osm:") and by_oid.get(duplicate[12:]) is not None:
                        target = rows[by_oid[duplicate[12:]]]
                        listing = sg.get(target["url"], {})
                        if target in g and listing.get("status") == "listed" and listing.get("listing_url"):
                            ref["listing"] = listing["listing_url"]
            if ref not in refs: refs.append(ref)
        record["sources"] = refs
        record["typeSource"] = classification["key"] if pinned else classification["ref"]["catalog"]
        if pinned:
            record.update(id="osm:"+p["oid"] if p["oid"] else p["key"], position=p["pos"], positionSource=p["key"])
        access = sorted({r["access"] for r in g if r["access"] in {"no","private","permit","permissive","yes","customers","unknown"}})
        if access: record["sourceAccess"] = access
        years = sorted({r["year"] for r in g if r["year"]})
        if years: record["reportedLossYears"] = years
        fleet = next((r["fleet"] for r in g if r["fleet"]),None)
        if fleet:
            record.update(name="SMS "+SCAPA[fleet], history=HISTORY, accessReference=PERMIT,
                          accessNote="Harbour permit includes owner permission." if fleet in {"dresden","coln","brummer"}
                          else "Separate owner permission required in addition to harbour permission.")
        stats["positionStatus"][status] += 1
        sites.append(record)
    # Non-positional IDs are catalogue-local: never serialize source object IDs,
    # feature URLs, tags, original coordinates, geocoded names or spatial tile keys.
    for n,r in enumerate(sorted((s for s in sites if "position" not in s),key=lambda s:json.dumps(s,sort_keys=True)),1):
        r["id"] = f"record-{n:05}"
    stats.update(records=len(sites), pins=sum("position" in s for s in sites), mergedSourceRows=len(rows)-sum(stats["excludedRows"].values())-len(sites))
    return sorted(sites,key=lambda s:s["id"]),stats


def dump(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj,ensure_ascii=False,separators=(",",":"),allow_nan=False)+"\n", encoding="utf-8",newline="\n")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("open_json",type=Path)
    parser.add_argument("scuba_csv",type=Path)
    args=parser.parse_args()
    for path,digest in ((args.open_json,SUB),(args.scuba_csv,SG)):
        if hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
            parser.error(f"{path.name}: release changed; review before publishing")
    sub=json.loads(args.open_json.read_bytes())
    with args.scuba_csv.open(encoding="utf-8-sig",newline="") as f:
        sites,stats=catalogue(sub,list(csv.DictReader(line for line in f if not line.startswith("#"))))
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
    for k,data in tiles.items(): dump(ROOT/f"{k}.json",data)
    for level in ("overview","regional","points"):
        for path in (ROOT/level).glob("*.json"):
            if f"{level}/{path.stem}" not in tiles: path.unlink()
    dump(ROOT/"index.json",{"tiles":sorted(tiles)})
    dump(ROOT/"wrecks.json",{"licence":"ODbL-1.0","licenceUrl":"https://opendatacommons.org/licenses/odbl/1-0/",
         "attribution":"Submersion and its credited source contributors; Scuba Guide; © OpenStreetMap contributors",
         "inputs":[{"publisher":"Submersion","release":"2026.11.18","url":SUB_URL,"sha256":SUB},
                   {"publisher":"Scuba Guide","url":SG_URL,"sha256":SG}],
         "sourceLicences":sub["metadata"]["sources"],"sites":sites})
    dump(ROOT/"selection.json",stats)
    print(json.dumps(stats,indent=2))


if __name__=="__main__":
    main()
