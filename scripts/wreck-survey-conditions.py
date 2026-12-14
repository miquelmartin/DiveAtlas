"""Interpret a publisher's nonspatial survey statements, not coordinates or vessel biographies."""
import re
from dataclasses import dataclass
from datetime import date


@dataclass(frozen=True)
class Statement:
    publisher: str
    field: str
    reported: date | None
    finding: str
    category: str


def covers(clearance, observation):
    return clearance==observation or clearance==re.sub(r"^(?:live|armed|unexploded) ","",observation)


def disposition(statements):
    """Compare evidence from one publisher record, never different casualties."""
    statements = tuple(statements)
    remaining = set()
    for event in statements:
        if event.finding not in {"observed","reported concern"}:
            continue
        subsequent = [s for s in statements if s.finding in {"site clearance","completed operation"}
                      and s.publisher==event.publisher and covers(s.category,event.category)]
        if any(s.finding=="site clearance" and s.reported and event.reported and s.reported>event.reported for s in subsequent):
            continue
        changed = any(not s.reported or not event.reported or s.reported>=event.reported for s in subsequent)
        remaining.add("observed" if event.finding=="observed" and event.reported and not changed else "unresolved report")
    if remaining:
        return "observed" if "observed" in remaining else "unresolved report"
    if any(s.reported and s.finding=="site clearance" for s in statements):
        return "cleared"
    if any(s.finding in {"completed operation","site clearance"} for s in statements):
        return "completed work only"
    return "no recognized assertion"


# Only a report dateline supplies a date. An embedded date, register update,
# sonar fix or date of loss cannot date a statement about material conditions.
DATE = r"(?<![\d.])(?P<day>[0-3]?\d)\.(?P<month>[01]?\d)\.(?P<year>\d{4}|\d{2})(?!\d|\.\d)"
CITATION = r"(?:[a-z]{1,6}\.?\s*\d+(?:[/.-][a-z\d]+)+\s+)"
# Flattened UKHO entries also start after a completed report, a wide column
# separator and a new citation. A citation embedded in prose is not a dateline.
HEADER = re.compile(r"(?:^\s*(?:"+CITATION+r")?|(?<=[.)])[ \t]{5,}"+CITATION+r")"+DATE+r"(?=\s|[.:;]|$)",re.I)
INLINE_DATE = re.compile(DATE)


def reports(text,ukho_dates):
    for block in re.split(r"[\n\r]+|\s+[–-]\s+",text):
        header_date = None
        start = 0
        headers = {(m.start("day"),m.end()):m for m in HEADER.finditer(block)} if ukho_dates else {}
        for match in INLINE_DATE.finditer(block):
            header = headers.get(match.span())
            yield header_date,block[start:header.start() if header else match.start()]
            start = match.end()
            if not header:
                # The date may describe the voyage, an embedded reference or
                # a separate undelimited entry. Do not assign the previous
                # report's date to the rest of this text.
                header_date = None
                continue
            year = int(header["year"])
            if len(header["year"])==2:
                year += 2000 if year<=26 else 1900  # Pinned October 2026 archive
            try:
                header_date = date(year,int(header["month"]),int(header["day"]))
            except ValueError:
                header_date = None
        yield header_date,block[start:]


# Read explicit statements of site scope/action, not isolated nouns. In
# particular a sample, an empty case, a ship's armament or a past disposal
# operation does not by itself assert that anything presently remains.
MATERIAL = re.compile(r"\b(?:(?:unexploded|live|armed)\s+(?:ordnance|munitions?|ammunition|bombs?|shells?|rounds?|devices?|mines?|torpedoes)|"
                      r"ordnance|munitions?|ammunition|ammo|cordite|explosives?|radioactive (?:material|contamination)|"
                      r"hazardous material|white phosphorus|detonators?|ux[ob]|projectiles?|warheads?|depth charges?|bombs?|torpedoes)\b",re.I)
