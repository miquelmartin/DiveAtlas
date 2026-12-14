import runpy
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
R = runpy.run_path(str(ROOT/"scripts"/"reconcile-wreck-register.py"))
C = R["CONDITIONS"]


def claims(report,**fields):
    return list(C["statements"]("Fixture publisher",{"surveying_details":report,**fields},ukho_dates=True))


class RegisterConditions(unittest.TestCase):
    def test_only_a_later_dated_same_scope_clearance_supersedes(self):
        found = "1.2.2000 Divers found ammunition at the site."
        cleared = "1.2.2010 The entire site is now clear of all ammunition."
        for records in ([found,cleared],[cleared,found]):
            events = claims("\n".join(records))
            self.assertEqual(C["disposition"](events),"cleared")
        self.assertEqual(C["disposition"](claims(found.replace("ammunition","live ammunition")+"\n"+cleared)),"cleared")
        self.assertEqual(C["disposition"](claims(found+"\n"+cleared.replace("ammunition","hazardous material"))),"observed")
        for replacement,status in (
                (cleared.replace("2010","1999"),"observed"),
                (cleared.replace("2010","2000"),"unresolved report"),
                (cleared.replace("ammunition","radioactive material"),"observed"),
                (cleared.removeprefix("1.2.2010 "),"unresolved report"),
                ("1.2.2020 The ammunition was recovered.","unresolved report"),
                ("1.2.2020 Site scanned using multibeam.","observed")):
            with self.subTest(replacement=replacement):
                self.assertEqual(C["disposition"](claims(found+"\n"+replacement)),status)
        self.assertEqual(C["disposition"](claims(cleared+"\n1.2.2020 Divers found ammunition at the site.")),"observed")

    def test_partial_or_completed_work_is_not_a_clearance_certificate(self):
        event = claims("1.2.2010 Ordnance disposal operation was completed.")
        self.assertEqual(C["disposition"](event),"completed work only")
        self.assertEqual(C["disposition"](claims("1.2.2010 No ammunition found during this dive.")),"no recognized assertion")
        self.assertEqual(C["disposition"](claims("1.2.2010 The wreck may contain ammunition.")),"unresolved report")
        self.assertEqual(C["disposition"](claims("1.2.2010 All ammunition was cleared from the wreck.")),"completed work only")

    def test_retrospective_recovery_has_no_effective_date_from_the_report_heading(self):
        found = "1.2.2010 Divers found ammunition on the wreck."
        later_letter = "1.2.2020 All ammunition was removed from the wreck."
        for records in ([found,later_letter],[later_letter,found]):
            self.assertEqual(C["disposition"](claims("\n".join(records))),"unresolved report")
        # A dated assessment of the condition as of the report is different.
        self.assertEqual(C["disposition"](claims(found+"\n1.2.2020 The wreck is now clear of all ammunition.")),"cleared")

    def test_dates_and_provenance_belong_to_the_statement_not_the_record(self):
        ss = claims("H123/7 1.2.2001 Divers found ammunition at the site.",general_comments="The wreck still contains ammunition.")
        self.assertEqual([(s.publisher,s.field,str(s.reported)) for s in ss],
                         [("Fixture publisher","surveying_details","2001-02-01"),
                          ("Fixture publisher","general_comments","None")])
        for text in ("Surveyed 3.4.2010. Divers found ammunition at the site.",
                     "Reference to H123/7 3.4.2010. Divers found ammunition at the site.",
                     "1.2.2010 Routine search. Examined 3.4.2012. Divers found ammunition at the site.",
                     "1.2.2010 Routine search. - Divers found ammunition at the site."):
            self.assertEqual(C["disposition"](claims(text)),"unresolved report")
        dated, = claims("Previous entry.     H123/7 3.4.2010 Divers found ammunition at the site.")
        self.assertEqual(str(dated.reported),"2010-04-03")
        foreign = list(C["statements"]("Other publisher",{"inspection":"3.4.2010 Divers found ammunition at the site."}))
        self.assertIsNone(foreign[0].reported)

    def test_history_substitution_is_not_an_eligibility_decision(self):
        report = dict(surveying_details="",general_comments="",markers="",last_sensor="diver sighting",
                      last_detection_year="20250101",last_amended_date="20250201")
        for history in ("", "Torpedoes and ammunition listed in cargo.", "Perdu pendant la guerre.",
                        "A vessel was sunk by a bomb.", "Historically dispersed with explosives."):
            for primary,expected in [
                    ("",set()),
                    ("1.1.2010 Divers found ammunition at the site.",{"survey reports hazardous material"}),
                    ("1.1.2010 The entire site is now clear of all ammunition.",set()),
                    ("The wreck may contain ammunition.",{"reported site condition unresolved"})]:
                row = dict(report,surveying_details=primary+"\n"+history,cargo=history,
                           circumstances_of_loss=history,name=history)
                self.assertEqual(R["site_notices"](row),expected)
                row["markers"]="Coordinates withheld."
                self.assertEqual(R["site_notices"](row),expected|{"publisher position withholding"})

    def test_negative_historical_or_unrelated_subject_is_not_an_affirmation(self):
        for text in ("Before the sinking divers found ammunition at the site.",
                     "Divers found no ammunition at the site.","Divers found shells at the site.",
                     "Not confirmed whether ammunition was found on the wreck.",
                     "All ammunition was removed from another wreck.",
                     "Training manual: if ammunition is found at the site, report it."):
            self.assertEqual(claims("1.2.2010 "+text),[])

    def test_an_old_mention_is_not_itself_a_claim_or_a_review_disposition(self):
        def comparison(row):
            return {"former flag"} if any(w in row["surveying_details"].casefold() for w in ("ammunition","ordnance")) else set()
        def fields(text):
            return dict(surveying_details=text,general_comments="",markers="")
        rows = [fields("Carrying ammunition."),fields("Carrying ammunition, ordnance disposition unclear."),
                fields("1.2.2000 Divers found ammunition on the wreck."),fields("Ordnance?")]
        audit = R["audit_conditions"](rows,comparison)
        self.assertEqual(audit["priorCoverage"],{"explicit statement or other context throughout":2,
                                                 "uninterpreted: date not attributable":2})
        self.assertNotIn("position",audit)
        with self.assertRaisesRegex(ValueError,"three survey fields"):
            R["audit_conditions"]([dict(rows[0],lat="")],comparison)


if __name__=="__main__":
    unittest.main()
