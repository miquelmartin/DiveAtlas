"""Interpret a publisher's nonspatial survey statements, not coordinates or vessel biographies."""
import re
from dataclasses import dataclass
from datetime import date
from itertools import chain, pairwise


@dataclass(frozen=True)
class Statement:
    publisher: str
    field: str
    reported: date | None
    finding: str
    category: str
    subject: str | None = None
    party: str | None = None
    party_role: str | None = None
    scope: str = "unspecified"
    relayed: bool = False
    stated_state: str = "unspecified"
    report_unit: int = 0
    relative_to: str | None = None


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
PASSIVE_END = re.compile(r"\b(?:was|were|is|are|(?:has|have|had) been)\s+$")
OWN_OBSERVATION = re.compile(r"^\s+(?:(?:(?:can|could|may|might) be|was|were|is|are|(?:has|have) been) )?"
                             r"(?:found|observed|seen|sighted)\b")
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
                    r"(?:(?:is|are|(?:was|were) (?:considered|assessed|deemed)|"
                    r"be|to (?:not |never )?be|not|never|no|thought|considered|assessed|deemed|reportedly|"
                    r"presents?|poses?|a|an|still|particularly|potentially|very|significant)\s+)+$")
ASSESSOR = re.compile(r"\b(considered|assessed|deemed) by (?P<party>[^,.;:\n]+?) "
                      r"(?=(?:(?:not|never) )?to (?:not |never )?be\b)")
RELAY = re.compile(r"\b(?:a |the )?report that\s+")
INVESTIGATOR = re.compile(r"\bby (?P<party>[^,.;:\n]+?)\s+(?:following|after|investigating|checking)\s+(?=(?:a |the )?report that\b)")
PASSIVE_FIND = re.compile(r"(?P<subject>[\w /'-]+?)\s+(?:(?:has|have|had) been |(?:was|were) )?"
                          r"(?P<negation>(?:not|never) )?(?P<verb>found|observed|seen|sighted)\b(?P<tail>.*)")
AT_WRECK = re.compile(r"\b(?:in|on|at|aboard) (?:the |this )?(?:wreck(?:age)?|hull|site)\b")
ALTERNATIVE = re.compile(r"\s+or\s+(?:nearby|close by|(?:at |on |in )?(?:an? )?(?:other|different|adjacent) (?:site|wreck))\b")
STATED_STATE = re.compile(r"^(?:(?:the|some|an?) )?(?P<state>radioactive|live|armed|unexploded|inert|spent|empty)\b")
ACTIVE_STATES = {"radioactive","live","armed","unexploded"}
DIRECTIONAL = re.compile(r"(?:above|below|under(?:neath)?|beneath|beside|behind|alongside|abaft) (?:the |a |an )?[a-z]+")
# A singular state can be a complement of the inspection verb. Plural
# "in dangerous conditions" describes the surroundings, not the object.
INSPECTED_STATE = re.compile(r"^(?:(?:was|were|is|are|has been|have been)\s+)?"
                             r"(?:found|observed|reported|described|seen)\s+"
                             r"(?:(?:to be|as)\s+(?P<appraisal>.+)|in\s+(?:an?\s+)?"
                             r"(?P<state>[\w -]+?)\s+condition\b(?P<rest>.*))$")
RESTRICTION = re.compile(r"\b(?:is|are|remains?)\s+(?:strictly |currently )?(?:prohibited|forbidden|restricted)\b")
RESTRICTION_MENTION = re.compile(r"\b(?:prohibited|forbidden|restricted)\b")
REASON = re.compile(r"\b(?:because of|owing to|due to|on account of|as a result of)\b")
COMMUNICATED = r"(?:(?:was|were|has been|have been) )?(?:informed|notified|advised|warned) (?:of|about) "
RECIPIENT = re.compile(r"(?:^|(?<=[.;]))\s*(?P<party>[\w '&-]+?) "+COMMUNICATED)
LOCAL_RISK = re.compile(
    r"(?:(?P<recipient>observer\d+) "+COMMUNICATED+r")?"
    r"(?:(?:the|a|an) )?(?:(?P<qualifier>potential|possible|suspected|no) )?(?:danger|hazard|risk)"
    r"(?: (?:to|for) (?:the )?(?:divers?|personnel|people|workers?|crews?|inspectors?|visitors?))?"
    r" (?:from|posed by|due to) (?:the |some )?(?P<object>material\d+)(?: (?:remaining|present|found))? "
    r"(?:in|on|at|aboard) (?:the |this )?(?:wreck(?:age)?|site|hull)")