ITEM = r"(?:the |some |live |unexploded )?material"
SITE = r"(?:at (?:the |this )?site|(?:in|on|at|aboard) (?:the |this )?(?:wreck|wreckage|hull|hold|seabed)|on board|aboard)"
OBSERVED = re.compile(
    rf"(?:(?:divers?|surveyors?|survey|inspection) (?:have |has )?(?:seen|observed|found|confirmed) {ITEM}(?: {SITE})?|"
    rf"(?:the |this )?(?:wreck|site|hull|hold) (?:still |currently )?contains {ITEM}|"
    rf"{ITEM} (?:(?:was|were|is|are) )?(?:(?:found|seen|observed|visible|present) {SITE}|(?:still )?remains? {SITE})|"
    rf"there (?:is|are) {ITEM} {SITE}|{ITEM} (?:seen|visible|still {SITE})|"
    rf"(?:(?:the |this )?(?:wreck|hold) )?still contains (?:(?:a|one) (?:hold|compartment) )?full of {ITEM})",re.I)
CONCERN = re.compile(
    rf"(?:(?:the |this )?(?:site|wreck|hold) (?:may|might|could|is believed to|is reported to) contain {ITEM}|"
    rf"(?:possible|suspected|reported) {ITEM} {SITE}|{ITEM} (?:may|might|could) (?:remain|be present) {SITE}|"
    rf"(?:divers?|surveyors?) report(?:ed)? possible {ITEM} {SITE})",re.I)
FULL_CLEAR = re.compile(
    r"(?:the |this )?(?:whole |entire )?(?:site|wreck) is (?:now |confirmed )?(?:fully |completely )?clear(?:ed)? of (?:all )?material",re.I)
# A letter can recount earlier work even when it says all material was
# recovered. Its dateline dates the testimony, not the recovery.
COMPLETED = re.compile(r"(?:(?:the |a |one |some )?material (?:was |were |has been |had been |have been )(?:removed|cleared|recovered|destroyed)"
                       r"(?: (?:from (?:the|this) wreck|by (?:the )?divers?))?|"
                       r"all material (?:was |were |has been |have been )?(?:removed|cleared) from (?:the |this )(?:entire |whole )?(?:site|wreck)|"
                       r"(?:samples?|specimens?|pieces?|quantities) of material (?:was|were) (?:removed|recovered|taken)"
                       r"(?: for (?:analysis|identification|examination|disposal))?|"
                       r"material (?:clearance|disposal) (?:operation|work) (?:was |has been )?completed)",re.I)
COUNT = r"(?:(?:some|several|numerous|many|two|three|\d+) )?"
INSPECTION = re.compile(
    rf"{COUNT}{ITEM} (?:(?:has|have) been |(?:was|were) )?(?:found|observed|seen|sighted|visible)"
    rf"(?: (?:on (?:this |the )?(?:wreck|seabed)|in (?:the )?wreckage))?|"
    rf"{COUNT}{ITEM} still (?:in (?:the )?(?:wreck|wreckage|holds?|tubes)|on (?:the )?seabed)|"
    rf"{COUNT}{ITEM} (?:is |are )?(?:strewn|scattered|lying) (?:across|on|over|in) (?:the |this )?(?:wreck|wreckage|seabed|holds?)|"
    rf"{COUNT}{ITEM} (?:is |are )?(?:still )?(?:present|visible)",re.I)

# These are positive descriptions of other things, not a glossary of safe
# substances. Used only for accounting for contrary examples in a review.
PAST_ACTION = re.compile(r"\b(?:dispers(?:ed|al)|blown up|demolished|sunk|hit|struck|attacked|removed|reduced)"
                         r" (?:by|using|with|w\.|w/|with the use of|with use of)\s+(?:a |an )?"+MATERIAL.pattern+
                         r"|\b(?:cargo (?:was|of|given as)|carrying|laden with)(?: a cargo of)?\s+"+MATERIAL.pattern,re.I)
OTHER_SUBJECT = re.compile(r"\b(?:empty|spent|exploded|brass)\s+(?:shell|cartridge)\s+cas(?:e|ing)s?\b|"
                           r"\bshell\s+(?:cas(?:e|ing)s?|plating|plates?|oil|uk ltd)\b|\btorpedo tubes?\b",re.I)


