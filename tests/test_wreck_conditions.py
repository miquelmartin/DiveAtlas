import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


ROOT = Path(__file__).resolve().parents[1]
R = runpy.run_path(str(ROOT/"scripts"/"reconcile-wreck-register.py"))
C = R["CONDITIONS"]


def claims(report,**fields):
    return list(C["statements"]("Fixture publisher",{"surveying_details":report,**fields},ukho_dates=True))


class RegisterConditions(unittest.TestCase):
    def trace_notice(self,text):
        run = C["read_report_evidence"].__globals__
        interpret = run["report_facts"]
        events = []
        def capture(*args):
            facts = interpret(*args)
            events.extend(facts)
            return facts
        with patch.dict(run,report_facts=capture):
            try:
                decision, = R["site_notices"]({"surveying_details":text})
            except R["UnqualifiedPublication"] as stop:
                decision = stop.source_notice
        return decision,events

    def test_notice_binds_the_cause_not_the_recipient_or_activity(self):
        warning = "The inspection office was notified of a potential risk to personnel from ordnance present on this hull."
        later = "3.2.2020 The entire site is now clear of all ordnance."
        for history in ("", "Formerly carrying timber.", "La carga del ultimo viaje fue madera."):
            actual,facts = self.trace_notice(history+"\n1.2.2018 "+warning)
            self.assertEqual(actual,"reported site condition unresolved")
            appraisal, = facts
            self.assertEqual((appraisal.finding,appraisal.party_role,appraisal.scope),
                             ("qualified risk assessment","notified party","wreck"))
            self.assertNotEqual(appraisal.party,appraisal.subject)
            self.assertTrue(appraisal.relayed)
        self.assertEqual(self.trace_notice(warning.replace("inspection office","Munitions and Recovery Group")),
                         self.trace_notice(warning))
        actual,_ = self.trace_notice("Danger to workers posed by ordnance in the wreck.")
        self.assertEqual(actual,"survey reports hazardous material")
        for before in (warning.replace("was notified","should be notified"),warning.replace("was notified","was not notified"),
                       warning.replace("potential risk","no risk"),warning.replace("on this hull","nearby"),
                       warning.replace("from ordnance present","from traffic around ordnance"),
                       warning.replace("to personnel","to navigation"),warning.replace("ordnance present","a metal plate"),
                       "The manual says: "+warning, "At the time of loss "+warning.lower(),
                       "1.2.2018 "+warning+"\n"+later):
            with self.subTest(before=before):
                self.assertEqual(self.trace_notice(before)[0],R["NO_SOURCE_NOTICE"])
        self.assertEqual(self.trace_notice("1.2.2018 "+warning+"\n"+later.replace("ordnance","ammunition"))[0],
                         "reported site condition unresolved")

    def test_completed_work_on_a_different_subject_does_not_consume_a_new_observation(self):
        joint = "The frame has been removed%s live rounds can be found on this wreck."
        for separator in ("", ";", "."):
            self.assertEqual(self.trace_notice(joint%separator)[0],"survey reports hazardous material")
        for report in ("Divers have removed some live rounds from the wreck.",
                       "The frame has been removed. No live rounds were found on the wreck.",
                       "The frame has been removed; live rounds were recovered from this wreck.",
                       "The inspection recovered possibly hazardous material on this wreck.",
                       "The team recovered a fragment thought to be hazardous material on this wreck."):
            self.assertEqual(self.trace_notice(report)[0],R["NO_SOURCE_NOTICE"])
        self.assertEqual(self.trace_notice("A bracket was recovered and possibly hazardous material was found on the wreck.")[0],
                         "reported site condition unresolved")
        for original in ("Material1","An unidentified sample"):
            attribution = original+" recovered by the inspection team, possibly hazardous material"
            result,facts = self.trace_notice(attribution+" from a box on this wreck.")
            self.assertEqual(result,R["NO_SOURCE_NOTICE"])
            self.assertIn("possible identification of recovered item",{f.finding for f in facts})
            self.assertEqual(self.trace_notice(attribution+" still present on this wreck.")[0],
                             "reported site condition unresolved")

    def test_qualified_visible_contents_are_not_their_container(self):
        body = "On this wreck an inspection panel is open, revealing what appears to be live ammunition."
        notice,facts = self.trace_notice(body)
        self.assertEqual(notice,"reported site condition unresolved")
        container,observed = facts
        self.assertEqual(container.finding,"inspected container")
        self.assertEqual((observed.finding,observed.scope),("qualified finding","wreck"))
        self.assertEqual(observed.relative_to,container.subject)
        self.assertNotEqual(observed.subject,observed.relative_to)
        notice,facts = self.trace_notice("On this wreck material7 is open, revealing what appears to be radioactive material.")
        self.assertEqual(notice,"reported site condition unresolved")
        outer,inner = facts
        self.assertEqual((outer.category,outer.subject),("material7",inner.relative_to))
        self.assertNotEqual(outer.category,inner.category)
        for history in ("", "Formerly used for training.", "Ancien navire de commerce."):
            self.assertEqual(R["site_notices"]({"surveying_details":body,"circumstances_of_loss":history}),{notice})
        for contrary in (body.replace("this wreck","a different wreck"),body.replace("live ammunition","an empty case"),
                         body.replace("live ammunition","no hazardous material"),
                         body.replace("live ammunition","hazardous material which was subsequently recovered"),
                         body.replace("live ammunition","hazardous material depicted in a drawing"),
                         body.replace("inspection panel","diagram"),body.replace("is open","is not open"),
                         'The cargo manifest describes "live ammunition in a box".'):
            with self.subTest(contrary=contrary):
                self.assertEqual(self.trace_notice(contrary)[0],R["NO_SOURCE_NOTICE"])

    def test_cause_of_a_restriction_is_not_a_neighbour_or_negated_permission(self):
        body = "Permission to enter cannot be granted because of the possible presence of hazardous material on this wreck."
        self.assertEqual(self.trace_notice(body)[0],"reported site condition unresolved")
        actual,facts = self.trace_notice(body.replace("cannot be granted","is granted"))
        self.assertEqual(actual,"reported site condition unresolved")
        self.assertFalse(any("restriction" in f.finding for f in facts))
        for contrary in (body.replace("possible presence","absence"),body.replace("possible presence of","traffic around"),
                         body.replace("this wreck","a different wreck"),
                         "Entry is prohibited because of traffic near hazardous material on the wreck."):
            with self.subTest(contrary=contrary):
                self.assertEqual(self.trace_notice(contrary)[0],R["NO_SOURCE_NOTICE"])

    def test_collective_appraisal_requires_a_bound_inspection_group(self):
        body = "Material1 and material2 were found on the wreck. "
        for request in ("Inspectors proposed removal of these hazards.",
                        "The team has been requested to assist by marking these hazards."):
            self.assertEqual(self.trace_notice(body+request)[0],"survey reports hazardous material")
            self.assertEqual(self.trace_notice(body.replace("material2","loose timbers")+request)[0],R["NO_SOURCE_NOTICE"])
        for contrary in ("An investigation ruled out these hazards.", "These hazards were never substantiated.",
                         "If confirmed, inspectors proposed removal of these hazards.",
                         "The manual discussed the removal of these hazards."):
            self.assertEqual(self.trace_notice(body+contrary)[0],R["NO_SOURCE_NOTICE"])
        self.assertEqual(self.trace_notice("Material found at this site and described as unsafe.")[0],
                         "survey reports hazardous material")

    def test_an_alternative_identification_is_not_an_affirmation_of_either_object(self):
        body = "Radioactive material or empty containers were seen on the wreck."
        self.assertEqual(self.trace_notice(body)[0],"reported site condition unresolved")
        self.assertEqual(self.trace_notice(body.replace("or","and"))[0],"survey reports hazardous material")
        self.assertEqual(self.trace_notice("Radioactive material was seen in blue or green boxes on the wreck.")[0],
                         "survey reports hazardous material")
        for join,notice in (("and","survey reports hazardous material"),("or","reported site condition unresolved")):
            result,facts = self.trace_notice("Live "+join+" spent ammunition were found on the wreck.")
            self.assertEqual(result,notice)
            self.assertEqual([(f.stated_state,f.subject) for f in facts],[("live","subject1"),("spent","subject2")])

    def test_incoming_report_preserves_alternative_scope_and_does_not_make_investigator_an_eyewitness(self):
        frame = "The site is being examined by Fictional Team following a report that %s have been found %s."
        both = "either in the wreckage or nearby"
        actual,events = self.trace_notice(frame%("small objects",both))
        self.assertEqual(actual,R["NO_SOURCE_NOTICE"])
        ref, = events
        self.assertEqual((ref.subject,ref.party,ref.party_role,ref.scope,ref.relayed,ref.stated_state),
                         ("subject1","observer1","investigator","wreck or nearby",True,"unspecified"))
        for obj,target,expected in (("live munitions",both,"reported site condition unresolved"),
                                    ("live munitions","on a different wreck",R["NO_SOURCE_NOTICE"]),
                                    ("no live munitions",both,R["NO_SOURCE_NOTICE"])):
            self.assertEqual(self.trace_notice(frame%(obj,target))[0],expected)
        actual,facts = self.trace_notice(frame%("no small objects",both))
        self.assertEqual(actual,R["NO_SOURCE_NOTICE"])
        self.assertEqual([(f.finding,f.relayed) for f in facts],[("negative inspection; subject unclassified",True)])
        elsewhere = (frame%("live munitions","on the wreck")).replace("The site","A different wreck")
        self.assertEqual(self.trace_notice(elsewhere)[0],R["NO_SOURCE_NOTICE"])
        with self.assertRaises(R["UnqualifiedPublication"]) as stopped:
            R["require_condition_coverage"]()
        self.assertIsNone(stopped.exception.source_notice)

    def test_anonymous_assessor_and_elliptical_appraisal_keep_the_correct_subject(self):
        finding = "3.2.2018 Fragments of ammunition remain in the debris"
        credit = " and these were considered by Fictional Material Company to be very dangerous if disturbed."
        actual,facts = self.trace_notice(finding+credit)
        self.assertEqual(actual,"survey reports hazardous material")
        observed,assessed = facts
        self.assertEqual((observed.subject,observed.report_unit),(assessed.subject,assessed.report_unit))
        self.assertEqual((observed.party,assessed.party,assessed.party_role),(None,"observer1","assessor"))
        self.assertNotIn("Fictional",repr(facts))
        self.assertEqual(self.trace_notice(finding+credit.replace("Material Company","Munitions and Recovery Group")),
                         (actual,facts))
        for wording in ("not to be", "to not be", "never to be"):
            actual,facts = self.trace_notice(finding+credit.replace("to be",wording))
            self.assertEqual(actual,R["NO_SOURCE_NOTICE"])
            self.assertEqual((facts[-1].finding,facts[-1].subject,facts[-1].party_role),
                             ("negative risk assessment",facts[0].subject,"assessor"))

        observation = "Radioactive instruments found in a box."
        denial = "Not thought to be a hazard."
        actual,facts = self.trace_notice(observation+" "+denial)
        self.assertEqual(actual,R["NO_SOURCE_NOTICE"])
        observed,assessed = facts
        self.assertEqual((observed.subject,observed.stated_state),(assessed.subject,"radioactive"))
        self.assertEqual(assessed.finding,"negative assessment; subject unclassified")
        actual,facts = self.trace_notice("1.2.2010 Ammunition found in a box.\n1.2.2011 "+denial)
        self.assertEqual(actual,R["NO_SOURCE_NOTICE"])
        self.assertIsNone(facts[-1].subject)
        self.assertNotEqual(facts[0].report_unit,facts[-1].report_unit)

    def test_inventory_modifier_belongs_to_an_item_not_every_item_of_its_class(self):
        phrase = "Packets of live factory-sealed ammunition"
        actual,facts = self.trace_notice(phrase+" beside a frame.")
        self.assertEqual(actual,"reported site condition unresolved")
        observed, = facts
        self.assertEqual((observed.stated_state,observed.scope),("live","relative to an unbound referent"))
        self.assertIsNotNone(observed.relative_to)
        self.assertNotEqual(observed.subject,observed.relative_to)
        actual,facts = self.trace_notice(phrase+" beside a frame. These are deemed dangerous if disturbed.")
        self.assertEqual(actual,"reported site condition unresolved")
        self.assertEqual((facts[-1].finding,facts[-1].relative_to),("affirmative risk assessment",facts[0].relative_to))
        for text in (phrase+" were recovered.", phrase.replace("live","inert")+" beside a frame.",
                     "Live containers of ammunition beside a frame.", "Packets of live fish next to ammunition beside a frame.",
                     "The cargo manifest describes "+phrase+" beside a frame.", phrase+" on a different wreck."):
            self.assertEqual(self.trace_notice(text)[0],R["NO_SOURCE_NOTICE"])
        later = "4.1.2020 The entire site is now clear of all ammunition."
        original = "2.1.2010 "+phrase+" on the wreck."
        self.assertEqual(self.trace_notice(original)[0],"survey reports hazardous material")
        self.assertEqual(self.trace_notice(original+"\n"+later)[0],R["NO_SOURCE_NOTICE"])
        self.assertEqual(self.trace_notice(original+"\n"+later+"\n5.1.2021 Inspectors found ammunition on the wreck.")[0],
                         R["NO_SOURCE_NOTICE"])
        self.assertEqual(self.trace_notice(original.replace("on the wreck","beside a frame")+"\n"+later)[0],
                         "reported site condition unresolved")

    def test_notice_check_cannot_read_a_locator_or_authorize_an_unqualified_record(self):
        class SurveyFieldsOnly(dict):
            def get(self,key,default=None):
                if key not in (*R["SURVEY_FIELDS"],"circumstances_of_loss"):
                    raise AssertionError(f"Unexpected request for {key}")
                return super().get(key,default)

        report = SurveyFieldsOnly(surveying_details="Inspectors found material. It is dangerous if disturbed.")
        self.assertEqual(R["site_notices"](report),{"survey reports hazardous material"})
        report["surveying_details"] = "Routine inspection."
        with self.assertRaises(R["UnqualifiedPublication"]):
            R["site_notices"](report)
        report["general_comments"] = "Coordinates withheld."
        self.assertEqual(R["site_notices"](report),{"publisher position withholding"})

    def test_scoped_condition_and_supersession_in_the_actual_guard(self):
        notice = R["site_notices"]
        found = "1.1.2010 Divers found live ordnance on the wreck."
        later = "2.1.2020 The entire site is now clear of all live ordnance."
        for separate in ("1.1.2011 A wheel was found at the stern.", "2.1.2009 Some live ordnance was removed.",
                         "The vessel was formerly carrying timber.", "La carga del ultimo viaje fue madera."):
            self.assertEqual(notice({"surveying_details":found+"\n"+separate}),{"survey reports hazardous material"})
        self.assertEqual(notice({"surveying_details":found+"\n2.1.2020 Some live ordnance was removed."}),
                         {"reported site condition unresolved"})
        for entries in ((found,later),(later,found)):
            with self.assertRaises(R["UnqualifiedPublication"]):
                notice({"surveying_details":"\n".join(entries)})
            with self.assertRaises(R["UnqualifiedPublication"]):
                notice({"surveying_details":"\n".join(entries).replace("clear of all live ordnance","clear of all ordnance")})
            self.assertEqual(notice({"surveying_details":"\n".join(entries).replace("clear of all live ordnance",
                                                                                   "clear of all radioactive material")}),
                             {"survey reports hazardous material"})
            self.assertEqual(notice({"surveying_details":"\n".join(entries)},"Other publisher"),
                             {"reported site condition unresolved"})
        for text in ("Debris was found at the stern.", "Sampling is prohibited due to vessel traffic.",
                     "Live ordnance on board at the time of loss.", "The manual says \"live ordnance remains on site\".",
                     "No live ordnance was found on the wreck."):
            with self.assertRaises(R["UnqualifiedPublication"]):
                notice({"general_comments":text})

    def test_a_surveys_appraisal_belongs_to_the_inspected_object(self):
        guard = R["site_notices"]
        for wording in ("A quantity of ammunition was found in dangerous condition.",
                        "Ammunition observed in a hazardous condition.", "Ammunition was reported to be unsafe if disturbed."):
            self.assertEqual(guard({"surveying_details":wording}),{"survey reports hazardous material"})
        for wording in ("Ammunition was found next to a crane in dangerous condition.",
                        "Ammunition was found in dangerous conditions.", "No ammunition was found in dangerous condition.",
                        "Ammunition was found in a corroded condition.", "Ammunition was reported to be in good condition.",
                        "The manual says \"ammunition was found in dangerous condition\"."):
            with self.assertRaises(R["UnqualifiedPublication"]):
                guard({"surveying_details":wording})

    def test_guard_audit_counts_abstentions_and_refuses_a_false_clearance(self):
        rows = [dict(surveying_details=s,markers="",general_comments="") for s in
                ("Routine inspection.","Position withheld.","Ammunition found on site. It is dangerous if disturbed.")]
        audit = R["audit_conditions"]
        self.assertEqual(audit(rows)["publicationGuardOutcomes"],{"edition unqualified":1,"explicit publisher withholding":1,
                                                                  "survey reports hazardous material":1})
        with patch.dict(audit.__globals__,site_notices=lambda _:set()):
            with self.assertRaisesRegex(ValueError,"Unexpected publication decision"):
                audit(rows)
        with patch.dict(audit.__globals__,site_notices=Mock(side_effect=R["UnqualifiedPublication"])):
            with self.assertRaisesRegex(ValueError,"lost a supported publication notice"):
                audit(rows[-1:])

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
            for primary in ("", "1.1.2010 Divers found ammunition at the site.",
                            "1.1.2010 The entire site is now clear of all ammunition.", "The wreck may contain ammunition."):
                fields = {k:report[k] for k in R["SURVEY_FIELDS"]}
                expected = R["anonymous_reading"]({**fields,"surveying_details":primary})
                row = dict(report,surveying_details=primary+"\n"+history,cargo=history,
                           circumstances_of_loss=history,name=history)
                self.assertEqual(R["anonymous_reading"]({k:row[k] for k in fields}),expected)
                with self.assertRaises(R["UnqualifiedPublication"]):
                    R["site_notices"](row)
                row["markers"]="Coordinates withheld."
                self.assertEqual(R["site_notices"](row),{"publisher position withholding"})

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
