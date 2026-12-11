import runpy
import json
import unittest
from pathlib import Path
from unittest.mock import patch


build = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "build-wreck-dives.py"))


class ClassificationTest(unittest.TestCase):
    def test_types_follow_publisher_not_position(self):
        names = ("Fixture ferry", "Fixture barge", "Fixture tug", "Fixture reef")

        def sub(i, types):
            return {"id": f"sub-{i}", "name": names[i], "country_code": "XX", "types": types,
                    "source_ref": f"https://www.openstreetmap.org/node/{i}", "source": "osm",
                    "trust": "verified", "lon": i + .1234, "lat": 1.2345}

        def scuba(i, kind):
            return {"osm_url": f"https://www.openstreetmap.org/node/{i}", "osm_version": "1",
                    "iso2": "XX", "name": names[i], "kind": kind, "status": "listed",
                    "tags_json": '{"sport":"scuba_diving"}', "listing_url": "https://example.invalid/",
                    "lon": str(i + .1235), "lat": "1.2345"}

        catalogue = build["catalogue"]
        allowed = {("XX", name.lower()) for name in names}
        with patch.dict(catalogue.__globals__, reviewed=lambda: allowed):
            sites, _ = catalogue({"sites": [sub(0, ["artificial_reef", "wreck"]), sub(1, ["wreck", "lake"])]},
                                 [scuba(0, "wreck"), scuba(2, "wreck"), scuba(3, "dive-spot")])
        by_name = {s["name"]: s for s in sites}
        self.assertEqual(set(by_name), set(names[:3]))
        for name, types, source in [(names[0], ["artificial_reef", "wreck"], "sub-0"),
                                    (names[1], ["wreck", "lake"], "sub-1"),
                                    (names[2], ["wreck"], "node/2")]:
            self.assertEqual(by_name[name]["types"], types)
            self.assertEqual(by_name[name]["typeSource"], source)
        self.assertEqual(by_name[names[0]]["positionSource"], "node/0")
        self.assertEqual(by_name[names[0]]["position"], [.1235, 1.2345])

    def test_dive_directory_exclusion_is_not_wreck_exclusion(self):
        def feature(i, reason, tags):
            return {"osm_url": f"https://www.openstreetmap.org/node/{i}", "osm_version": "1",
                    "iso2": "XX", "name": f"Fixture {i}", "kind": "wreck", "status": "excluded",
                    "tags_json": json.dumps(tags), "reason": reason, "duplicate_of": "", "listing_url": "",
                    "lon": "1.12345", "lat": "2.12345"}
        features = [
            feature(1, "visible at high tide (not a dive site)", {"historic": "wreck", "wreck:type": "sailboat"}),
            feature(2, "business or facility (not a dive site)", {"historic": "wreck"}),
            feature(3, "no name", {"historic": "wreck"}),
        ]
        sites, _ = build["catalogue"]({"sites":[]}, features)
        by_name = {s["name"]:s for s in sites}
        self.assertEqual(set(by_name), {"Fixture 1", "Fixture 3"})
        self.assertEqual(by_name["Fixture 1"]["sources"][0]["decisionReason"], "visible at high tide")
        self.assertEqual(by_name["Fixture 1"]["position"], [1.12345, 2.12345])
        self.assertNotIn("position", by_name["Fixture 3"])

    def test_withheld_identity_is_never_geolocated_or_serialized_from_either_source(self):
        sub = {"id":"private-object-123456", "source":"osm", "source_ref":"https://www.openstreetmap.org/node/123456",
               "name":"Test ferry", "country_code":"XX", "types":["wreck"], "trust":"verified", "kind":"register",
               "description":"Ferry, lost 1980", "website":"https://example.invalid/feature/private-object"}
        sg = {"osm_url":sub["source_ref"], "osm_version":"11", "iso2":"XX", "name":"Test ferry", "kind":"wreck",
              "tags_json":'{"historic":"wreck","access":"private"}', "status":"excluded",
              "reason":"access=private in OpenStreetMap (ref: private-object)", "duplicate_of":""}
        unsafe_label = dict(sub, name="Grid 12.345 56.789", id="private-object-234567",
                            source_ref="https://example.invalid/private-object-234567", hazards="protected")
        build_catalogue = build["catalogue"]
        with patch.dict(build_catalogue.__globals__, point=lambda r: self.fail("read a withheld position")):
            sites, _ = build_catalogue({"sites":[sub, unsafe_label]}, [sg])
        self.assertEqual({s["name"] for s in sites}, {"Test ferry", "Unnamed wreck"})
        for s in sites:
            self.assertEqual(s["positionStatus"], "not published")
            self.assertNotIn("position", s)
        self.assertNotRegex(json.dumps(sites), r"private-object|123456|12\.345|56\.789|node/|example\.invalid|osmVersion")


if __name__ == "__main__":
    unittest.main()