def contrary_remainder(sentence):
    """Remove only explicit contrary contexts for old-screen comparison, not eligibility."""
    if re.search(r"\b(?:filled|loaded|armed|live|unexploded|contaminated|still contains?)\b",sentence,re.I):
        return sentence
    return PAST_ACTION.sub(" ",OTHER_SUBJECT.sub(" ",sentence))


def clauses(text,ukho_dates=True):
    for reported,body in reports(text,ukho_dates):
        for clause in re.split(r"[;\n]|\.(?!\d)",body):
            if clause.strip():
                yield reported,clause.strip()


def interpret(publisher,field,reported,sentence):
    terms = {m[0].casefold() for m in MATERIAL.finditer(sentence)}
    if not terms:
        return None
    clause = " ".join(MATERIAL.sub("material",sentence).strip(" .:").casefold().split())
    # Avoid attributing a quotation, hypothetical, negation, historical cargo,
    # or partial disposal to a current inspection by matching a substring.
    for pattern,finding in ((FULL_CLEAR,"site clearance"),(OBSERVED,"observed"),
                            (CONCERN,"reported concern"),(COMPLETED,"completed operation"),(INSPECTION,"observed")):
        if pattern is INSPECTION and field not in {"inspection","surveying_details"}:
            continue
        if len(terms)==1 and pattern.fullmatch(clause):
            category, = terms
            return Statement(publisher,field,reported,finding,category)
    return None


def statements(publisher,fields,*,ukho_dates=False):
    for field,text in fields.items():
        if field not in {"surveying_details","general_comments","markers","inspection"}:
            raise ValueError("Not a survey statement field")
        for reported,sentence in clauses(text,ukho_dates):
            event = interpret(publisher,field,reported,sentence)
            if event:
                yield event


# The aggregate reader works on anonymous material classes. It reports what
# the source asserts, not what the material is or whether a point may be drawn.
SUBJECT = re.compile(r"\bmaterial\d*\b",re.I)
SITE_NOUN = re.compile(r"\b(?:site|wreck(?:age)?|wk|structure|hull|hold|seabed|onboard|aboard|deck)\b")
SIGHTING = re.compile(r"\b(?:found|observed|noted|sighted|seen|visible|detected|located|identified|"
                      r"scattered|strewn|lying|lies?|exposed|present|remains?|contained)\b")
RECOVERY = re.compile(r"\b(?:removed|cleared|recovered|destroyed|salvaged|disposed)\b")
ACTIVE_WORK = re.compile(RECOVERY.pattern+r"\s+(?:(?:the|all|some|several|a|small|large|few|one|two|of|"
                         r"pieces?|samples?|quantit(?:y|ies)|fragments?)\s+)*$")
PASSIVE_WORK = re.compile(r"^\s*(?:(?:was|were|is|has|have|had|been|may|might|could|not|never|to|be|partly|all)\s+)*"
                          +RECOVERY.pattern)
UNCERTAINTY = re.compile(r"\b(?:possibly|possible|probably|presumably|suspected|apparently|may|might|could|believed|"
                         r"unconfirmed|uncertain|reportedly|thought|appears?)\b")
OTHER = re.compile(r"\b(?:another|other|different|unrelated|nearby|adjacent|surrounding)\s+(?:site|wreck|vessel|area)\b")
NON_ASSERTION = re.compile(r"\b(?:whether|assuming|manual|instruction|hypothetical|manifest|cargo list|"
                           r"at (?:the )?time of (?:loss|sinking)|before (?:the )?(?:sinking|departure)|"
                           r"prior to (?:the )?loss|when (?:it|she) (?:sank|was lost)|"
                           r"historically|formerly|during (?:the )?voyage)\b")
PLANNED = re.compile(r"\b(?:intend(?:s|ed)?|plans?|planned|propos(?:e|ed)|requested|hopes?|will)\b"
                     r"[^,;]*\b(?:search\w*|inspect\w*|remov\w*|clear\w*|find|recover\w*|complet\w*)\b")
