"""Build only the fixed browser fixture, never an edition or an inventory extract."""
import hashlib
import json
import runpy
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

B = runpy.run_path(str(Path(__file__).resolve().parents[2]/"scripts"/"build-wreck-dives.py"))


def observation(key, name, tags, country="XX", version=1, kind="wreck"):
    return {"osm_id":key,"osm_type":"node","osm_url":"https://www.openstreetmap.org/node/"+key,
            "kind":kind,"name":name,"iso2":country,"status":"listed","osm_version":version,
            "tags_json":json.dumps(tags)}


def build(directory):
    # ODbL: the two pinned OSM extracts identify the same passenger liner.
    # This projection intentionally has no history, cargo, wiki or survey text.
    liner=observation("663869712","Baron Gautsch",{"historic":"wreck","seamark:type":"wreck"},"HR",11)
    twin={"source":"osm","id":"osm_node_663869712","source_ref":liner["osm_url"],"country_code":"HR",
          "name":liner["name"],"trust":"verified","types":["wreck"]}
    hull=observation("90000000001","Fixture hull",{"historic":"wreck"})
    marker=observation("90000000002","Fixture marker",{"man_made":"mooring","wreck:name":"Fixture hull"},kind="dive_site")
    entry=observation("90000000003","Fixture entry",{"scuba_diving:entry_point":"yes","wreck:name":"Fixture proxy"},kind="dive_site")
    unsited=observation("90000000004","Fixture without a coordinate",{"historic":"wreck"})
    points={("submersion",twin["id"]):{"lon":13.577778,"lat":44.940278}}
    for r,lon,lat in [(liner,13.577778,44.940278),(hull,1,2),(marker,1.02,2),(entry,1.035,2)]:
        points["scubaGuide","node/"+r["osm_id"]]={"lon":lon,"lat":lat}
    sites,stats=B["catalogue"]({"sites":[twin]},[entry,marker,liner,hull,unsited],public_points=points)
    assert stats["locationRoles"]=={B["HULL"]:2,B["ENTRY"]:1}
    release=B["publication"](sites,[],[],geometry_credit={"publisher":"Discovery test fixture",
                             "url":"https://example.invalid/test-chart"})
    with TemporaryDirectory() as tmp:
        manifest=Path(tmp)/"test-fixture.json"
        manifest.write_text(json.dumps({"catalogueSha256":hashlib.sha256(B["encoded"](release)).hexdigest()}))
        writer=B["write_candidate"]
        with patch.dict(writer.__globals__,PUBLIC_MAP_INPUT=manifest):
            writer(directory,release,stats)


if __name__=="__main__":
    build(Path(sys.argv[1]))
