"""Reproduce the visitor-products review edition. No general register geometry or v11 admission data."""
import argparse
import csv
import hashlib
import html
import io
import json
import re
import runpy
from collections import Counter, defaultdict
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
B = runpy.run_path(str(HERE/"build-wreck-dives.py"))
ODBL = "https://opendatacommons.org/licenses/odbl/1-0/"
FWC = "https://www.arcgis.com/home/item.html?id=eb2bfd225149405bba23604f20159f56"
SANCTUARY = "https://services2.arcgis.com/C8EMgrsFcRFL6LrL/arcgis/rest/services/"
TRAIL = "https://floridakeys.noaa.gov/shipwrecktrail/"
BUOYS = "https://floridakeys.noaa.gov/mbuoy/allmbuoys.html"
TOURISM = "https://www.rovinj-tourism.com/en/enjoy/outdoor-and-active-holidays/623"
SUB = "https://github.com/submersion-app/site-catalogue"
SUB_RELEASE = "2026.12.13.2"
RESEARCH = f"https://raw.githubusercontent.com/submersion-app/site-catalogue/{SUB_RELEASE}/research/sites.json"
PARK = "https://www.roatanmarinepark.org/resources"
GUIDE = "https://scuba.guide/spots"


def arc_query(layer, where, fields, order):
    return layer+"/query?"+urlencode(dict(where=where,outFields=fields,outSR="4326",orderByFields=order,f="json"))


PRODUCTS = {
    "fwc": (arc_query("https://gis.myfwc.com/mapping/rest/services/Open_Data/Artificial_Reef_Locations_in_Florida/MapServer/12",
                     "MatCat='Vessel'","DeployID,Name,MatCat,MatDescrip,Description,County","DeployID"),
            "6ecb256c844dd797e016274f66cc69b4bc43b4b249dd259fe677306838d4f624"),
    "trail": (SANCTUARY+"ShipwreckTrail_FKNMS/FeatureServer/4/query?where=1%3D1&outFields=OBJECTID%2CSite&outSR=4326&orderByFields=OBJECTID&f=json",
              "5d50c20d0de5f766e3ad26c5163e81c906fe8cf0e0402255f0de0bed02894582"),
    "buoys": (arc_query(SANCTUARY+"PubFKNMSBuoy2025/FeatureServer/0","BuoyType='Mooring Wreck'",
                       "OBJECTID,Buoy_Number,Location,Resource_Shipwreck_,BuoyType","OBJECTID"),
              "81de15607e6ca1b45eca738f6b64f91b92a0d6ac766553eae226991d6e773aac"),
    "research": (RESEARCH,"9ed5e72add100248d91de107ba319905e2f2c8e507756c781e48d6c1d09b0606"),
    "guide": (GUIDE+"/data/osm-dive-features.csv",B["SG"]),
}
PUBLISHERS = {"fwc":"Florida Fish and Wildlife Conservation Commission, FWRI",
              "trail":"NOAA Florida Keys National Marine Sanctuary", "buoys":"NOAA Florida Keys National Marine Sanctuary",
              "research":"Submersion site research", "guide":"Scuba Guide / OpenStreetMap contributors"}
LINKS = {"fwc":FWC,"trail":TRAIL,"buoys":BUOYS,"research":SUB+"/tree/"+SUB_RELEASE+"/research","guide":GUIDE}
LICENCES = {"fwc":"Public domain (FWC-FWRI)", "trail":"US Government work","buoys":"US Government work",
            "research":"ODbL-1.0","guide":"ODbL-1.0"}


def download(url):
    req = Request(url,headers={"User-Agent":"DiveAtlas/1.1 public recreational source verification",
                               "Accept":"text/html" if url in {TOURISM,TRAIL} else "*/*"})
    with urlopen(req,timeout=60) as response:
        return response.read()


def verify(data,digest):
    if hashlib.sha256(data).hexdigest()!=digest:
        raise ValueError("Publisher edition changed; recheck source scope and observation identities before export")
    return data


def features(data,family,rejected):
    if data.get("error") or data.get("exceededTransferLimit") or data.get("spatialReference",{}).get("wkid")!=4326:
        raise ValueError("Incomplete ArcGIS point product or wrong datum")
    for row in data["features"]:
        a=row["attributes"]
        if B["WITHHOLDING"].search("\n".join(str(a.get(k) or "") for k in ("Description","Location","Site","Name"))):
            rejected[family+": publisher withholds location"]+=1
            continue
        g=row.get("geometry") or {}
        p=B["source_point"]({"lon":g.get("x"),"lat":g.get("y")})
        if p is None:
            rejected[family+": no usable public coordinate"]+=1
            continue
        yield a,p


