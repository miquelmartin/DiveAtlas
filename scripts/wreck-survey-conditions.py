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