ACTION_USE = re.compile(r"\b(?:using|used|by means of|by use of|with the use of)\b|\b(?:dispersed|demolished|struck|sunk|hit) by\b")
NEGATIVE = re.compile(r"\b(?:no|none|neither|not|never|without|nor)\b")
RISK = re.compile(r"\b(?:hazard(?:ous)?|danger(?:ous)?|unsafe|risk)\b")
ASSESS = re.compile(r"^(?:(?:it|they|these|this|which)\s+)?"
                    r"(?:(?:is|are|be|to be|not|no|thought|considered|assessed|deemed|reportedly|"
                    r"presents?|poses?|a|an|still|particularly|potentially|very|significant)\s+)+$")
ASSESSOR = re.compile(r"\b(considered|assessed|deemed) by [^,;:]+? (?=to be\b)")
# A singular state can be a complement of the inspection verb. Plural
# "in dangerous conditions" describes the surroundings, not the object.
INSPECTED_STATE = re.compile(r"^(?:(?:was|were|is|are|has been|have been)\s+)?"
                             r"(?:found|observed|reported|described|seen)\s+"
                             r"(?:(?:to be|as)\s+(?P<appraisal>.+)|in\s+(?:an?\s+)?"
                             r"(?P<state>[\w -]+?)\s+condition\b(?P<rest>.*))$")
RESTRICTION = re.compile(r"\b(?:is|are|remains?)\s+(?:strictly |currently )?(?:prohibited|forbidden|restricted)\b")
RESTRICTION_MENTION = re.compile(r"\b(?:prohibited|forbidden|restricted)\b")
REASON = re.compile(r"\b(?:because of|owing to|due to|on account of|as a result of)\b")
CAUTION_HEADING = re.compile(r"^(?:(?:a|the|this) )?(?:caution|warning|(?:danger|hazard|risk) (?:area|zone))\b")
MEASUREMENT = re.compile(r"(?<![\w.])\d+(?:[.,]\d+)?(?:[ \t]*[″′\"]|(?:in|mm|cm|ft)\.?(?!\w)|[ \t]+(?:inches|inch|mm|cm|feet)\b)[ \t]*",re.I)
FINITE = re.compile(r"\b(?:is|are|has|have|was|were|reported|remains?|found|seen|recovered|removed|"
                    r"considered|noted|contains?|located|sighted|observed)\b")
INVENTORY = re.compile(r"\b(?:found|observed|sighted|seen) (?:in|on|at|among) (?:the |this |its )?"
                       r"(?:bow|stern|deck|hull|hold|wreckage)\b|"
                       r"\b(?:wreckage|debris)\b[^;]*\b(?:among(?:st)?|within) which (?:are|were|lie)\b")


def assessment(predicate):
    observed = INSPECTED_STATE.fullmatch(predicate.strip())
    if observed:
        predicate = "is "+(observed["appraisal"] or observed["state"]+observed["rest"])
    risk = RISK.search(predicate)
    if not risk or not ASSESS.fullmatch(predicate[:risk.start()].lstrip()):
        return None
    tail = predicate[risk.end():].lstrip()
    if tail and not re.match(r"^(?:[,;:.]|\b(?:to|for|in|if|when|unless|because|as|from|by|on|at|that|and|but)\b)",tail):
        # A noun label or an attributive adjective is not a predicate
        # assessing the previously mentioned object.
        return None
    modifiers = predicate[:risk.start()]
    if NEGATIVE.search(modifiers):
        return "negative risk assessment"
    if UNCERTAINTY.search(modifiers) or "potentially" in modifiers:
        return "qualified risk assessment"
    return "affirmative risk assessment"


def remove_measurements(text):
    return MEASUREMENT.sub("",text)


def propositions(sentence):
    for contrast in re.split(r"\b(?:but|whereas|however)\b",sentence,flags=re.I):
        phrase = ""
        for part in re.split(r"\band\b|&",contrast,flags=re.I):
            if FINITE.search(part) and (FINITE.search(phrase) or re.match(r"\s*(?:these|they|it|this)\b",part,re.I)):
                yield phrase
                phrase = ""
            phrase = phrase+" and "+part if phrase else part
        if phrase:
            yield phrase


