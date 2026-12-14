import json
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
A = runpy.run_path(str(ROOT/"scripts"/"review-wreck-source-roles.py"))
register = runpy.run_path(str(ROOT/"scripts"/"reconcile-wreck-register.py"))


def feature(i, **tags):
    return {"name":"Fixture", "iso2":"XX", "kind":"wreck", "osm_type":"node", "osm_id":str(i),
            "osm_url":f"https://www.openstreetmap.org/node/{i}", "lon":1.25, "lat":2.5,
            "tags_json":json.dumps({"historic":"wreck",**tags})}


def notice(name,scope="individual site"):
    return {"scope":scope,"subjectName":name,"jurisdiction":"XX","reportedBy":"Survey team",
            "publisher":"Archive","title":"Post-clearance report","publicationDate":"2024-06-01",
            "finding":"residual hazardous material"}


def compare(rows, claims=(), prior=()):
    return A["compare"]({"sites":[]},rows,{"sites":[{"position":[1.25,2.5],"positionSource":f"node/{i}",
        "sources":[{"id":f"node/{i}","lineage":"osm","url":f"https://www.openstreetmap.org/node/{i}"}]} for i in prior]},claims)


class SourceRoles(unittest.TestCase):
    def test_role_does_not_depend_on_article_language_loss_phrase_or_presence_of_history(self):
        for tags in ({},{"wikipedia":"fr:Épave"},{"name:ja":"船","description":"épave historique"},
                     {"wikidata":"Q123","wikipedia":"en:An unrelated historical narrative"}):
            with self.subTest(tags=tags):
                result = compare([feature(1,**tags)])
                self.assertEqual(result["roleAndNoticeGroups"],1)
                self.assertEqual(result["additionalRoleObjects"],1)
        vessel = dict(feature(1),description="Former ordnance carrier. Lost while transporting ammunition.")
        self.assertEqual(compare([vessel])["roleAndNoticeGroups"],1)

    def test_only_site_observations_join_and_no_source_ids_leave_the_report(self):
        row = feature(123456,**{"name:ja":"遺跡"})
        result = compare([row],[notice("遺跡"),notice("",scope="regional")])
        self.assertEqual(result["subjectJoins"],{"unique source identity":1,"regional; not assigned to a site":1})
        self.assertEqual(result["roleAndNoticeGroups"],0)
        self.assertNotRegex(json.dumps(result),"123456|遺跡|node/|Fixture|1\\.25|2\\.5")
        for bad in [{"publicationDate":"unknown"},{"reportedBy":""}]:
            with self.assertRaises(ValueError):
                compare([row],[{**notice("Fixture"),**bad}])
        with patch.dict(A["compare"].__globals__,valid_fix=lambda _:self.fail("read protected geometry")):
            compare([row],[notice("Fixture")])

    def test_ambiguous_names_do_not_establish_a_condition_or_collapse_records(self):
        a,b = feature(1),feature(2)
        self.assertEqual(compare([a,b])["sourceIdentityGroups"],2)
        result = compare([a,b],[notice("Fixture")])
        self.assertEqual(result["subjectJoins"],{"ambiguous":1})
        self.assertEqual(result["roleAndNoticeGroups"],0)
        named = dict(feature(3),name="Different ship",duplicate_of="listing:osm:node/1")
        self.assertEqual(compare([a,named])["roleAndNoticeGroups"],2)
        paired = dict(b,duplicate_of="listing:osm:node/1")
        self.assertEqual(compare([a,paired],[notice("Fixture")])["subjectJoins"],{"unique source identity":1})
        chain = [feature(1,wikidata="Q1"), paired, dict(feature(3,wikidata="Q2"),duplicate_of="listing:osm:node/2")]
        for rows in (chain, list(reversed(chain))):
            self.assertEqual(compare(rows)["sourceIdentityGroups"],3)

    def test_independent_namesake_in_other_catalogue_makes_the_join_ambiguous(self):
        vessel = dict(id="fixture-register",name="Fixture",country_code="XX",types=["wreck"],source="register")
        def result(sub):
            return A["compare"]({"sites":[sub]},[feature(1)],{"sites":[]},[notice("Fixture")])
        self.assertEqual(result(vessel)["subjectJoins"],{"ambiguous":1})
        twin = dict(vessel,source="osm",source_ref=feature(1)["osm_url"])
        self.assertEqual(result(twin)["subjectJoins"],{"unique source identity":1})

    def test_withholding_non_site_geometry_and_source_notices_survive_history_removal(self):
        for candidate in (dict(feature(1),reason="position withheld"),feature(1,hazard="radioactive"),
                          feature(1,note="Live ordnance remains aboard."),feature(1,**{"seamark:type":"mooring_buoy"}),
                          dict(feature(1),lon=float("nan")),dict(feature(1),water="land")):
            with self.subTest(case=candidate):
                self.assertEqual(compare([candidate],prior=[1])["formerObjectsWithoutRole"],1)

    def test_structured_register_count_needs_detection_and_fix_not_casualty_prose(self):
        row = dict(name="Fixture",id="ukho_1",source="ukho",types=["wreck"],lon=1.5,lat=2.5)
        report = dict(wreck_id="1",name="FIXTURE",water_level_effect="always under water/submerged",
                      limits="",obstruction_category="",status="live",type="steam ship",wreck_category="non-dangerous wreck",
                      last_sensor="acoustic sensor",original_sensor="",depth_method="",horizontal_datum="WGD 2",
                      position_method="survey",longitude="1 30 E",latitude="2 30 N")
        with self.assertRaises(register["UnqualifiedPublication"]):
            A["compare_register"]({"sites":[row]},{"sites":[]},[report],register)
        fixture = {**register,"site_notices":register["publisher_notices"]}
        def result(reports):
            return A["compare_register"]({"sites":[row]},{"sites":[]},reports,fixture)
        self.assertEqual(result([report])["additional"],1)
        self.assertEqual(result([dict(report,circumstances_of_loss="Aucune information.")]),result([report]))
        earlier = result([dict(report,surveying_details="Not found on an earlier survey.")])
        self.assertEqual(earlier["additional"],1)
        self.assertEqual(earlier["matchingFixesWithSearchOrSiteCorrectionInSurveySeries"],{"additional":1})
        for reports in ([report,report],[dict(report,last_sensor="")],[dict(report,longitude="1 31 E")],
                        [dict(report,horizontal_datum="unconfirmed")]):
            self.assertEqual(result(reports)["neither"],1)

    def test_primary_notice_on_another_report_precedes_any_fix_comparison(self):
        vessel = dict(id="ukho_1",source="ukho",name="Ferry",types=["wreck"])
        report = dict(wreck_id="1",name="Ferry",type="steam ship",date_sunk="19200220",water_level_effect="always under water/submerged",
                      limits="",obstruction_category="",status="live",wreck_category="non-dangerous wreck",
                      last_sensor="diver sighting",original_sensor="",depth_method="")
        alternate = dict(report,wreck_id="2",markers="Coordinates withheld.")
        fixture = {**register,"site_notices":register["publisher_notices"]}
        with patch.dict(A["compare_register"].__globals__,valid_fix=lambda _:self.fail("read withheld fix")):
            result = A["compare_register"]({"sites":[vessel]},{"sites":[]},[report,alternate],fixture)
        self.assertEqual(result["primaryDecisions"],{"publisher position withholding":1})

    def test_supplement_after_publication_checks_unique_source_identity_type_and_fix(self):
        corroborate = runpy.run_path(str(ROOT/"scripts"/"review-wreck-surveys.py"))["corroborate"]
        row = dict(wreck_id="1",type="barge",last_senso="diver sighting",original_s="",position_m="GPS")
        accepted = {"ukho_1":{"vesselType":"Barge","positionMethod":"gps"}}
        def result(*rows):
            return corroborate([{"properties":r} for r in rows],accepted,tuple(row))
        self.assertIn("ukho_1",result(row))
        self.assertFalse(result(dict(row,wreck_id="2")))
        self.assertFalse(result(dict(row,position_m="unknown")))
        self.assertFalse(result(row,dict(row,type="boat")))

    def test_worldwide_mixed_inputs_are_not_an_approved_public_map_product(self):
        build = A["B"]
        with patch.object(Path,"mkdir",side_effect=AssertionError("created output before validation")):
            with self.assertRaisesRegex(ValueError,"No verified public geometry"):
                build["public_map_input"](None,manifest=Path("no-such-manifest.json"))

    def test_inventory_placement_role_is_not_inferred_from_reef_name_or_loss_history(self):
        base = dict(id="placement",source="fwc",types=["wreck"],lat=1,lon=2,name="Ship Reef")
        def counts(desc):
            return A["compare_placements"]({"sites":[dict(base,description=desc)]},{"sites":[]})
        self.assertEqual(counts("Barge, site d'immersion")["additional"],1)
        self.assertEqual(counts("Concrete blocks, reef named after a historic ship")["additional"],0)


if __name__=="__main__":
    unittest.main()
