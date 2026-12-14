import runpy
import unittest
from collections import Counter
from pathlib import Path

V = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"build-visitor-wrecks.py"))


class VisitorWrecks(unittest.TestCase):
    def test_explicit_withholding_and_absent_geometry_do_not_stop_the_edition(self):
        def feature(text,point):
            return {"attributes":{"Description":text},"geometry":point}
        p={"x":3,"y":4}
        for text in ["Recovered an object.", "Historique du navire.", "A possible object near the site."]:
            rejected=Counter()
            doc={"spatialReference":{"wkid":4326},"features":[feature("Position withheld.",p),feature("",None),feature(text,p)]}
            self.assertEqual(list(V["features"](doc,"sample",rejected)),[({"Description":text},[3,4])])
            self.assertEqual(rejected,{"sample: publisher withholds location":1,"sample: no usable public coordinate":1})

    def test_deployment_event_is_not_itself_a_vessel_identity(self):
        def event(i,name,material,history=""):
            return ({"DeployID":str(i),"Name":name,"MatCat":"Vessel","Description":history,
                     "MatDescrip":material,"County":"one"},[i,4])
        rejected=Counter()
        rows=list(V["deployments"]([event(1,"A & B","Barge 42'","Épave historique."),
            event(2,"A reef","Two barges"),event(3,"Shared deployment","Tugboat 20'"),
            event(4,"Shared deployment","Barge 40'")],rejected))
        self.assertEqual([(r["key"],r["point"]) for r in rows],[("fwc_1",[1,4])])
        self.assertEqual(sum(rejected.values()),3)

    def test_subject_can_have_many_stops_but_a_nearby_namesake_is_not_a_link(self):
        def obs(f,k,role,point,district,native):
            return V["observation"](f,k,"Example","US",point,role,native=native,district=district)
        b=V["B"]
        rows=[obs("trail","one",b["GUIDE"],[1,2],"a","trail:example"),
              obs("trail","two",b["GUIDE"],[1.1,2],"a","trail:example"),
              obs("buoys","three",b["MOORING"],[2,3],"a","moorings:example"),
              obs("fwc","four",b["REPORTED"],[1,2],"b","fwc:example")]
        sites=V["reconcile"](rows)
        self.assertEqual(sorted(len(s["sources"]) for s in sites),[1,3])
        merged=next(s for s in sites if len(s["sources"])==3)
        self.assertEqual(merged["position"],[1,2])
        self.assertEqual(merged["locationRole"],b["GUIDE"])