def report_facts(publisher,field,reported,clause,antecedents):
    """Resolve each anonymous object separately, including lists and passive voice."""
    clause = ASSESSOR.sub(r"\1 "," ".join(clause.casefold().split()))
    subjects = list(SUBJECT.finditer(clause))
    if OTHER.search(clause) or NON_ASSERTION.search(clause) or PLANNED.search(clause):
        return []
    def fact(finding,category):
        return Statement(publisher,field,reported,finding,category)
    current_rule = RESTRICTION.search(clause)
    restriction = current_rule or RESTRICTION_MENTION.search(clause)
    if restriction and (re.search(r"\bif\b",clause[:restriction.start()]) or NEGATIVE.search(clause[:restriction.end()])):
        restriction = None
    reason = REASON.search(clause,restriction.end()) if restriction else None
    facts = []
    if restriction and current_rule:
        facts.append(fact("source activity restriction",""))
    elif reason:
        facts.append(fact("reported restriction; effective status unestablished",""))
    if reason:
        facts.append(fact("source states restriction reason",""))
    heading = CAUTION_HEADING.match(clause)
    if heading and (cause := REASON.search(clause,heading.end())):
        scope = clause[heading.end():cause.start()]
        if re.search(r"\b(?:to|for|with|regarding|concerning)\b",scope) and not (FINITE.search(scope) or NEGATIVE.search(scope)):
            facts.append(fact("scoped caution with stated reason",""))
    if not subjects:
        # An immediately following elliptical assessment can qualify a finding
        # in this report, but cannot select between multiple possible objects.
        if finding := assessment(clause):
            if len(antecedents)==1:
                facts.append(fact(finding,next(iter(antecedents))))
            else:
                facts.append(fact(finding.replace(" risk assessment"," assessment; subject unclassified"),""))
            return facts
        inspection = INVENTORY.search(clause)
        if inspection and not (NEGATIVE.search(clause[:inspection.start()]) or UNCERTAINTY.search(clause)
                               or re.search(r"\bif\b",clause)):
            # A survey can inventory an untyped object. Do not assign it to
            # a material class or use it to resolve a condition claim.
            facts.append(fact("unclassified physical inventory",""))
        return facts
    for i,subject in enumerate(subjects):
        before = clause[subjects[i-1].end() if i else 0:subject.start()]
        after = clause[subject.end():subjects[i+1].start() if i+1<len(subjects) else len(clause)]
        category = subject[0]
        text = f"{before}material{after}".strip()
        if re.search(r"\bif\b",before) or re.match(r"\s+if\b",after):
            continue
        if FULL_CLEAR.fullmatch(text):
            facts.append(fact("current whole-site assessment",category))
            continue
        recovered = COMPLETED.fullmatch(text) or ACTIVE_WORK.search(before) or PASSIVE_WORK.search(after)
        if recovered:
            if not (UNCERTAINTY.search(text) or NEGATIVE.search(text) or re.search(r"\bto be\s+"+RECOVERY.pattern,text)):
                facts.append(fact("completed work",category))
        if ACTION_USE.search(before) or re.match(r"^\s+(?:(?:was|were|was being|is being) )?used\b",after):
            continue
        predicate = after.split(",",1)
        risk = assessment(predicate[0])
        if not risk and len(predicate)==2 and SIGHTING.search(predicate[0]):
            risk = assessment(predicate[1])
        if risk and not NEGATIVE.search(before):
            facts.append(fact(risk,category))
        if reason and subject.start()>reason.end() and SITE_NOUN.search(clause[reason.end():]):
            facts.append(fact("activity restriction cites object",category))
        passive = SIGHTING.search(after)
        active = re.search(r"\b(?:found|observed|saw|identified|report(?:ed)?|noted|sighted|contains?|containing|holds?)\b",before)
        placement = SITE_NOUN.search(after) and re.search(r"\b(?:on|in|aboard|at|around|among)\b",after)
        included = re.search(r"\b(?:including|full of|together with|consists? of|contains?)\b",before) and (
            SITE_NOUN.search(clause) or SIGHTING.search(clause) or re.search(r"\b(?:wreckage|debris|structure)\b",clause))
        joint = len(subjects)>1 and SIGHTING.search(clause) and SITE_NOUN.search(clause) and re.search(r"\b(?:and|including)\b",text)
        if passive or active or placement or included or joint:
            negative = NEGATIVE.search(before) or (passive and NEGATIVE.search(after[:passive.end()]))
            if negative:
                # "No material found" is a result, not a certificate. A
                # prohibited activity is not a negation of the cited condition.
                if passive or active:
                    facts.append(fact("negative inspection",category))
            elif not recovered:
                facts.append(fact("qualified finding" if UNCERTAINTY.search(text) else "physical finding",category))
    return facts


