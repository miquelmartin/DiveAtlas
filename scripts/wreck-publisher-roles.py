"""Verify publisher-defined site roles. Never export primary register rows."""
import argparse
import csv
import hashlib
import html
import io
import json
import re
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


AGENT = "DiveAtlas/1.1 public wreck source verification (https://github.com/miquelmartin/DiveAtlas)"
NMS = "https://www.arcgis.com/sharing/rest/content/items/d4b084c880b546fabe38345461b563d2/data"
AWOIS = "https://web.archive.org/web/20240519095415id_/https://wrecks.nauticalcharts.noaa.gov/downloads/AWOIS_Wrecks.kml"
NMS_SHA = "ad657d26eb8a43824976ea1751538226c1af34626f680715667f255f108f2f0d"
AWOIS_SHA = "d8409b57f1d85a0f5a2b026f3bfd0e6fd1e073503b646906975a1d121b065884"
PROJECTION = Path(__file__).with_name("evidence")/"wikidata-subject-roles.json"


def fetch(url,digest=None):
    for attempt in range(3):
        try:
            with urlopen(Request(url,headers={"User-Agent":AGENT}),timeout=120) as resp:
                data = resp.read()
            break
        except HTTPError as exc:
            if attempt==2 or exc.code not in {429,502,503,504}:
                raise
            time.sleep(max(65,int(exc.headers.get("Retry-After","0"))))
    if digest and hashlib.sha256(data).hexdigest()!=digest:
        raise ValueError("Primary publisher edition changed; verify source roles before export")
    return data


def subjects(sub):
    ids = sorted({r["id"].removeprefix("wikidata_") for r in sub["sites"] if r["source"]=="wikidata"})
    if any(not re.fullmatch(r"Q[1-9]\d*",q) for q in ids):
        raise ValueError("Invalid source entity identity")
    return ids


def project(sub):
    ids = subjects(sub)
    roles,points = set(),set()
    for i in range(0,len(ids),200):
        if i:
            time.sleep(65)
        chunk = ids[i:i+200]
        # A ship's P625 and loss event alone are not a wreck-site position.
        query = ("SELECT ?item (COUNT(DISTINCT ?s) AS ?total) (COUNT(DISTINCT ?valid) AS ?usable) "
                 "(COUNT(DISTINCT ?scope) AS ?scoped) (COUNT(DISTINCT ?cls) AS ?wreck) WHERE { VALUES ?item { "+
                 " ".join("wd:"+q for q in chunk)+" } OPTIONAL { ?item p:P625 ?s . OPTIONAL { "
                 "?s wikibase:rank ?rank ; psv:P625 ?v . ?v wikibase:geoGlobe wd:Q2 . "
                 "FILTER(?rank!=wikibase:DeprecatedRank) BIND(?s AS ?valid) } OPTIONAL { "
                 "?s pq:P518|pq:P585|pq:P580|pq:P582|pq:P276 ?scope } } OPTIONAL { "
                 "?item wdt:P31 ?cls FILTER(?cls=wd:Q852190) } } GROUP BY ?item")
        data = json.loads(fetch("https://query.wikidata.org/sparql?"+urlencode({"query":query,"format":"json"})))
        bindings = data["results"]["bindings"]
        if sorted(r["item"]["value"].rsplit("/",1)[1] for r in bindings)!=chunk:
            raise ValueError("Incomplete site-role projection")
        for r in bindings:
            q = r["item"]["value"].rsplit("/",1)[1]
            if int(r["wreck"]["value"])==1:
                roles.add(q)
            if int(r["total"]["value"])==int(r["usable"]["value"])==1 and int(r["scoped"]["value"])==0:
                points.add(q)
    return {"property":"P31","value":"Q852190","orderedSubjectsSha256":hashlib.sha256("\n".join(ids).encode()).hexdigest(),
            "membership":"".join("1" if q in roles else "0" for q in ids),
            "singleEarthPoint":"".join("1" if q in points else "0" for q in ids)}


