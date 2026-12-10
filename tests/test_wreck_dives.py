import runpy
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


if __name__ == "__main__":
    unittest.main()