NON_PARTY = re.compile(r"\b(?:if|unless|when|who|whether|formerly|previously|once|before|after|"
                       r"denied|nobody|none|never|not|no|to|from|due|historically|apparently|be|been|should|would|must|"
                       r"may|might|could|will|can|of danger|of risk)\b")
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


class ReportLabels:
    """A repeated noun does not establish that two observed objects are the same."""
    def __init__(self,unit):
        self.unit = unit
        self._subjects = 0
        self._parties = {}

    def subject(self):
        self._subjects += 1
        return f"subject{self._subjects}"

    def bind_party(self,m):
        if (FINITE.search(m["party"]) or NEGATIVE.search(m["party"]) or re.search(r"\b(?:by|but|whereas|who)\b",m["party"])
                or m.re is RECIPIENT and any(p.search(m["party"]) for p in (NON_PARTY,NON_ASSERTION,UNCERTAINTY))):
            return m[0]
        begin,end = m.span("party")
        n = self._parties.setdefault(m["party"],len(self._parties)+1)
        return m.string[m.start():begin]+f"observer{n}"+m.string[end:m.end()]


def inventory_relation(prefix,suffix,known_state):
    """A nominal survey finding can specify a state and a placement without a verb."""
    suffix = suffix.strip()
    if AT_WRECK.fullmatch(suffix):
        scope = "wreck"
    elif suffix in {"nearby","close by"}:
        scope = "nearby; attachment unknown"
    elif DIRECTIONAL.fullmatch(suffix):
        scope = "relative to an unbound referent"
    else:
        return None
    if FINITE.search(prefix) or NEGATIVE.search(prefix) or UNCERTAINTY.search(prefix):
        return None
    # In a partitive noun phrase, the modifier must belong to the head,
    # not a container or a second object ("empty cases of ...", for example).
    prefix = prefix.lstrip()
    if " of " in prefix:
        partitive,prefix = prefix.split(" of ",1)
        if not re.fullmatch(r"(?:(?:the|some|several|an?) )?[a-z]+",partitive):
            return None
    np = prefix.strip()
    state = STATED_STATE.match(np)
    if state:
        modifiers = np[state.end():].strip()
        if modifiers and not re.fullmatch(r"[a-z]+(?:-[a-z]+)+",modifiers):
            return None
        return state["state"],scope
    return (known_state,scope) if known_state and not np else None