def wiki_roles(sub):
    ids = subjects(sub)
    data = PROJECTION.read_bytes().replace(b"\r\n",b"\n")
    result = json.loads(data)
    if (result["property"]!="P31" or result["value"]!="Q852190" or
            result["orderedSubjectsSha256"]!=hashlib.sha256("\n".join(ids).encode()).hexdigest() or
            any(len(result[k])!=len(ids) or set(result[k])-{"0","1"} for k in ("membership","singleEarthPoint"))):
        raise ValueError("Wikidata source-role projection does not match the pinned input")
    return (*({q for q,flag in zip(ids,result[k]) if flag=="1"} for k in ("membership","singleEarthPoint")),
            hashlib.sha256(data).hexdigest())


def inventories(sub,withholding,source_concern,site_notices):
    expected = {r["id"] for r in sub["sites"] if r["source"] in {"nms_ie","awois"} and "wreck" in r.get("types",())}
    seen,located,notices,derived = set(),{},{},{}
    def observe(key,positive,narrative,coords,label):
        if key not in expected:
            return
        if key in seen:
            raise ValueError("Ambiguous inventory identity")
        seen.add(key)
        warnings = set()
        if withholding.search(narrative):
            warnings.add("publisher position withholding")
        if not key.startswith("awois_") and source_concern({"description":narrative},{}):
            warnings.add("survey reports hazardous material")
        # AWOIS HISTORY contains Coast Survey inspection reports; historical
        # cargo, casualty causes and the general charted navigational danger
        # category do not themselves describe a present material hazard.
        if key.startswith("awois_"):
            warnings.update(site_notices({"surveying_details":narrative,"general_comments":"",
                                         "markers":"","circumstances_of_loss":""},"NOAA Office of Coast Survey"))
        if warnings:
            notices[key] = warnings
        elif positive:
            located[key] = (coords,label)

    nms = csv.DictReader(io.StringIO(fetch(NMS,NMS_SHA).decode("utf-8-sig"),newline=""))
    for r in nms:
        key = "ie_"+r["Wreck No"]
        cls = r["Classification"].casefold()
        positive = bool(r["Source of Co-ordinate"].strip()) and not re.search(
            r"aircraft|airplane|aeroplane|helicopter|obstruction|structure|anchor only",cls)
        observe(key,positive,r["Description"],(r["DD_Long"],r["DD_Lat"]),
                "National Monuments Service: approximate wreck centre")
        if key in expected and re.search(r"\bukho\b",r["Source of Co-ordinate"],re.I):
            derived[key] = r["Date_of_Loss_Year_Only"].strip()
    for match in re.finditer(r"<Placemark\b.*?</Placemark>",fetch(AWOIS,AWOIS_SHA).decode("utf-8"),re.S):
        fields = {k:html.unescape(v).strip() for k,v in re.findall(r"<th>(\w+)</th>\s*<td>(.*?)</td>",match[0],re.S)
                  if k in {"RECRD","GP_QUALITY","FEATURE_TYPE","HISTORY","LONDEC","LATDEC"}}
        positive = fields.get("GP_QUALITY") in {"High","Med"} and fields.get("FEATURE_TYPE","").startswith("Wreck - Submerged")
        observe("awois_"+fields.get("RECRD",""),positive,fields.get("HISTORY",""),(fields.get("LONDEC"),fields.get("LATDEC")),
                "NOAA AWOIS submerged wreck; position quality "+fields.get("GP_QUALITY",""))
    if seen!=expected:
        raise ValueError("Source inventory coverage changed")
    return located,notices,derived


if __name__=="__main__":
    parser = argparse.ArgumentParser(description="Refresh non-geographic Wikidata classifications for the entire input edition")
    parser.add_argument("snapshot",type=Path)
    parser.add_argument("new_projection",type=Path)
    args = parser.parse_args()
    result = project(json.loads(args.snapshot.read_bytes()))
    with args.new_projection.open("x",encoding="utf-8",newline="\n") as out:
        out.write(json.dumps(result,separators=(",",":"))+"\n")
    print(result["membership"].count("1"),"wreck subjects among",len(result["membership"]),"source entities")