def read_report_evidence(publisher,fields,*,ukho_dates=False,explicitly_active=(),clearance_covers=()):
    """Return evidence roles only. No subject, excerpt, site key or material class leaves the packet."""
    facts = []
    for field,text in fields.items():
        if field not in {"inspection","surveying_details","general_comments","markers"}:
            raise ValueError("Anonymous evidence accepts only report fields")
        for reported,body in reports(remove_measurements(text),ukho_dates):
            antecedents = set()
            # Quoted and parenthetical text is not an independent attestation.
            body = re.sub(r'"[^"]*"|“[^”]*”'," ",body.casefold())
            # Keep relevant qualifications in their own proposition. A source
            # credit inside parentheses cannot become the inspecting subject.
            def enclosure(m):
                aside = m[1]
                return "; "+aside+"; " if NEGATIVE.search(aside) and RISK.search(aside) else " "
            body = re.sub(r"\(([^()]*)\)",enclosure,body)
            for sentence in (unit for line in re.split(r"[.;\n]",body) for unit in propositions(line)):
                if not sentence.strip():
                    continue
                found = report_facts(publisher,field,reported,sentence,antecedents)
                antecedents = {s.category for s in found if s.finding in {"physical finding","qualified finding"}}
                facts.extend(found)
    roles = {f.finding for f in facts}
    claims = [f for f in facts if f.finding in {"physical finding","qualified finding","affirmative risk assessment","qualified risk assessment"}]
    assessed = [f for f in facts if f.finding=="current whole-site assessment"]
    def superseded(f):
        return any(g.publisher==f.publisher and (g.category==f.category or (g.category,f.category) in clearance_covers)
                   and g.reported and f.reported and g.reported>f.reported for g in assessed)
    def contested(f):
        if f.finding.startswith("qualified"):
            return True
        for g in facts:
            if g.category!=f.category or g.publisher!=f.publisher:
                continue
            if f.finding=="affirmative risk assessment" and g.finding=="negative risk assessment" and not superseded(g):
                return True
            if (g.finding in {"negative inspection","completed work","current whole-site assessment"}
                    and (not g.reported or not f.reported or g.reported>=f.reported)):
                return True
        return False
    pending = [f for f in claims if not superseded(f)]
    # Keep assessments attached to the object they assess. Finding an
    # unspecified object is not a risk assessment, but finding an object
    # the source explicitly describes as live is more than an inventory.
    risks = [f for f in pending if f.finding in {"affirmative risk assessment","qualified risk assessment"}
             or f.category in explicitly_active]
    def contrary_risk(f):
        return any(g.finding=="negative risk assessment" and g.publisher==f.publisher
                   and g.category==f.category and not superseded(g) for g in facts)
    if any(not contested(f) and not contrary_risk(f) for f in risks):
        notice = "survey reports hazardous material"
    elif risks:
        notice = "reported site condition unresolved"
    else:
        notice = None
    if any(f.finding=="affirmative risk assessment" and not contested(f) for f in pending):
        state = "source risk assessment"
    elif any(contested(f) for f in pending):
        state = "qualified or conflicting account"
    elif pending:
        state = "reported physical finding"
    elif claims:
        state = "superseded by current assessment"
    elif roles:
        state = "scoped evidence only"
    else:
        state = "no recognized assertion"
    return {"evidence":roles,"disposition":state,"notice":notice}
