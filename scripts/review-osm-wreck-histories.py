"""Project nonspatial historical evidence for OSM wreck nodes. Never geocode an article."""
import argparse
import csv
import hashlib
import io
import json
import re
import runpy
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import zipfile

B = runpy.run_path(str(Path(__file__).with_name("build-wreck-dives.py")))
UK = runpy.run_path(str(Path(__file__).with_name("reconcile-wreck-register.py")))
AGENT = "DiveAtlas/1.1 public maritime heritage review (https://github.com/miquelmartin/DiveAtlas)"


def query(host, **params):
    url = f"https://{host}/w/api.php?"+urlencode(dict(format="json",formatversion=2,**params))
    with urlopen(Request(url,headers={"User-Agent":AGENT}),timeout=60) as response:
        result = json.load(response)
    if "error" in result or "continue" in result:
        raise ValueError(f"Incomplete historical source response from {host}")
    return result


def batches(values):
    values = sorted(set(values))
    for i in range(0,len(values),15):
        yield "|".join(values[i:i+15])


def needs_review(notes):
    return bool(B["SENSITIVE"].search(notes) or B["WITHHOLDING"].search(notes) or
        re.search(r"\b(?:ammun\w*|muniti\w*|ux[ob]|armed|armament|arms|weapons?|guns?|"
                  r"bombs?|shells|warheads?|torpedoes|artillery|missiles?|explosives?|"
                  r"naval mines?|minefield|depth charges?|nuclear|toxic|contaminated|hazardous|dangerous goods|"
                  r"oil spill|pollution|pipeline|submarine cable|"
                  r"(?:bombing|gunnery|practice|firing) (?:range|target)|"
                  r"(?:target (?:ship|practice)|used as (?:a |an )?target)|"
                  r"withheld|redacted|suppressed|disproved|wreck (?:was |has been )?(?:raised|removed))\b",notes,re.I))


def historical_context(notes):
    # Look for a loss AND a subsequent record of the actual wreck. Neither
    # a cargo class nor a ship class is required.
    loss = re.search(r"\b(?:sank|ran aground|foundered|was (?:scuttled|wrecked)|struck (?:a |the )?reef)\b",notes,re.I)
    site = re.search(r"\b(?:wreck(?:age)?|remains|shipwreck)\b[^.!?<>\n]{0,100}\b(?:rests?|lies|visib\w*|divers?|"
                     r"discovered|explored|surveyed|excavated|identified|protected|designated|listed)\b|"
                     r"\b(?:wreck diving|dive site|diving site|underwater archaeological site|"
                     r"shipwrecks? on the National Register of Historic Places)\b",notes,re.I)
    return bool(loss and site)


def matching_title(names,title):
    ship = B["norm"](re.sub(r"\s*\([^()]*\)\s*$","",title))
    return bool(ship and not B["GENERIC"].fullmatch(ship) and ship in names)


def register_accounts(identities):
    with urlopen(Request(UK["ITEM"]+"/data",headers={"User-Agent":AGENT}),timeout=120) as response:
        archive = response.read()
    if hashlib.sha256(archive).hexdigest()!=UK["DIGEST"]:
        raise ValueError("Primary register changed; review its new edition")
    matches = {}
    with zipfile.ZipFile(io.BytesIO(archive)) as z, z.open("Wrecks.txt") as stream:
        csv.field_size_limit(2**30)
        for r in csv.DictReader(io.TextIOWrapper(stream,encoding="utf-8-sig",newline=""),delimiter="\t"):
            key = (B["norm"](r["name"]),r["date_sunk"][:4])
            if key not in identities:
                continue
            # Use only identity, casualty and survey attributes. No archive
            # geometry, location estimates or register eligibility overrides.
            notes = " ".join((B["historical_review_text"](r["circumstances_of_loss"]),
                              *(B["historical_review_text"](r[k]) for k in ("type","surveying_details","general_comments","markers"))))
            if (key in matches or len(identities[key])!=1 or not r["circumstances_of_loss"] or not r["surveying_details"]
                    or not r["type"] or B["NONWRECK"].fullmatch(r["type"]) or not r["wreck_category"] or r["obstruction_category"]
                    or r["last_sensor"] not in UK["SENSORS"] and r["original_sensor"] not in UK["SENSORS"]
                    or UK["site_notices"](r) or UK["UNRESOLVED"].search(notes+" "+r["circumstances_of_loss"])
                    or UK["SITE_CAUTION"].search(notes) or B["UNCERTAIN"].search(notes+" "+r["circumstances_of_loss"])
                    or B["WITHHOLDING"].search(r["circumstances_of_loss"]) or needs_review(notes)):
                matches[key] = None
            else:
                matches[key] = UK["ITEM"]+"?f=pjson"
    return {identities[k][0]:url for k,url in matches.items() if url}, {
        oid for k,url in matches.items() if not url for oid in identities[k]}