def report_facts(publisher,field,reported,clause,antecedents,labels,explicitly_active,bind_untyped):
    """Keep the grammatical subject distinct from the assessor or investigating party."""
    clause = " ".join(clause.casefold().split())
    credit = ASSESSOR.search(clause)
    party = credit["party"] if credit and re.fullmatch(r"observer\d+",credit["party"]) else None
    party_role = "assessor" if party else None
    if party:
        clause = clause[:credit.start()]+credit[1]+" "+clause[credit.end():]
    relay = RELAY.search(clause)
    prefix = clause[:relay.start()] if relay else ""
    investigator = INVESTIGATOR.search(clause)
    bound_investigator = investigator and re.fullmatch(r"observer\d+",investigator["party"])
    if relay and (not prefix.strip() or bound_investigator) and not (NON_ASSERTION.search(prefix) or NEGATIVE.search(prefix)
                                                               or SUBJECT.search(prefix) or re.search(r"\bif\b",prefix)):
        # A party checking an incoming report is not its firsthand observer.
        if bound_investigator:
            party,party_role = investigator["party"],"investigator"
        clause = clause[relay.end():]
    else:
        relay = None
    subjects = list(SUBJECT.finditer(clause))
    at_wreck = AT_WRECK.search(clause)
    alternative = at_wreck and ALTERNATIVE.match(clause,at_wreck.end())
    if OTHER.search(prefix) or (OTHER.search(clause) and not alternative):
        scope = "other"
    else:
        scope = "wreck or nearby" if alternative else "wreck" if at_wreck else "unspecified"
    if NON_ASSERTION.search(clause) or PLANNED.search(clause):
        return []
    mention = None
    def fact(finding,category,subject=None,scope=scope,state=None,relative_to=None,relayed=bool(relay)):
        state = state or explicitly_active.get(category,"unspecified")
        return Statement(publisher,field,reported,finding,category,subject or mention,party,party_role,scope,
                         relayed,state,labels.unit,relative_to)
    if scope=="other":
        if PASSIVE_FIND.fullmatch(clause):
            return [fact("report about another site","",labels.subject())]
        return []
    # In a source warning the recipient, people at risk and cause are different
    # roles. Only a cause placed at this wreck can support a material notice.
    appraisal = LOCAL_RISK.fullmatch(clause)
    if appraisal:
        recipient,qualifier = appraisal["recipient"],appraisal["qualifier"]
        if recipient:
            party,party_role = recipient,"notified party"
        role = ("negative" if qualifier=="no" else "qualified" if qualifier or recipient else "affirmative")
        return [fact(role+" risk assessment",appraisal["object"],labels.subject(),"wreck",relayed=bool(recipient))]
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
                ref, = antecedents
                role = finding if ref.category else finding.replace(" risk assessment"," assessment; subject unclassified")
                facts.append(fact(role,ref.category,ref.subject,ref.scope,ref.stated_state,ref.relative_to,
                                  relayed=ref.relayed or bool(relay)))
            else:
                facts.append(fact(finding.replace(" risk assessment"," assessment; subject unclassified"),""))
            return facts
        # Preserve a referenced item even when its noun conveys no supported
        # material classification. A subsequent "not considered a hazard" can
        # then refer to that item without becoming a clearance of this wreck.
        seen = PASSIVE_FIND.fullmatch(clause) if relay or bind_untyped else None
        if seen and not (FINITE.search(seen["subject"]) or UNCERTAINTY.search(seen["subject"])
                         or re.search(r"\b(?:and|or)\b",seen["subject"])
                         or re.search(r"\bif\b",clause)):
            np = seen["subject"].removeprefix("no ")
            if NEGATIVE.search(np):
                return facts
            # Preserve an explicit state of the unnamed item, not an
            # assessment of its risk or of other objects in this report.
            described = STATED_STATE.match(np)
            finding = ("negative inspection; subject unclassified" if seen["negation"] or np!=seen["subject"]
                       else "relayed object finding" if relay else "untyped object finding")
            facts.append(fact(finding,"",labels.subject(),
                              state=described["state"] if described else None))
        inspection = INVENTORY.search(clause)
        if inspection and not (NEGATIVE.search(clause[:inspection.start()]) or UNCERTAINTY.search(clause)
                               or re.search(r"\bif\b",clause)):
            # A survey can inventory an untyped object. Do not assign it to
            # a material class or use it to resolve a condition claim.
            facts.append(fact("unclassified physical inventory",""))
        return facts
    for i,subject in enumerate(subjects):
        mention = labels.subject()
        before = clause[subjects[i-1].end() if i else 0:subject.start()]
        after = clause[subject.end():subjects[i+1].start() if i+1<len(subjects) else len(clause)]
        category = subject[0]
        text = f"{before}material{after}".strip()
        if re.search(r"\bif\b",before) or re.match(r"\s+if\b",after):
            continue
        if FULL_CLEAR.fullmatch(text):
            facts.append(fact("current whole-site assessment",category,scope="wreck"))
            continue
        work = ACTIVE_WORK.search(before)
        if work and PASSIVE_END.search(before[:work.start()]) and OWN_OBSERVATION.match(after):
            # Flattened reports can juxtapose two subjects without a stop:
            # the preceding passive has its own subject, not this direct object.
            work = None
        recovered = COMPLETED.fullmatch(text) or work or PASSIVE_WORK.search(after)
        if recovered:
            if not (UNCERTAINTY.search(text) or NEGATIVE.search(text) or re.search(r"\bto be\s+"+RECOVERY.pattern,text)):
                facts.append(fact("completed work",category))
        if ACTION_USE.search(before) or re.match(r"^\s+(?:(?:was|were|was being|is being) )?used\b",after):
            continue
        if len(subjects)==1 and field in {"surveying_details","inspection"}:
            inventory = inventory_relation(before,after,explicitly_active.get(category))
            if inventory:
                state,placement = inventory
                facts.append(fact("physical finding" if placement=="wreck" and not relay else "qualified finding",
                                  category,scope=placement,state=state,
                                  relative_to=labels.subject() if placement=="relative to an unbound referent" else None))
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
                facts.append(fact("qualified finding" if relay or alternative or UNCERTAINTY.search(text)
                                  else "physical finding",category))
    return facts


