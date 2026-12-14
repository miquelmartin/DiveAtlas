import runpy
import unittest
from pathlib import Path


MODULE = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"wreck-survey-conditions.py"))


class AnonymousSurveyEvidence(unittest.TestCase):
    def read(self, text):
        return MODULE["read_report_evidence"]("Fixture publisher", {"inspection":text}, ukho_dates=True)

    def test_physical_findings_are_not_risk_assessments(self):
        for text in ("2.1.2010 Material and timber were seen among the wreckage.",
                     "2.1.2010 The inspection found several pieces of material on this wreck.",
                     "2.1.2010 There is material lying around the site, mixed with gravel.",
                     "2.1.2010 The structure still contains boxes full of material.",
                     "2.1.2010 Pieces of debris including material are scattered on the site.",
                     "2.1.2010 The debris consists of masonry, amongst which are pieces of material.",
                     "2.1.2010 Several bundles of material lie underneath the timbers.",
                     "2.1.2010 The crane was recovered and material was then sighted on the wreck."):
            with self.subTest(text=text):
                result = self.read(text)
                self.assertIn("physical finding",result["evidence"])
                self.assertNotIn("affirmative risk assessment",result["evidence"])

    def test_caveats_and_actual_warnings_are_separate_from_presence(self):
        neutral = self.read("2.1.2010 Material was observed in the wreck. Not thought to be a hazard.")
        self.assertIn("physical finding",neutral["evidence"])
        self.assertIn("negative risk assessment",neutral["evidence"])
        self.assertNotIn("affirmative risk assessment",neutral["evidence"])
        self.assertIn("affirmative risk assessment",self.read("2.1.2010 Material is still present, considered dangerous if disturbed.")["evidence"])
        restriction = self.read("2.1.2010 Work is prohibited because of material contained in this structure.")
        self.assertIn("activity restriction cites object",restriction["evidence"])
        self.assertNotIn("affirmative risk assessment",restriction["evidence"])
        self.assertIn("qualified finding",self.read("2.1.2010 Material may remain on site.")["evidence"])
        for text in ("Material reportedly present near another site.",
                     "Material found on site, and the current is dangerous.",
                     "Material coexists with timber; diving is prohibited due to vessel traffic.",
                     "Material not considered dangerous by inspectors.",
                     "The dangerous current obstructed inspection of material."):
            self.assertNotIn("affirmative risk assessment",self.read(text)["evidence"])
        self.assertIn("negative risk assessment",self.read("Material found at this site (not considered hazardous).")["evidence"])

    def test_inventory_scope_survives_unknown_nouns_without_identifying_material(self):
        for text in ("An iron wheel was found at the stern; no markings could be read.",
                     "A mound of wreckage amongst which are many pieces of timber and glass.",
                     "Material and timber lie in boxes below the decking."):
            result = self.read(text)
            self.assertTrue(result["evidence"] & {"unclassified physical inventory","physical finding"})
            self.assertFalse(result["evidence"] & {"affirmative risk assessment","qualified risk assessment"})
        for text in ("No wheel was found at the stern.", "If a wheel is found at the stern, record it.",
                     "A collection of glass was found at a different wreck.",
                     "The cargo list describes a mound of goods amongst which are many pieces of timber.",
                     "The wreck was found at the reported position.", "Material from an old manifest."):
            self.assertFalse(self.read(text)["evidence"] & {"unclassified physical inventory","physical finding"})

    def test_work_plans_and_voyage_observations_do_not_imply_present_conditions(self):
        for text in ("Divers will return to clear material from the site.",
                     "There are plans to have material removed from the wreck.",
                     "Material may have been removed from the site.",
                     "The cargo manifest reported material in the hold.",
                     "Material was loaded on board before departure.",
                     "The vessel was carrying material in its hold when it sank.",
                     "The salvage report describes work to be completed using material on the wreck."):
            with self.subTest(text=text):
                self.assertFalse(self.read(text)["evidence"] & {
                    "physical finding","completed work","affirmative risk assessment","unclassified physical inventory"})

    def test_measurement_removal_does_not_change_finding_polarity_or_join_objects(self):
        negative = self.read('No 3" material was found at this site.')
        self.assertEqual(negative["evidence"],{"negative inspection"})
        separate = self.read("Divers recovered material1 and found material2 on the wreck.")
        self.assertEqual(separate["evidence"],{"completed work","physical finding"})
        self.assertEqual(separate["disposition"],"reported physical finding")
        for text in ("Material was found next to the recovered crane.",
                     "Divers recovered a winch beside material lying on the deck.",
                     "Material found on site, dangerous if removed."):
            result = self.read(text)
            self.assertIn("physical finding",result["evidence"])
            self.assertNotIn("completed work",result["evidence"])

    def test_assessment_is_of_this_object_not_a_different_predicate(self):
        for text in ("Material found near a cable that is dangerous.",
                     "Material visible beside a dangerous crane.",
                     "Material is a dangerous obstruction to navigation.",
                     "Material is a danger signal painted on the structure.",
                     "Surveyors say the weather is dangerous for inspecting material.",
                     "Divers are not prohibited from working because of material on this site.",
                     "Material was recovered because entry was too dangerous."):
            self.assertNotIn("affirmative risk assessment",self.read(text)["evidence"])
        qualified = self.read("Material is reportedly hazardous if handled.")
        self.assertIn("qualified risk assessment",qualified["evidence"])
        denied = self.read("Inspectors observed material. It is not dangerous.")
        self.assertEqual(denied["evidence"],{"physical finding","negative risk assessment"})
        self.assertNotEqual(denied["disposition"],"superseded by current assessment")

    def test_attributed_warning_does_not_assign_the_assessors_name_to_the_object(self):
        body = ("Fragments of material1 remain in the debris and these considered by the material2 "
                "inspection company to be very dangerous if removed from the water.")
        result = self.read("1.2.2010 "+body)
        self.assertEqual(result["evidence"],{"physical finding","affirmative risk assessment"})
        for target,outcome in [("material2","source risk assessment"),("material1","superseded by current assessment")]:
            self.assertEqual(self.read("1.2.2010 "+body+"\n1.2.2020 The site is now clear of all "+target+".")["disposition"],outcome)
        result = self.read("Timber beams lie in the hold, and these are considered by the material1 company to be dangerous.")
        self.assertNotIn("affirmative risk assessment",result["evidence"])
        self.assertNotIn("physical finding",result["evidence"])

    def test_a_qualification_can_only_refer_to_an_object_in_the_same_report(self):
        result = self.read("1.2.2010 Material1 and material2 visible in the wreck. These are not considered hazardous.")
        self.assertNotIn("negative risk assessment",result["evidence"])
        result = self.read("1.2.2010 Material found on site.\n1.2.2020 Not considered a hazard.")
        self.assertNotIn("negative risk assessment",result["evidence"])

    def test_an_explicit_appraisal_of_an_unidentified_object_keeps_its_scope(self):
        unknown = self.read("Broken tools found in sediment. Not thought to be a hazard.")
        self.assertIn("negative assessment; subject unclassified",unknown["evidence"])
        self.assertNotIn("negative risk assessment",unknown["evidence"])
        self.assertEqual(unknown["disposition"],"scoped evidence only")
        for text in ("The engineer's letter says nothing about a hazard.",
                     "Diving is not permitted, due to a strong current.",
                     "The local manual says it is not considered a hazard."):
            self.assertFalse(any("assessment" in role for role in self.read(text)["evidence"]))

    def test_activity_restrictions_and_their_reasons_are_not_material_risk_ratings(self):
        for reason in ("owing to the presence of unidentified objects on the bottom",
                       "due to conservation work","because of vessel traffic","pending owner permission"):
            result = self.read("Inspection and sampling are prohibited "+reason+".")
            self.assertIn("source activity restriction",result["evidence"])
            self.assertFalse(result["evidence"] & {"affirmative risk assessment","activity restriction cites object"})
        for text in ("Sampling is not prohibited.", "Entry was formerly prohibited.", "If sampling is prohibited, contact staff.",
                     "A buoy marks the prohibited area.", "The manual says sampling is prohibited."):
            self.assertNotIn("source activity restriction",self.read(text)["evidence"])
        cited = self.read("Removal of artefacts prohibited by notice on account of material in this wreck.")
        self.assertIn("reported restriction; effective status unestablished",cited["evidence"])
        self.assertIn("activity restriction cites object",cited["evidence"])
        self.assertNotIn("affirmative risk assessment",cited["evidence"])

    def test_scoped_public_caution_is_not_just_an_inventory_or_a_material_assessment(self):
        for notice in ("Danger area for diving due to material on the wreck.",
                       "Caution to survey crews owing to vessel traffic.",
                       "Warning for visitors because of an unstable walkway."):
            result = self.read(notice)
            self.assertIn("scoped caution with stated reason",result["evidence"])
            self.assertNotIn("affirmative risk assessment",result["evidence"])
        for sentence in ("The danger buoy was moved due to strong winds.",
                         "The survey was shortened because of a warning to visitors.",
                         "The manual says to issue a warning to visitors because of vessel traffic.",
                         "A danger area for diving was withdrawn because of a revised survey."):
            self.assertNotIn("scoped caution with stated reason",self.read(sentence)["evidence"])

    def test_an_independent_qualification_cannot_erase_an_attributed_assessment(self):
        finding = "3.2.2018 Inspectors found material1 on the wreck. It is considered dangerous if disturbed."
        unrelated = "4.2.2019 Material2 may be present in a different compartment."
        for history in ("", "The vessel was formerly carrying timber.", "La carga del ultimo viaje fue madera."):
            for entries in ((finding,unrelated,history),(history,unrelated,finding)):
                result = self.read("\n".join(entries))
                self.assertIn("qualified finding",result["evidence"])
                self.assertEqual(result["disposition"],"source risk assessment")
        disputed = "5.2.2020 Material1 present on the wreck. It is not considered dangerous."
        self.assertEqual(self.read(finding+"\n"+disputed)["disposition"],"qualified or conflicting account")

    def test_contrary_assessment_before_documented_clearance_is_not_about_a_later_finding(self):
        first = "1.1.2005 Material present. It is not considered hazardous."
        clearance = "1.1.2010 The entire site is now clear of all material."
        latest = "1.1.2015 Material observed at this site. It is hazardous if disturbed."
        for entries in ((first,clearance,latest),(latest,first,clearance)):
            self.assertEqual(self.read("\n".join(entries))["disposition"],"source risk assessment")
        for partial in ("1.1.2010 Some material was removed.", "1.1.2010 Divers found no material."):
            self.assertEqual(self.read("\n".join((first,partial,latest)))["disposition"],"qualified or conflicting account")

    def test_publisher_capitalization_does_not_change_compounds_or_qualifications(self):
        for text in ("Material1 was observed and these considered by the material2 company to be particularly dangerous.",
                     "Material visible on this site (not considered a hazard).",
                     "Some material was recovered and other material was seen on the wreck."):
            self.assertEqual(self.read(text),self.read(text.upper()))

    def test_a_later_finding_survives_partial_recovery_and_an_unsuccessful_search(self):
        found = "5.5.2015 The wreck still contains material, including loose pieces."
        removed = "5.5.2010 Inspectors recovered some material from the site."
        negative = "5.5.2020 No material found during this inspection."
        for text in ("\n".join([removed,found,negative]),"\n".join([negative,found,removed])):
            result = self.read(text)
            self.assertEqual(result["evidence"],{"physical finding","completed work","negative inspection"})
            self.assertNotEqual(result["disposition"],"superseded by current assessment")
        incomplete = self.read(removed+"\nMaterial is still present on site.")
        self.assertIn("physical finding",incomplete["evidence"])
        self.assertNotEqual(incomplete["disposition"],"superseded by current assessment")

    def test_only_a_subsequent_whole_site_assessment_can_supersede_a_claim(self):
        finding = "3.1.2010 Material found at the site."
        for text in ("3.1.2020 Some material was removed.", "3.1.2020 All material was removed from the site.",
                     "3.1.2020 The channel was swept clear.", "3.1.2020 Material not seen during a search.",
                     "The entire site is now clear of all material.", "3.1.2010 The entire site is now clear of all material."):
            self.assertNotEqual(self.read(finding+"\n"+text)["disposition"],"superseded by current assessment")
        self.assertEqual(self.read(finding+"\n3.1.2020 The entire site is now clear of all material.")["disposition"],
                         "superseded by current assessment")

    def test_attribution_and_other_subjects_cannot_supply_a_finding(self):
        for text in ("Material used to dismantle the structure.", "Material on board at the time of loss.",
                     "Survey complete (Material Inspection Company).", 'The manual says "material remains on site".',
                     "Material found on a different vessel.", "The contractor plans to search for material.",
                     "If material is found on site, notify the operator."):
            with self.subTest(text=text):
                self.assertTrue(self.read(text)["evidence"].isdisjoint({"physical finding","affirmative risk assessment"}))

    def test_no_source_statement_is_not_a_release_decision(self):
        self.assertEqual(self.read("Structure surveyed.")["disposition"],"no recognized assertion")
        with self.assertRaises(ValueError):
            MODULE["read_report_evidence"]("Fixture publisher",{"inspection":"","latitude":""})

    def test_comparison_counts_whole_reports_once_not_their_individual_clauses(self):
        register = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"reconcile-wreck-register.py"))
        def packet(report):
            return dict(surveying_details=report,general_comments="",markers="")
        rows = [packet("Prior signal. Debris including material lies in the wreck. Material found on site."),
                packet("Prior signal. A crate was found on the deck."),
                packet("Prior signal. No material found during the inspection."),packet("Prior signal.")]
        result = register["audit_conditions"](rows,lambda row: {"comparison signal"} if "Prior signal" in row["surveying_details"] else set())
        self.assertEqual(result["disputedFullReports"],{"specific finding or assessment":1,
                         "unclassified inventory only or with other evidence":1,"other evidence only":1,"no recognized assertion":1})

    def test_measurement_punctuation_is_not_a_quotation_or_another_observation_date(self):
        scrub = MODULE["remove_measurements"]
        self.assertEqual(scrub('2.1.2010 A red 0.5" object was found.'),"2.1.2010 A red object was found.")
        self.assertEqual(scrub("2 fell in the water."),"2 fell in the water.")
        self.assertEqual(scrub('The manual says "material was found".'),'The manual says "material was found".')

    def test_differing_objects_and_speakers_do_not_supersede_or_qualify_each_other(self):
        unrelated = self.read("1.2.2010 Material1 found at the site.\n1.2.2020 The site is now clear of all material2.")
        self.assertNotEqual(unrelated["disposition"],"superseded by current assessment")
        res = MODULE["read_report_evidence"]("Fixture publisher",{"inspection":"Material present at site.",
                                             "general_comments":"Not considered dangerous."})
        self.assertNotIn("qualified risk assessment",res["evidence"])