def review(snapshot):
    if hashlib.sha256(snapshot.read_bytes()).hexdigest()!=B["SG"]:
        raise ValueError("Unexpected Scuba Guide snapshot")
    linked,identities,names = {},{},{}
    with snapshot.open(encoding="utf-8-sig",newline="") as src:
        for r in csv.DictReader(line for line in src if not line.startswith("#")):
            tags = json.loads(r["tags_json"])
            if r["kind"]!="wreck" or B["osm_role"](r["osm_type"],tags)!="wreck feature node":
                continue
            oid = "node/"+r["osm_id"]
            name,year = B["norm"](r["name"]),tags.get("wreck:date_sunk","")[:4]
            if len(name)>2 and not B["GENERIC"].fullmatch(name) and re.fullmatch(r"(?:1[4-9]|20)\d{2}",year):
                identities.setdefault((name,year),[]).append(oid)
            qid = tags.get("wikidata","")
            en = tags.get("wikipedia","")
            if not re.fullmatch(r"Q[1-9]\d*",qid):
                qid = ""
            title = en[3:].replace("_"," ") if en.startswith("en:") else ""
            if qid or title:
                linked[oid] = (qid,title)
                names[oid] = {B["norm"](n) for n in (r["name"],tags.get("name:en",""),*tags.get("alt_name","").split(";")) if n}
    titles = {}
    for ids in batches(q for q,_ in linked.values() if q):
        for q,entity in query("www.wikidata.org",action="wbgetentities",ids=ids,props="sitelinks",sitefilter="enwiki")["entities"].items():
            titles[q] = entity.get("sitelinks",{}).get("enwiki",{}).get("title","")
    articles,conflicts = {},set()
    for group in batches(titles.get(q) or t for q,t in linked.values() if titles.get(q) or t):
        response = query("en.wikipedia.org",action="query",titles=group,prop="pageprops|revisions",
                         ppprop="wikibase_item|disambiguation",rvprop="ids|content",rvslots="main")["query"]
        for page in response["pages"]:
            props = page.get("pageprops",{})
            if page.get("ns")!=0 or not page.get("revisions") or "disambiguation" in props:
                continue
            revision, = page["revisions"]
            notes = revision["slots"]["main"]["content"].replace("_"," ")
            if B["WITHHOLDING"].search(notes) or needs_review(B["historical_review_text"](notes)):
                conflicts.add(page["title"])
            elif historical_context(notes):
                articles[page["title"]] = (props.get("wikibase_item",""),revision["revid"])
        for n in response.get("normalized",[]):
            if n["to"] in conflicts:
                conflicts.add(n["from"])
            if n["to"] in articles:
                articles[n["from"]] = articles[n["to"]]
    approved,unresolved = register_accounts(identities)
    for oid,(q,t) in linked.items():
        title = titles.get(q) or t
        if title in conflicts or (title and not matching_title(names[oid],title)):
            approved.pop(oid,None)
            continue
        article = articles.get(title)
        if article and oid not in unresolved and (not q or article[0]==q):
            approved[oid] = "https://en.wikipedia.org/w/index.php?oldid="+str(article[1])
    if not approved:
        raise ValueError("No matching historical references")
    return {"attribution":"OSM object links: Scuba Guide / OpenStreetMap contributors (ODbL); historical facts: Wikipedia contributors and UK Hydrographic Office (OGL v3.0). No article text or positions reproduced.",
            "guideSha256":B["SG"],"ukhoArchiveSha256":UK["DIGEST"],"records":dict(sorted(approved.items()))}


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot",type=Path)
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    result = review(args.snapshot)
    with args.output.open("x",encoding="utf-8",newline="\n") as out:
        out.write(json.dumps(result,ensure_ascii=False,separators=(",",":"))+"\n")
    print(len(result["records"]),"linked historical accounts")
