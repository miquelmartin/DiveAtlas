import json
import hashlib
import runpy
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch


build = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "build-wreck-dives.py"))
catalogue = build["catalogue"]


def feature(i, **tags):
    return {"osm_url":f"https://www.openstreetmap.org/node/{i}", "osm_type":"node", "osm_id":str(i),
            "name":f"Fixture {i}", "kind":"wreck",
            "iso2":"XX", "status":"listed", "osm_version":1, "tags_json":json.dumps({"historic":"wreck",**tags}),
            "lon":1.125+i/100, "lat":2.125}


def candidate(sub, guide, **kwargs):
    # All records made by this fixture are fictional. The map input is a
    # second source, not a fallback to the inventory's numeric coordinates.
    points = {("scubaGuide",f"node/{r['osm_id']}"):{"lon":1.125+int(r["osm_id"])/100,"lat":2.125} for r in guide}
    return catalogue({"sites":sub},guide,**({"public_points":points}|kwargs))


class PublicationTest(unittest.TestCase):
    def test_public_nonspatial_records_cannot_be_filtered_by_a_private_condition(self):
        source = feature(1, access="permit")
        for update in ({"description":"Coordinates withheld."},{"reason":"on land"}):
            records,_ = candidate([],[dict(source,**update)])
            original, = records
            public, = build["publication"](records,[],[])["sites"]
            self.assertEqual(public["positionStatus"],"not published")
            self.assertEqual(public["sourceAccess"],["permit"])
            self.assertFalse({"publicationHolds","siteConcernEvidence","position"} & public.keys())
            self.assertFalse(any({"id","url"} & ref.keys() for ref in public["sources"]))
            self.assertIsNot(original,public)
        plotted, = candidate([],[source])[0]
        self.assertEqual(build["publication"]([plotted],[],[])["sites"],[plotted])
        for extra in ({"publicationHolds":["private reason"]},{"positionStatus":"reported site condition unresolved"}):
            with self.assertRaisesRegex(ValueError,"held record"):
                build["publication"]([dict(plotted,**extra)],[],[])

    def test_reading_links_follow_publication_and_do_not_require_english(self):
        refs = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"review-osm-wreck-histories.py"))["references"]
        sources = [{"catalog":"scubaGuide","lineage":"osm","id":"node/1"}]
        release = {"sites":[{"position":[1,2],"positionSource":"node/1","sources":sources},
                            {"positionStatus":"not published","sources":[{"catalog":"scubaGuide","lineage":"osm"}]}]}
        guide = [feature(1,wikipedia="de:Ein Schiff",**{"wikipedia:fr":"Un navire"}),
                 feature(2,wikipedia="en:Another ship",wikidata="Q123")]
        self.assertEqual(refs(guide,release),{"node/1":["https://de.wikipedia.org/wiki/Ein_Schiff",
                                                        "https://fr.wikipedia.org/wiki/Un_navire"]})
        self.assertEqual(refs([feature(1)],release),{})

    def test_service_era_access_and_heritage_do_not_veto_a_site_observation(self):
        vessel = dict(feature(1, access="private", heritage="1", **{"wreck:cargo":"ballast"}),
                      name="HMS Fixture",description="Former naval minelayer, lost 1942. War grave.",
                      status="excluded",reason="access=private in OpenStreetMap")
        twin = dict(source="osm",source_ref=vessel["osm_url"],id="osm_node_1",name=vessel["name"],
                    types=["artificial_reef","wreck"],country_code="XX",trust="verified",lon=1.1351,lat=2.1251)
        sites, _ = candidate([twin],[vessel],public_points={
            ("submersion","osm_node_1"):{"lon":1.1351,"lat":2.1251},("scubaGuide","node/1"):{"lon":1.135,"lat":2.125}})
        site, = sites
        self.assertEqual(site["positionSource"],"node/1")
        self.assertEqual(site["position"],[vessel["lon"],vessel["lat"]])
        self.assertEqual(site["typeSource"],"osm_node_1")
        self.assertEqual(site["types"],twin["types"])
        self.assertEqual(site["sourceAccess"],["private"])
        self.assertEqual(site["reportedLossYears"],[1942])
        self.assertEqual({q["lineage"] for q in site["sources"]},{"osm"})
        ref = next(r for r in site["sources"] if r["catalog"]=="scubaGuide")
        self.assertIn("war grave",ref["statusMentions"])

    def test_withholding_and_non_wreck_facilities_do_not_publish_geometry(self):
        for value in [dict(reason="position not republished"),dict(tags_json='{"historic":"wreck","military":"naval_base"}')]:
            with self.subTest(value=value), patch.dict(catalogue.__globals__,source_point=lambda r:self.fail("read withheld point")):
                row = dict(feature(1, **{"wreck:cargo":"ballast"}),**value)
                twin = dict(name=row["name"],country_code="XX",types=["wreck"],source="osm",trust="verified",
                            id="private-object",source_ref=row["osm_url"])
                site, = candidate([twin],[row])[0]
                self.assertNotIn("position",site)
                self.assertNotRegex(json.dumps(site),r"private-object|node/|osmVersion|openstreetmap\.org")

    def test_names_history_and_generic_warnings_are_not_site_hazards(self):
        row = dict(feature(1,hazard="yes",description="Also known as Depth Charge Wreck",
                           **{"wreck:cargo":"torpedoes","note":"No unexploded ordnance remains."}),name="Radiation")
        vessel, = candidate([],[row])[0]
        self.assertIn("position",vessel)
        self.assertNotIn("publicationHolds",vessel)
        tank = feature(2,military="tank")
        sites,stats = candidate([],[tank])
        self.assertEqual(sites,[])
        self.assertEqual(stats["excludedRows"],{"non_wreck_or_unsubstantiated_reef":1})
        area = dict(feature(3,hazard="yes"),osm_url="https://www.openstreetmap.org/way/3",osm_type="way")
        area_site, = candidate([],[area],public_points={("scubaGuide","way/3"):{"lon":3,"lat":2}})[0]
        self.assertEqual(area_site["locationRole"],build["AREA"])

    def test_ordinary_eligibility_does_not_depend_on_contents_or_language(self):
        row = feature(1)
        review = dict(subjectName=row["name"],jurisdiction="XX",scope="individual site",publisher="Archive",
                      title="Survey",reportedBy="Survey team",publicationDate="2025-01-01",
                      finding="condition under investigation")
        for prose in ("","Contaminated water reported near the wreck.","A crate was recovered from the wreck.",
                      "La carga fue recuperada.", "Formerly used for naval training."):
            site, = candidate([],[dict(row,description=prose,hazards="radiation")],location_reports=[review])[0]
            self.assertEqual((site["position"],site["locationRole"]),([1.135,2.125],build["HULL"]))
            self.assertFalse({"publicationHolds","siteConcernEvidence"} & site.keys())
        for finding in ("hull removed","publisher withholds location"):
            site, = candidate([],[row],location_reports=[{**review,"finding":finding}])[0]
            self.assertNotIn("position",site)

    def test_inventory_identity_and_role_are_not_extracted_from_historical_prose(self):
        vessel=feature(1)
        vessel["name"]="Fixture vessel"
        for lineage in ("fwc","noaa_reefs","ukho","nms_ie"):
            raw=dict(source=lineage,id="inventory",country_code="XX",name=vessel["name"],trust="verified",
                     types=["wreck"],source_ref="https://example.invalid/inventory",kind="register")
            points={("submersion","inventory"):{"lon":1.135,"lat":2.125,"role":build["REPORTED"]},
                    ("scubaGuide","node/1"):{"lon":1.135,"lat":2.125}}
            for history in ("","Cargamento recuperado.","Lost 1920.","Completely removed"):
                site,=candidate([dict(raw,description=history)],[dict(vessel,description="Lost 1918.")],public_points=points)[0]
                self.assertEqual((site["name"],site["locationRole"]),(vessel["name"],build["HULL"]))

    def test_unrelated_markers_do_not_establish_a_vessel(self):
        for row in [feature(1, **{"seamark:type":"mooring_buoy"}),feature(1, **{"scuba_diving:entry_point":"yes"}),
                    feature(1, **{"scuba_diving:shot_line":"yes"})]:
            with self.subTest(row=row):
                sites,_=candidate([],[row])
                self.assertNotIn("position",sites[0])

    def test_proxy_only_and_hull_plus_proxy_are_one_discovery_record(self):
        hull = feature(1)
        for tags,role in (({"scuba_diving:entry_point":"yes"},build["ENTRY"]),
                          ({"seamark:type":"buoy_special_purpose"},build["BUOY"]),
                          ({"man_made":"mooring"},build["MOORING"]),
                          ({"scuba_diving:shot_line":"yes"},build["SHOT"])):
            proxy = dict(feature(2,**tags,**{"wreck:name":hull["name"]}),name="Access marker",kind="dive_site")
            for guide in ([proxy],[proxy,hull],[hull,proxy]):
                sites,counts=candidate([],guide)
                site,=sites
                expected=role if len(guide)==1 else build["HULL"]
                self.assertEqual((site["name"],site["locationRole"],counts["locationRoles"]),(hull["name"],expected,{expected:1}))
            restricted = dict(hull,position_status="withheld")
            site, = candidate([],[proxy,restricted])[0]
            self.assertNotIn("position",site)
            if role==build["ENTRY"]:
                site, = candidate([],[dict(proxy,water="land")])[0]
                self.assertEqual(site["locationRole"],role)
        # A publisher duplicate link also works when the marker has a different name.
        proxy=dict(feature(2,**{"man_made":"mooring"}),name="Visitor marker",duplicate_of="listing:osm:node/1")
        self.assertEqual(len(candidate([],[proxy,hull])[0]),1)
        twin=dict(id="osm_node_1",source_ref=hull["osm_url"],source="osm",types=["wreck"],name=hull["name"],
                  country_code="XX",trust="verified")
        # Withdrawing a single observation retires its copies, not the associated marker.
        site,=candidate([twin],[proxy,hull],withdrawn_keys={("submersion","osm_node_1")})[0]
        self.assertEqual((site["positionSource"],site["locationRole"]),("node/2",build["MOORING"]))

    def test_output_requires_both_the_pinned_product_and_the_exact_public_catalogue(self):
        site,=candidate([],[feature(1)])[0]
        release=build["publication"]([site],[],[])
        writer=build["write_candidate"]
        with TemporaryDirectory() as tmp:
            path,manifest,out=(Path(tmp)/s for s in ("points.json","manifest.json","tiles"))
            path.write_text(json.dumps({"observations":[{"catalog":"scubaGuide","id":"node/1","role":build["HULL"],
                                                        "lon":1.135,"lat":2.125}]}))
            sha=lambda data:hashlib.sha256(data).hexdigest()
            spec=dict(inputDigests=[build["SUB"],build["SG"]],publisher="Fixture",licence="ODbL-1.0",
                      url="https://example.invalid/chart",sha256=sha(path.read_bytes()),
                      catalogueSha256=sha(build["encoded"](release)))
            manifest.write_text(json.dumps(spec))
            self.assertEqual(len(build["public_map_input"](path,manifest)[0]),1)
            path.write_text("{}")
            with self.assertRaisesRegex(ValueError,"digest mismatch"):
                build["public_map_input"](path,manifest)
            with patch.dict(writer.__globals__,PUBLIC_MAP_INPUT=manifest):
                with self.assertRaisesRegex(ValueError,"verified edition"):
                    writer(out,{**release,"sites":[dict(site,name="Unreviewed change")]},{"records":1,"pins":1})
                self.assertFalse(out.exists())

    def test_usable_point_survives_an_uncertain_identity_not_a_withdrawn_location(self):
        row = dict(feature(2, **{"wreck:cargo":"coal"}),description="Uncertain identity")
        other = dict(feature(3, **{"wreck:cargo":"coal"}),location_status="withdrawn")
        result,_ = candidate([],[row,other])
        by_name = {s["name"]:s for s in result}
        self.assertIn("identityNote",by_name[row["name"]])
        self.assertIn("position",by_name[row["name"]])
        self.assertNotIn("position",by_name[other["name"]])

    def test_unrelated_nearby_hulls_do_not_merge_on_name_and_distance(self):
        rows = [dict(feature(i, **{"wreck:cargo":"coal"}),name="Common Name") for i in [3,4]]
        rows[1]["lon"] = rows[0]["lon"]+.0001
        sites,_ = candidate([],rows)
        self.assertEqual(len([s for s in sites if s.get("position")]),2)

    def test_wreck_observation_and_context_do_not_depend_on_any_cargo_class(self):
        for tags in ({},{"wreck:cargo":""},{"wreck:cargo":"pottery"},{"wreck:cargo":"coal; ammunition"},
                     {"wreck:cargo":"position withheld; on land","wreck:cargo:planned":"report area centroid"}):
            with self.subTest(tags=tags):
                row = feature(1,**tags)
                site, = candidate([],[row])[0]
                self.assertEqual(site["position"],[row["lon"],row["lat"]])
                assessed, = candidate([],[feature(1,**tags,**{"scuba_diving:dangers:explosives":"no"})])[0]
                self.assertEqual(assessed["position"],site["position"])
        for changes,reason in [(dict(description="coordinates withheld; reported contamination"),"not published")]:
            sites,stats = candidate([],[dict(feature(1),**changes)])
            site, = sites
            self.assertNotIn("position",site)
            self.assertEqual(site["positionStatus"],reason)
            self.assertEqual(stats["unplottedReasons"],{"publisher position withholding":1})
        row = dict(feature(1),reason="on land (inland, not in a mapped lake)",status="excluded")
        twin = dict(source="osm",source_ref=row["osm_url"],name=row["name"],id="osm_node_1",types=["wreck"],
                    trust="verified",country_code="XX",lat=1,lon=2)
        site, = candidate([twin],[row])[0]
        self.assertEqual(site["positionStatus"],"source point is not a wreck site")

    def test_previously_mapped_register_report_is_not_a_survey(self):
        row = dict(id="ukho_1", source="ukho",name="Fixture",country_code="XX",types=["wreck"],lon=3.25,lat=4.5,
                   kind="register",trust="verified",source_ref="https://example.invalid/register")
        result,_ = candidate([row],[])
        self.assertNotIn("position",result[0])
        self.assertEqual(result[0]["positionStatus"],"no distributable wreck-associated point")
        result,_ = candidate([row],[],public_points={("submersion","ukho_1"):{"lon":3,"lat":4,"role":build["AREA"]}})
        self.assertEqual((result[0]["position"],result[0]["locationRole"]),([3,4],build["AREA"]))

    def test_primary_register_requires_a_matching_site_not_just_a_fix_or_historical_report(self):
        module = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"reconcile-wreck-register.py"))
        evaluate = module["evaluate"]
        row = dict(name="Fixture",description="steam ship, lost 1900",lon=1.5,lat=2.5)
        register = dict(name="FIXTURE",type="steam ship",date_sunk="19000201",status="Live",limits="",
                        water_level_effect="always under water/submerged",wreck_category="non-dangerous wreck",
                        obstruction_category="",last_sensor="acoustic sensor",original_sensor="Reported Sinking",
                        depth_method="found by multi-beam",surveying_details="Hull surveyed",cargo="grain",
                        circumstances_of_loss="",general_comments="",markers="",position_method="GPS",
                        horizontal_datum="WGD 2",latitude="2 30 N",longitude="1 30 E")
        with self.assertRaises(module["UnqualifiedPublication"]):
            evaluate(row,[register])
        # Isolate the fix and detection criteria from the edition-wide guard.
        gate = patch.dict(evaluate.__globals__,site_notices=module["publisher_notices"])
        gate.start()
        self.addCleanup(gate.stop)
        expected = evaluate(row,[register])
        self.assertEqual(expected[1]["hullDetection"],"found by multi-beam")
        no_manifest = {k:v for k,v in register.items() if k != "cargo"}
        for manifest in ({},{"cargo":""},{"cargo":"glassware"},{"cargo":"grain, military supplies"},
                         {"cargo":"ammunition, position withheld, centroid"}):
            with self.subTest(manifest=manifest):
                source = {**no_manifest,**manifest}
                self.assertEqual(evaluate(row,[source]),expected)
                self.assertEqual(evaluate(row,[dict(source,general_comments="Position withheld")]),
                                 ("publisher position withholding",None))
        self.assertIsNotNone(evaluate(dict(row,name="Radiation"),[dict(register,name="RADIATION")])[1])
        for change in (dict(last_sensor="",depth_method=""),dict(type="buoy"),dict(limits="area"),
                       dict(longitude="1 20 E"),dict(horizontal_datum="unknown"),
                       dict(surveying_details="Not located"),dict(general_comments="Position withheld")):
            with self.subTest(change=change):
                self.assertIsNone(evaluate(row,[dict(register,**change)])[1])
        negative = "1.1.1990 Not found."
        later = " 2.1.2020 Relevé du navire."
        found = dict(register,last_detection_year="20200102",surveying_details=negative+later)
        self.assertTrue(evaluate(row,[found])[1]["redetectedAfterSearch"])
        for change in (dict(surveying_details=later+negative),dict(general_comments="Position withheld"),
                       dict(surveying_details=negative.replace("1990","2021")+later)):
            self.assertIsNone(evaluate(row,[dict(found,**change)])[1])

    def test_confirmed_fix_does_not_resolve_a_mixed_survey_condition(self):
        u = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"reconcile-wreck-register.py"))
        row = dict(surveying_details="2.1.2020 Survey complete.",general_comments="",markers="",
                   circumstances_of_loss="Was carrying ammunition.",last_sensor="acoustic sensor",last_detection_year="20200102")
        for text in ("", "Material was found.", "Sampling is prohibited.",
                     "Possibly material; disposition not recorded.", "The site is now clear of all material."):
            report = dict(row,surveying_details=row["surveying_details"]+" "+text)
            self.assertTrue(u["current_survey"](report)[0])
            with self.assertRaises(u["UnqualifiedPublication"]):
                u["site_notices"](report)
        report = dict(row,surveying_details="Material was found. It is considered dangerous if disturbed.")
        self.assertEqual(u["site_notices"](report),{"survey reports hazardous material"})

    def test_same_casualty_notices_precede_alternate_geometry(self):
        u = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"reconcile-wreck-register.py"))
        row = dict(wreck_id="a",date_sunk="19000201",flag="XX",surveying_details="",markers="",
                   general_comments="",circumstances_of_loss="Was carrying coal.")
        other = dict(row,wreck_id="b",surveying_details="1.2.2020 Divers found live ordnance at the site. Position withheld.")
        notices = set(u["other_notices"](row,[row,other]))
        self.assertEqual(notices,{"publisher position withholding"})
        self.assertEqual(set(u["other_notices"](row,[dict(other,date_sunk="19000930")])),
                         {"related register survey needs review"})
        self.assertEqual(set(u["other_notices"](row,[dict(other,flag="YY")])),set())
        raw = dict(name="Fixture",country_code="XX",types=["wreck"],source="ukho",trust="verified",
                   source_ref="https://example.invalid/register",id="private-record")
        with patch.dict(catalogue.__globals__,source_point=lambda r:self.fail("read protected geometry")):
            site, = candidate([raw],[],withheld_keys={("submersion",raw["id"])})[0]
        self.assertEqual(site["publicationHolds"],["publisher position withholding"])
        self.assertNotRegex(json.dumps(site),"private-record|example.invalid")

    def test_history_is_not_a_site_decision(self):
        row = dict(feature(1),description="The search area contained a buoy; another wreck was raised.")
        site, = candidate([],[row])[0]
        self.assertEqual(site["position"],[row["lon"],row["lat"]])
        site, = candidate([],[dict(row,description="Equipment found nearby, condition uncertain.")])[0]
        self.assertEqual(site["locationRole"],build["HULL"])

    def test_explicit_survey_condition_cannot_escape_through_an_alternate_name_or_listing(self):
        notice = dict(feature(1),reason="coordinates withheld")
        aliases = dict(feature(2,alt_name=notice["name"]),name="Alias")
        alternate = dict(feature(3),name="Alternate",duplicate_of="listing:osm:node/2")
        with patch.dict(catalogue.__globals__,source_point=lambda r:self.fail("read protected geometry")):
            sites,_ = candidate([],[alternate,aliases,notice])
        self.assertEqual(len(sites),3)
        self.assertFalse(any("position" in s for s in sites))
        self.assertNotIn("node/",json.dumps(sites))

    def test_optional_full_loss_date_can_reconcile_independent_feature_reports(self):
        a = dict(feature(1,**{"wreck:date_sunk":"1928-06-07"}),name="SS Fixture")
        b = dict(feature(2,wikidata="Q123",**{"wreck:date_sunk":"7 June 1928"}),name="Wreck of Fixture")
        site, = candidate([],[a,b])[0]
        self.assertEqual(site["positionSource"],"node/2")
        self.assertIn("positionNote",site)
        separate,_ = candidate([],[a,dict(b,tags_json=json.dumps({"historic":"wreck","wreck:date_sunk":"1929-06-07"}))])
        self.assertEqual(len(separate),2)

    def test_primary_point_scope_without_history_and_no_substitute_for_a_withdrawn_statement(self):
        raw = dict(source="wikidata",id="wikidata_Q123",name="Fixture",country_code="XX",trust="verified",
                   source_ref="https://example.invalid/entity",lat=1,lon=2)
        accepted, = candidate([raw],[],wikidata_sites={"Q123"},wikidata_points={"Q123"},
                              public_points={("submersion","wikidata_Q123"):{"lon":2,"lat":1}})[0]
        self.assertEqual(accepted["position"],[2,1])
        self.assertEqual(accepted["types"],["wreck"])
        with patch.dict(catalogue.__globals__,source_point=lambda r:self.fail("read obsolete statement")):
            uncertain, = candidate([raw],[],wikidata_sites={"Q123"})[0]
        self.assertNotIn("position",uncertain)
        proxy,=candidate([raw],[],wikidata_sites={"Q123"},public_points={("submersion","wikidata_Q123"):{
                         "lon":3,"lat":4,"role":build["AREA"]}})[0]
        self.assertEqual((proxy["position"],proxy["locationRole"]),([3,4],build["AREA"]))

    def test_inventory_does_not_fill_in_a_missing_public_fix(self):
        row = dict(source="nms_ie",id="inventory-row",name="Fixture",country_code="XX",trust="verified",
                   kind="register",types=["wreck"],source_ref="https://example.invalid/inventory",lat=1,lon=2)
        site, = candidate([row],[])[0]
        self.assertNotIn("position",site)
        site, = candidate([row],[],public_points={("submersion","inventory-row"):{"lon":3,"lat":4}})[0]
        self.assertEqual((site["position"],site["locationRole"]),([3,4],build["REPORTED"]))


if __name__ == "__main__":
    unittest.main()