class Paragraphs(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paragraphs = []
        self.inside = False

    def handle_starttag(self,tag,attrs):
        if tag=="p":
            self.paragraphs.append([])
            self.inside=True

    def handle_endtag(self,tag):
        if tag=="p":
            self.inside=False

    def handle_data(self,data):
        if self.inside:
            self.paragraphs[-1].append(data)


def subject(name):
    return B["norm"](name).strip()


def specific(name):
    n=subject(name)
    return bool(n and not B["GENERIC"].fullmatch(n) and B["clean_name"](name)!="Unnamed wreck")


def observation(family,key,name,cc,point,role,*,url=None,aliases=(),native=None,public_id=None,district=""):
    if not name or B["source_point"]({"lon":point[0],"lat":point[1]}) is None:
        raise ValueError("Unusable visitor subject or source point")
    return dict(family=family,key=key,name=B["clean_name"](name),cc=cc,point=point,role=role,url=url or LINKS[family],
                aliases={subject(s) for s in (name,*aliases) if specific(s)},native=native or key,
                public_id=public_id or key,district=district)


def trail_rows(doc,features_,rejected):
    titles=sorted(html.unescape(s) for s in re.findall(r"<(?:i|em)>([^<>]+)</(?:i|em)>",doc,re.I))
    verify(json.dumps(titles,ensure_ascii=False,separators=(",",":")).encode(),
           "b815ea3d6dccc2332cb0244406ba7be24faad7a3afdfe302c7778b14e33bdcd7")
    def terms(t):
        return set(re.findall(r"[a-z]+",t.casefold()))-set("the us uscgc uscg u s usns cutter coast guard of a wreck historic shipwreck".split())
    for row,p in features_:
        label=row["Site"]
        names=[n for n in titles if terms(n).issubset(terms(label))]
        if len(names)!=1:
            rejected["trail: stop not identified with a single official vessel"]+=1
            continue
        n,=names
        yield observation("trail","trail:"+str(row["OBJECTID"]),n,"US",p,B["GUIDE"],aliases=[label],
                          native="trail:"+subject(n),district="monroe")


def moorings(features_,rejected):
    for row,p in features_:
        n=row["Location"].strip()
        if row["BuoyType"]!="Mooring Wreck" or row["Resource_Shipwreck_"].casefold().replace(" ","")!="shipwreck" or not specific(n):
            rejected["buoys: not attributed to a specific shipwreck resource"]+=1
            continue
        yield observation("buoys","buoy:"+str(row["OBJECTID"]),n,"US",p,B["MOORING"],native="fknms:"+subject(n),district="monroe")


# FWC's material field describes a deployment, not necessarily one hull.
# This accepts the publisher's single measured-unit notation; compound
# descriptions and multiple events under one deployment name need other evidence.
UNIT = re.compile(r"(?:[a-z]+[ -])*?(?:barge|boat|tug|tugboat|dredge|ship|freighter|schooner|sailboat|trawler|ferry|tanker|cutter|yacht|houseboat|submarine|vessel)"
                  r"\s+[1-9]\d{0,2}(?:\.\d+)?\s*(?:'|ft\.?)",re.I)
MULTI = re.compile(r"\b(?:vessels|barges|boats|ships|tugs|group|multiple|several|two|three|pair)\b|[/&,;+]",re.I)


def deployments(features_,rejected):
    features_=list(features_)
    identities=Counter((r["County"],subject(r["Name"])) for r,_ in features_)
    for r,p in features_:
        n=r["Name"].strip()
        material=r["MatDescrip"].strip()
        # A quoted vessel name in the event evidence must agree with the
        # deployment label. No scan of cargo, history or site conditions.
        named=specific(n) and any(subject(x)==subject(n) for x in re.findall(r'"([^"\n]+)"',r["Description"]))
        measured=bool(UNIT.fullmatch(material)) and not MULTI.search(material)
        if (r["MatCat"]!="Vessel" or not (measured or named and not MULTI.search(material))
                or identities[r["County"],subject(n)]!=1):
            rejected["fwc: no unambiguous single-vessel deployment"]+=1
            continue
        key="fwc_"+r["DeployID"]
        yield observation("fwc",key,n or "Unidentified deployed vessel","US",p,B["REPORTED"],district=r["County"].casefold().strip())


def editorial(doc,rejected):
    for r in doc["sites"]:
        types=r.get("types",{}).get("value",[])
        if "wreck" not in types:
            continue
        s=r["position"]
        if r["withdrawn"] or r["review"]["state"]!="approved" or types!=["wreck"] or not specific(r["name"]):
            rejected["research: withdrawn, unapproved or not a particular wreck"]+=1
            continue
        origins=s["sources"]
        # This edition covers the park's visitor-site product as published
        # in the ODbL research release. Other operators' map compilations
        # are not this product, even where an editor entered their points.
        if len(origins)!=1 or origins[0]["url"]!=PARK:
            rejected["research: not a single park-program observation"]+=1
            continue
        original=origins[0]
        if [original.get("lon"),original.get("lat")]!=[s["lon"],s["lat"]]:
            raise ValueError("A compiled mean cannot substitute for the cited observation")
        yield observation("research",r["id"],r["name"],r["country_code"],[s["lon"],s["lat"]],B["GUIDE"],url=original["url"])


def regional_listings(guide,paragraphs,rejected):
    # Match the entire publisher's destination guide, not a local list of
    # names. Only the independently published ODbL basic tier supplies a point.
    narrative=" "+subject(" ".join(paragraphs))+" "
    candidates=defaultdict(list)
    for r in guide:
        if r["iso2"]=="HR" and r["kind"]=="wreck" and specific(r["name"]):
            n=subject(r["name"])
            if " "+n+" " in narrative:
                candidates[n].append(r)
    for rows in candidates.values():
        checks=[(r,B["identify"](r,False,json.loads(r["tags_json"]))) for r in rows]
        if any(s["holds"] or s["uncertain"] for _,s in checks):
            rejected["guide: location withheld or withdrawn"]+=len(rows)
            continue
        listed=[(r,s) for r,s in checks if r["status"]=="listed" and not s["veto"]]
        if len(listed)!=1:
            rejected["guide: visitor identity not uniquely listed"]+=len(rows)
            continue
        r,s=listed[0];role=B["discovery_role"](r,s["tags"]);p=B["source_point"](r)
        if p is None or not role:
            rejected["guide: unusable visitor observation"]+=1
            continue
        yield observation("guide",s["oid"],s["name"],s["cc"],p,role,url=r["listing_url"],aliases=s["names"],public_id="osm:"+s["oid"])


def reconcile(rows):
    # The source supplies each native subject key (including multiple
    # stops on one trail). Cross-product aliases may join only unique
    # subjects of the same jurisdiction in these bounded visitor programs.
    grouped=defaultdict(list)
    for r in rows:grouped[r["native"]].append(r)
    keys=list(grouped)
    index=defaultdict(set)
    for k,g in grouped.items():
        for r in g:
            for n in r["aliases"]:index[r["cc"],r["district"],n].add(k)
    links=defaultdict(set)
    for owners in index.values():
        if len(owners)>1 and len({grouped[k][0]["family"] for k in owners})==len(owners):
            for k in owners:links[k].update(owners-{k})
    sites=[];seen=set()
    ranks={B["HULL"]:0,B["REPORTED"]:1,B["GUIDE"]:2,B["AREA"]:3,B["MOORING"]:4}
    for k in keys:
        if k in seen:continue
        clique={k}|links[k]
        if not (all({n}|links[n]==clique for n in clique) and len({grouped[n][0]["family"] for n in clique})==len(clique)):
            clique={k}
        seen.update(clique)
        g=sorted((r for n in clique for r in grouped[n]),key=lambda r:(ranks.get(r["role"],5),r["family"],r["key"]))
        p=g[0]
        sources=[dict(catalog={"guide":"scubaGuide","research":"submersion"}.get(r["family"],r["family"]),
                      lineage={"guide":"osm"}.get(r["family"],r["family"]),publisher=PUBLISHERS[r["family"]],
                      id=r["key"],url=r["url"],featureRole=r["role"]) for r in g]
        s=dict(id=p["public_id"],name=p["name"],country=p["cc"],types=["wreck"],position=p["point"],
               positionSource=p["key"],typeSource=p["key"],locationRole=p["role"],sources=sources,positionStatus="approximate")
        if p["family"]=="fwc":
            s["types"].append("artificial_reef")
            s["positionNote"]="The source names the vessel deployment; its label is not necessarily the vessel's registered name."
        if len({tuple(r["point"]) for r in g})>1:
            s["positionNote"]="The publisher observations give different locations. One sourced point is shown, not their average."
        sites.append(s)
    return sorted(sites,key=lambda s:s["id"])


def build(guide_file=None):
    data={k:verify(guide_file.read_bytes() if k=="guide" and guide_file else download(url),sha)
          for k,(url,sha) in PRODUCTS.items()}
    parser=Paragraphs()
    parser.feed(download(TOURISM).decode())
    paragraphs=[" ".join(" ".join(p).split()) for p in parser.paragraphs]
    verify("\n".join(p for p in paragraphs if p).encode(),"50e39d007ff813aa713a0148122dbf4490a7191175727be5242e49bd6e8f052f")
    rejected=Counter()
    def arc(k):
        return features(json.loads(data[k]),k,rejected)
    rows=[*deployments(arc("fwc"),rejected),
          *trail_rows(download(TRAIL).decode(),arc("trail"),rejected),
          *moorings(arc("buoys"),rejected), *editorial(json.loads(data["research"]),rejected),
          *regional_listings(csv.DictReader(x for x in io.StringIO(data["guide"].decode("utf-8-sig"),newline="") if not x.startswith("#")),paragraphs,rejected)]
    if len({(r["family"],r["key"]) for r in rows})!=len(rows):
        raise ValueError("Repeated publisher observation")
    sites=reconcile(rows)
    for site in sites:B["validate_public_site"](site)
    release=dict(edition="v12-20261214",licence="ODbL-1.0",licenceUrl=ODBL,attribution="FWC-FWRI; NOAA Florida Keys National Marine Sanctuary; Roatan Marine Park via Submersion site research; Scuba Guide; © OpenStreetMap contributors",
                 inputs=[dict(publisher=PUBLISHERS[k],url=url,licence=LICENCES[k],sha256=sha) for k,(url,sha) in PRODUCTS.items()],
                 subjectPublications=[TRAIL,TOURISM],sites=sites)
    stats=dict(records=len(sites),pins=len(sites),sourceObservations=Counter(r["family"] for r in rows),
               mergedSourceRows=len(rows)-len(sites),unplottedReasons=rejected,locationRoles=Counter(s["locationRole"] for s in sites))
    return release,stats


def compare(former,current):
    """Observation reconciliation only: called after the candidate has been built."""
    names=defaultdict(set)
    keys=defaultdict(set)
    def label(s):
        return s.get("country"),subject(s["name"])
    def identity(s):
        return {(r["lineage"],r["id"]) for r in s["sources"]}
    for i,s in enumerate(former):
        for key in identity(s):keys[key].add(i)
        names[label(s)].add(i)
    current_names=Counter(map(label,current))
    retained=Counter()
    counts=Counter()
    for s in current:
        hits=set().union(*(keys[k] for k in identity(s)))
        if hits:
            counts["sharedSource"]+=1
        elif current_names[label(s)]==1 and len(names[label(s)])==1 and specific(s["name"]):
            i,=names[label(s)]
            if B["distance"](s["position"],former[i]["position"])<=2:
                # Unique named observations in the same jurisdiction agree
                # within source plotting precision. Never a point admission.
                hits={i}
                counts["corroboratedCrossId"]+=1
        counts["added"]+=not hits
        counts["mergedFormerPins"]+=len(hits)>1
        retained.update(hits)
    removed=Counter(next(r["lineage"] for r in s["sources"] if r["id"]==s["positionSource"])
                    for i,s in enumerate(former) if not retained[i])
    return {**counts,"retained":len(retained),"removed":sum(removed.values()),"removedByPrimary":removed,
            "splitFormerPins":sum(n>1 for n in retained.values())}


if __name__=="__main__":
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--guide",type=Path,help="Local copy of the exact ODbL CSV (otherwise fetched)")
    ap.add_argument("--output",type=Path,help="Only write the independently pinned candidate; default is aggregate review")
    ap.add_argument("--compare-v11",action="store_true",help="Compare the finished candidate against the published detail tiles")
    args=ap.parse_args()
    release,stats=build(args.guide)
    print(json.dumps({**stats,"catalogueSha256":hashlib.sha256(B["encoded"](release)).hexdigest()},sort_keys=True))
    if args.compare_v11:
        base=HERE.parent/"chart"/"wreck-dives"/"v11-20261213"
        former=[s for cell in json.loads((base/"index.json").read_bytes())["cells"]["points"]
                for s in json.loads((base/"points"/(cell+".json")).read_bytes())]
        print(json.dumps(compare(former,release["sites"]),sort_keys=True))
    if args.output:
        B["write_candidate"](args.output,release,stats)
        (args.output/"credits.html").write_bytes((HERE/"visitor-wreck-credits.html").read_bytes().replace(b"\r\n",b"\n"))
