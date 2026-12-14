import json
from pathlib import Path
import runpy
import unittest


build = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "build-wreck-discovery.py"))


class Discovery(unittest.TestCase):
    def test_bad_locations_are_local_and_distinct_losses_account_for_alternatives(self):
        bulk = b"""Wreck No,Wreck Name,DD_Long,DD_Lat,Classification,Description
A,One,1,2,Unknown,omitted
A,One,1,200,Unknown,omitted
B,Two,0,0,Unknown,omitted
C,Three,0,3,Boat,omitted
D,Four,181,1,Unknown,omitted
E,Five,2,1,Airplane,omitted
"""
        rows, counts, _ = build["project"]([("nms", bulk)])
        self.assertEqual([r[1] for r in rows], ["ie_A", "ie_C"])
        self.assertNotIn("omitted", json.dumps(rows))
        self.assertEqual(counts["rejectedLocationRows"], 2)
        self.assertEqual(counts["distinctWrecksLost"]["rejected"], 1)
        self.assertEqual(counts["distinctWrecksLost"]["missing"], 1)
        self.assertEqual(counts["products"]["nms"]["counts"]["notVesselWreck"], 1)

    def test_withholding_follows_the_same_object_not_nearby_observations(self):
        guide = b"""osm_type,osm_id,name,lon,lat,kind,reason,duplicate_of
node,1,Hidden,1,2,wreck,position not republished,
way,2,,1,2,wreck,no name,
"""
        sub = json.dumps({"metadata": {"total_count": 1, "sources": {"osm": {}}}, "sites": [
            {"id": "osm_node_1", "source": "osm", "types": ["reef", "wreck"], "name": "Hidden",
             "lon": 1, "lat": 2, "description": "ignored"}]}).encode()
        rows, counts, _ = build["project"]([("submersion", sub), ("scubaGuide", guide)])
        self.assertEqual([r[1] for r in rows], ["osm_way_2"])
        self.assertEqual(counts["distinctWrecksLost"]["withheld"], 1)
        self.assertEqual(counts["products"]["submersion"]["counts"]["withheld"], 1)

    def test_explicit_duplicates_and_unique_named_pairs_not_coincident_hulls(self):
        def row(key, name, link=None):
            return ["fixture", key, name, [1, 2], "point", link]
        groups = build["reconcile"]([
            row("osm_node_1", "SS Example"), row("osm_way_2", "Wrack Example", "osm_node_1"),
            row("ukho_4", "Example"), row("ie_2", "Other"), row("ie_3", "Other"),
            row("ukho_5", "Other"), row("ukho_6", ""), row("ie_7", "")])
        self.assertEqual(len(groups["osm_node_1"]), 3)
        self.assertEqual(len(groups), 6)

    def test_ukho_conversion_and_malformed_minutes(self):
        self.assertEqual(build["point"]("ukho", "1 30 W", "2 15 S"), [-1.5, -2.25])
        self.assertEqual(build["point"]("ukho", "1 60 W", "2 15 S"), "invalid")

    def test_shared_guide_is_not_a_shared_wreck_when_names_differ(self):
        guide = b"""osm_type,osm_id,name,lon,lat,kind,reason,duplicate_of
node,1,Alpha,1,2,wreck,,guide
way,2,SS Alpha,1,2,wreck,,guide
node,3,Bravo,1,2,wreck,,guide
"""
        rows, _, _ = build["project"]([("scubaGuide", guide)])
        self.assertEqual(set(build["reconcile"](rows)), {"osm_node_1", "osm_node_3"})

    def test_listing_link_does_not_merge_two_tugs_or_strip_their_numbers(self):
        guide = b"""osm_type,osm_id,name,lon,lat,kind,reason,duplicate_of
node,1,Tug 21,1,2,wreck,,
node,2,Tug 22,1,2,wreck,,listing:osm:node/1
node,3,North Star,1,2,wreck,,listing:osm:node/1
way,4,Wreck of the SS North Star,1,2,wreck,,listing:osm:node/3
node,5,Bow,1,2,wreck,,listing:osm:node/3
node,6,Polaris (formerly North Star),1,2,wreck,,listing:osm:node/3
"""
        rows, _, _ = build["project"]([("scubaGuide", guide)])
        rows.extend([["ukho", "ukho_6", "North Star", [1, 2], "Register position", None],
                     ["submersion", "osm_node_2", "Tug 22", [1, 2], "Register position", None]])
        groups = build["reconcile"](rows)
        self.assertEqual(set(groups), {"osm_node_1", "osm_node_2", "osm_node_3"})
        self.assertEqual([len(groups[f"osm_node_{i}"]) for i in (1, 2, 3)], [1, 2, 5])

    def test_dive_marker_needs_unique_nearby_matching_subject(self):
        def row(number, name, role, lon=1):
            return ["submersion", f"osm_node_{number}", name, [lon, 2], role, None]
        marker = row(1, "Example Shipwreck", "Dive site or entry point")
        feature = row(2, "MS Example", "Mapped wreck feature")
        self.assertEqual(len(build["reconcile"]([feature, marker])), 1)
        for other in [row(3, "Example", "Mapped wreck feature"),
                      row(4, "Example", "Dive site or entry point", 2)]:
            self.assertEqual(len(build["reconcile"]([feature, other])), 2)
        self.assertEqual(len(build["reconcile"]([feature, marker, row(5, "Example", "Mapped wreck feature")])), 3)


if __name__ == "__main__":
    unittest.main()