def read_report_evidence(publisher,fields,*,ukho_dates=False):
    """Return evidence roles only. No subject, excerpt, site key or material class leaves the packet."""
    facts = []
    unit = 0
    classes,explicitly_active = {},{}
    def neutral(match):
        name = match[0].casefold()
        category = f"material{classes.setdefault(name,len(classes)+1)}"
        if name.startswith(("unexploded ","live ","armed ","radioactive ")) or name in {"uxo","uxb"}:
            explicitly_active[category] = "unexploded" if name in {"uxo","uxb"} else name.split()[0]
        return category
    for field,text in fields.items():
        if field not in {"inspection","surveying_details","general_comments","markers"}:
            raise ValueError("Anonymous evidence accepts only report fields")
        for reported,body in reports(remove_measurements(text),ukho_dates):
            if not body.strip():
                continue
            unit += 1
            labels = ReportLabels(unit)
            antecedents = []
            # Quoted and parenthetical text is not an independent attestation.
            body = re.sub(r'"[^"]*"|“[^”]*”'," ",body.casefold())
            # Keep relevant qualifications in their own proposition. A source
            # credit inside parentheses cannot become the inspecting subject.
            def enclosure(m):
                aside = m[1]
                return "; "+aside+"; " if NEGATIVE.search(aside) and RISK.search(aside) else " "
            body = re.sub(r"\(([^()]*)\)",enclosure,body)
            # Bind credited parties before replacing object nouns or breaking
            # conjunctions: an organisation's name can contain both.
            body = RECIPIENT.sub(labels.bind_party,body)
            body = MATERIAL.sub(neutral,INVESTIGATOR.sub(labels.bind_party,ASSESSOR.sub(labels.bind_party,body)))
            sentences = (part for line in re.split(r"[.;\n]",body) for part in propositions(line) if part.strip())
            for sentence,following in pairwise(chain(sentences,("",))):
                bind_untyped = assessment(ASSESSOR.sub(r"\1 ",following.strip())) is not None
                found = report_facts(publisher,field,reported,sentence,antecedents,labels,explicitly_active,bind_untyped)
                antecedents = [s for s in found if s.finding in {"physical finding","qualified finding",
                                                                 "untyped object finding","relayed object finding"}]
                facts.extend(found)
    roles = {f.finding for f in facts}
    claims = [f for f in facts if f.finding in {"physical finding","qualified finding","affirmative risk assessment","qualified risk assessment"}]
    assessed = [f for f in facts if f.finding=="current whole-site assessment"]
    clearance_covers = {(f"material{i}",f"material{j}") for a,i in classes.items() for b,j in classes.items()
                        if a!=b and covers(a,b)}
    def superseded(f):
        if f.scope not in {"wreck","unspecified"}:
            return False
        return any(g.publisher==f.publisher and (g.category==f.category or (g.category,f.category) in clearance_covers)
                   and g.reported and f.reported and g.reported>f.reported for g in assessed)
    def contested(f):
        if f.finding.startswith("qualified") or f.relayed or f.scope not in {"wreck","unspecified"}:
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
             or (f.category and f.stated_state in ACTIVE_STATES)]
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
