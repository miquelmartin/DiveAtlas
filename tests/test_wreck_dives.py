import hashlib
import json
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch


build = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "build-wreck-dives.py"))
catalogue = build["catalogue"]


def feature(i, **tags):
    return {"osm_url":f"https://www.openstreetmap.org/node/{i}", "osm_type":"node", "osm_id":str(i),
            "name":f"Fixture {i}", "kind":"wreck",
            "iso2":"XX", "status":"listed", "osm_version":1, "tags_json":json.dumps({"historic":"wreck",**tags}),
            "lon":1.125+i/100, "lat":2.125}


def candidate(sub, guide, **kwargs):
    return catalogue({"sites":sub}, guide, geometry=({}, {}, {}),surveys={},contexts={},**kwargs)


class PublicationTest(unittest.TestCase):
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
        sites, _ = candidate([twin],[vessel],histories={"node/1":"https://example.invalid/history"})
        site, = sites
        self.assertEqual(site["positionSource"],"node/1")
        self.assertEqual(site["position"],[vessel["lon"],vessel["lat"]])
        self.assertEqual(site["typeSource"],"osm_node_1")
        self.assertEqual(site["types"],twin["types"])
        self.assertEqual(site["sourceAccess"],["private"])
        self.assertEqual(site["reportedLossYears"],[1942])
        self.assertEqual({q["lineage"] for q in site["sources"]},{"osm"})
        self.assertIn("war grave",site["sources"][1]["statusMentions"])

    def test_explicit_withholding_and_actual_hazards_precede_geometry(self):
        for value in [dict(reason="position not republished"),dict(description="unexploded ordnance"),
                      dict(hazards="radiation"),dict(description="Live ordnance remains aboard."),
                      dict(tags_json='{"historic":"wreck","military":"naval_base"}'),
                      dict(tags_json='{"historic":"wreck","scuba_diving:dangers:explosives":"yes"}')]:
            with self.subTest(value=value), patch.dict(catalogue.__globals__,source_point=lambda r:self.fail("read withheld point")):
                row = dict(feature(1, **{"wreck:cargo":"ballast"}),**value)
                twin = dict(name=row["name"],country_code="XX",types=["wreck"],source="osm",trust="verified",
                            id="private-object",source_ref=row["osm_url"])
                site, = candidate([twin],[row])[0]
                self.assertEqual(site["positionStatus"],"not published")
                self.assertNotRegex(json.dumps(site),r"private-object|node/|osmVersion|openstreetmap\.org")

    def test_names_history_and_generic_warnings_are_not_site_hazards(self):
        row = dict(feature(1,hazard="yes",description="Also known as Depth Charge Wreck",
                           **{"wreck:cargo":"torpedoes","note":"No unexploded ordnance remains."}),name="Radiation")
        vessel, = candidate([],[row],histories={"node/1":"https://example.invalid/history"})[0]
        self.assertIn("position",vessel)
        self.assertNotIn("publicationHolds",vessel)
        tank = feature(2,military="tank")
        sites,stats = candidate([],[tank])
        self.assertEqual(sites,[])
        self.assertEqual(stats["excludedRows"],{"non_wreck_or_unsubstantiated_reef":1})
        area = dict(feature(3,hazard="yes"),osm_url="https://www.openstreetmap.org/way/3",osm_type="way")
        nonspatial, = candidate([],[area])[0]
        self.assertEqual(nonspatial["positionStatus"],"source point is not a wreck site")
        self.assertNotIn("publicationHolds",nonspatial)

    def test_specific_source_warnings_and_cited_assessments_precede_site_positions(self):
        for warning in ("radiation","explosives"):
            site, = candidate([],[feature(1,hazard=warning)])[0]
            self.assertEqual(site["publicationHolds"],["DiveAtlas safety screen"])
            self.assertTrue(site["siteConcernEvidence"])
        row = feature(1)
        review = dict(name=row["name"],country="XX",shape="node",citation="Independent inspection",
                      finding="Residual concern is being assessed.",status="under review")
        other = dict(feature(2),name=row["name"],iso2="YY")
        sites,_ = candidate([],[row,other],histories={"node/2":"https://example.invalid/history"},site_reviews=[review])
        by_country = {s["country"]:s for s in sites}
        self.assertEqual(by_country["XX"]["publicationHolds"],["site-specific hazard under review"])
        self.assertNotIn("position",by_country["XX"])
        self.assertIn("position",by_country["YY"])
        with self.assertRaisesRegex(ValueError,"ambiguous"):
            candidate([],[row,dict(other,iso2="XX")],site_reviews=[review])

    def test_marker_or_report_area_is_not_a_site_even_if_reviewed(self):
        for row in [feature(1, **{"seamark:type":"mooring_buoy"}),feature(1, **{"scuba_diving:entry_point":"yes"}),
                    dict(feature(1),osm_url="https://www.openstreetmap.org/way/1"),
                    dict(feature(1),description="report area centroid")]:
            with self.subTest(row=row):
                oid = row["osm_url"].split(".org/")[1]
                sites,_=catalogue({"sites":[]},[row],geometry=({}, {}, {}),surveys={},contexts={oid:{"publication":"site"}})
                self.assertNotIn("position",sites[0])

    def test_usable_point_survives_an_uncertain_identity_not_a_withdrawn_location(self):
        row = dict(feature(2, **{"wreck:cargo":"coal"}),description="Uncertain identity")
        other = dict(feature(3, **{"wreck:cargo":"coal"}),description="Wreck withdrawn")
        result,_ = candidate([],[row,other],histories={f"node/{i}":"https://example.invalid/history" for i in (2,3)})
        by_name = {s["name"]:s for s in result}
        self.assertIn("identityNote",by_name[row["name"]])
        self.assertIn("position",by_name[row["name"]])
        self.assertNotIn("position",by_name[other["name"]])

    def test_unrelated_nearby_hulls_do_not_merge_on_name_and_distance(self):
        rows = [dict(feature(i, **{"wreck:cargo":"coal"}),name="Common Name") for i in [3,4]]
        rows[1]["lon"] = rows[0]["lon"]+.0001
        sites,_ = candidate([],rows,histories={f"node/{i}":"https://example.invalid/history" for i in (3,4)})
        self.assertEqual(len([s for s in sites if s.get("position")]),2)

    def test_wreck_observation_and_context_do_not_depend_on_any_cargo_class(self):
        for tags in ({},{"wreck:cargo":""},{"wreck:cargo":"pottery"},{"wreck:cargo":"coal; ammunition"},
                     {"wreck:cargo":"position withheld; on land","wreck:cargo:planned":"report area centroid"}):
            with self.subTest(tags=tags):
                row = feature(1,**tags)
                site, = candidate([],[row],histories={"node/1":"https://example.invalid/history"})[0]
                self.assertEqual(site["position"],[row["lon"],row["lat"]])
                unresolved, = candidate([],[row])[0]
                self.assertEqual(unresolved["positionStatus"],"independent site context unresolved")
                assessed, = candidate([],[feature(1,**tags,**{"scuba_diving:dangers:explosives":"no"})])[0]
                self.assertNotIn("position",assessed)
        for changes,reason in [(dict(lat=float("nan")),"invalid source coordinate"),
                               (dict(description="coordinates withheld; unexploded munitions"),"not published")]:
            sites,stats = candidate([],[dict(feature(1),**changes)],histories={"node/1":"https://example.invalid/history"})
            site, = sites
            self.assertNotIn("position",site)
            self.assertEqual(site["positionStatus"],reason)
            self.assertEqual(stats["unplottedReasons"],{
                "DiveAtlas safety screen + publisher position withholding" if reason=="not published" else reason:1})
        row = dict(feature(1),reason="on land (inland, not in a mapped lake)",status="excluded")
        twin = dict(source="osm",source_ref=row["osm_url"],name=row["name"],id="osm_node_1",types=["wreck"],
                    trust="verified",country_code="XX",lat=1,lon=2)
        site, = candidate([twin],[row],histories={"node/1":"https://example.invalid/history"})[0]
        self.assertEqual(site["positionStatus"],"source point is not a wreck site")

    def test_previously_mapped_register_report_is_not_a_survey(self):
        row = dict(id="ukho_1", source="ukho",name="Fixture",country_code="XX",types=["wreck"],lon=3.25,lat=4.5,
                   kind="register",trust="verified",source_ref="https://example.invalid/register")
        key = ("submersion",row["id"])
        geom = ({key:[1.125,2.125]}, {key:"old-pin"}, {key:{"id":row["id"],"surveyEvidence":"archived report"}})
        result,_ = catalogue({"sites":[row]},[],geometry=geom,surveys={},contexts={})
        self.assertNotIn("position",result[0])
        self.assertEqual(result[0]["positionStatus"],"register position not verified for publication")
        result,_ = catalogue({"sites":[row]},[],geometry=geom,surveys={row["id"]:{"surveyEvidence":"diver sighting"}},contexts={})
        self.assertEqual(result[0]["position"],[row["lon"],row["lat"]])

    def test_primary_register_requires_a_matching_site_not_just_a_fix_or_historical_report(self):
        evaluate = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"reconcile-wreck-register.py"))["evaluate"]
        row = dict(name="Fixture",description="steam ship, lost 1900",lon=1.5,lat=2.5)
        register = dict(name="FIXTURE",type="steam ship",date_sunk="19000201",status="Live",limits="",
                        water_level_effect="always under water/submerged",wreck_category="non-dangerous wreck",
                        obstruction_category="",last_sensor="acoustic sensor",original_sensor="Reported Sinking",
                        depth_method="found by multi-beam",surveying_details="Hull surveyed",cargo="grain",
                        circumstances_of_loss="",general_comments="",markers="",position_method="GPS",
                        horizontal_datum="WGD 2",latitude="2 30 N",longitude="1 30 E")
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
                self.assertIsNone(evaluate(row,[dict(source,surveying_details="Divers found live ordnance on the wreck.")])[1])
        self.assertIsNotNone(evaluate(dict(row,name="Radiation"),[dict(register,name="RADIATION")])[1])
        for change in (dict(last_sensor="",depth_method=""),dict(type="buoy"),dict(limits="area"),
                       dict(longitude="1 20 E"),dict(horizontal_datum="unknown"),dict(date_sunk="1910"),
                       dict(surveying_details="Not located"),dict(general_comments="Position withheld")):
            with self.subTest(change=change):
                self.assertIsNone(evaluate(row,[dict(register,**change)])[1])
        negative = "1.1.1990 Not found."
        later = " 2.1.2020 Wreck located by survey."
        found = dict(register,last_detection_year="20200102",surveying_details=negative+later)
        self.assertTrue(evaluate(row,[found])[1]["redetectedAfterSearch"])
        for change in (dict(surveying_details=later+negative),dict(general_comments="Position withheld"),
                       dict(surveying_details=negative.replace("1990","2021")+later)):
            self.assertIsNone(evaluate(row,[dict(found,**change)])[1])

    def test_same_casualty_notices_precede_alternate_geometry(self):
        u = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"reconcile-wreck-register.py"))
        row = dict(wreck_id="a",date_sunk="19000201",flag="XX",surveying_details="",markers="",
                   general_comments="",circumstances_of_loss="Was carrying coal.")
        other = dict(row,wreck_id="b",surveying_details="Divers found live ordnance at the site. Position withheld.")
        notices = set(u["other_notices"](row,[row,other]))
        self.assertEqual(notices,{"publisher position withholding","survey reports hazardous material"})
        self.assertEqual(set(u["other_notices"](row,[dict(other,date_sunk="19000930")])),
                         {"related register survey needs review"})
        self.assertEqual(set(u["other_notices"](row,[dict(other,flag="YY")])),set())
        raw = dict(name="Fixture",country_code="XX",types=["wreck"],source="ukho",trust="verified",
                   source_ref="https://example.invalid/register",id="private-record")
        with patch.dict(catalogue.__globals__,source_point=lambda r:self.fail("read protected geometry")):
            site, = catalogue({"sites":[raw]},[],geometry=({}, {}, {}),surveys={raw["id"]:{"surveyEvidence":"diver sighting"}},
                              contexts={},register_notices={raw["id"]:notices})[0]
        self.assertEqual(site["publicationHolds"],["DiveAtlas safety screen","publisher position withholding"])
        self.assertNotRegex(json.dumps(site),"private-record|example.invalid")

    def test_voyage_description_is_not_a_post_loss_survey(self):
        review = build["historical_review_text"]
        self.assertNotIn("ammunition",review("The wreck was carrying ammunition when it sank."))
        for observation in ("Divers found a cargo of ammunition.", "A survey found material still present.",
                            "Carrying out a pipeline survey."):
            self.assertEqual(review(observation),observation)

    def test_partial_edition_does_not_publish_pending_or_non_site_observations(self):
        observations = {"accepted":{"surveyEvidence":"acoustic sensor"},"open":{},"land":{}}
        verified = {"allRegisterDecisions":{"matched observed hull":3},"records":observations}
        review = {"observedEvidenceSha256":hashlib.sha256(json.dumps(observations,sort_keys=True,separators=(",",":")).encode()).hexdigest(),
                  "pendingIndividualReviews":1,"notSitePoints":1}
        primary = {**verified,"records":{"accepted":observations["accepted"]},"spatialReview":review,"source":"https://example.invalid"}
        common = dict(name="Fixture",country_code="XX",types=["wreck"],source="ukho",trust="verified",
                      source_ref="https://example.invalid/register",lon=1.5,lat=2.5)
        sub = {"sites":[dict(common,id=k,water="land" if k=="land" else "ocean") for k in observations]}
        notices = {}
        surveys = build["reviewed_register"](verified,primary,notices,sub)
        sites,_ = catalogue(sub,[],geometry=({}, {}, {}),surveys=surveys,contexts={},register_notices=notices)
        self.assertEqual({s["id"] for s in sites if "position" in s},{"accepted"})
        self.assertEqual({s["positionStatus"] for s in sites if "position" not in s},
                         {"individual site review pending","source point is not a wreck site"})
        with self.assertRaisesRegex(ValueError,"Unaccounted"):
            build["reviewed_register"](verified,{**primary,"spatialReview":{**review,"pendingIndividualReviews":0}}, {},sub)


if __name__ == "__main__":
    unittest.main()
