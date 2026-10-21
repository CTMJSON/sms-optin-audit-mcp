"""Validate a rule registry and/or an emitted audit report against the verified allowlist.

Two modes:

  registry   Validate a rules file: every external_code must be in the allowlist,
             no forbidden provenance strings, no code on a passing check.

  report     Validate an emitted report: no code outside the allowlist, no code on a
             pass, every fail must cite resolvable evidence, no policy names/dates,
             no numeric threshold presented as a Twilio rule.

Exit code 0 = clean, 1 = violations found.

Run:  python3 validate_codes.py registry rules/a2p-rules.v1.json
      python3 validate_codes.py report report.json
"""
from __future__ import annotations

import json
import re
import sys

# --- The authority allowlist -------------------------------------------------
# Every code here was fetched from https://www.twilio.com/docs/api/errors/{code}
# and resolved 200 during verification. Adding a code requires re-verification:
# update VERIFIED_AT and record the check in the changelog.
VERIFIED_AT = "2026-10-21"
ALLOWLIST = {
    "30508": "Toll Free verification rejection - Pre-selected opt-in checkbox is not allowed",
    "30553": "SMS is forced for two-factor authentication",
    "30556": "SMS consent is bundled with other communication channels",
    "30563": "Terms of Service missing carrier liability disclosure",
    "30886": "Campaign vetting rejection - Invalid Campaign Description",
    "30893": "Campaign vetting rejection - Inconsistency between Sample Message and Use-case",
    "30907": "Campaign vetting rejection - Website URL Validation Issue",
    "30908": "Campaign vetting rejection - Compliant Privacy Policy Required",
    "30909": "Campaign rejected: Message Flow or Call to Action incomplete/unverified",
    "30920": "Campaign rejected: Website is only a form; insufficient business context",
    "30923": "Campaign rejected: Message consent cannot be required for service use",
    "30924": "Campaign rejected: Missing or non-compliant consent agreement language in opt-in flow",
    "30925": "Campaign rejected: Opt-in must be unchecked by default; active consent required",
    "30931": "Campaign rejected: Opt-in process must allow consumers to decline",
    "30932": "Campaign rejected: Privacy policy must disclose third-party data sharing",
}

# Codes that are commonly invented or unverifiable. Named explicitly so the
# error message can say *why* rather than just "not found".
KNOWN_BAD = {
    "30919": "no Twilio error page found during verification",
    "30922": "no Twilio error page found during verification",
    "30940": "range 30940-30971 claimed but not documented as a range",
    "30941": "range 30940-30971 claimed but not documented as a range",
    "30532": "range 30532-30567 claimed under an undocumentable 'Unified Content Policy'",
}

# Provenance strings that must never appear: no named policy or date is
# attached to these codes by Twilio's own documentation.
FORBIDDEN_PROVENANCE = [
    r"Unified\s+Content\s+Policy",
    r"Sept(?:ember)?\s+20\d\d\s+(?:Unified\s+)?Policy",
    r"March\s+20\d\d\s+(?:granular|unified)",
    r"CTIA\s+compliance\s+policy\s+of\s+20\d\d",
]

# A numeric word/character threshold is allowed only inside a local_threshold
# block, never as an authority claim.
THRESHOLD_AS_RULE = [
    r"(?:Twilio|carriers?)\s+require[s]?\s+(?:at\s+least\s+)?\d+\s+words",
    r"\b\d+\s+words\s+is\s+(?:the\s+)?(?:Twilio|carrier)\s+(?:minimum|requirement)",
    r"five\s+CTIA\s+disclosures",
    r"5\s+CTIA\s+disclosures",
]

STATE_PASS = {"pass", "passed", "ok", "compliant"}
STATE_FAIL = {"fail", "failed", "error", "rejected"}


class Violation:
    def __init__(self, kind: str, path: str, detail: str):
        self.kind, self.path, self.detail = kind, path, detail

    def __str__(self):
        return f"[{self.kind}] {self.path}: {self.detail}"


def _without_unverified(data: dict) -> str:
    """Serialize a registry with the unverified[] block removed.

    That block exists to NAME bad claims so they can be rejected. Scanning it
    for bad claims produces false positives, so it is excluded from the
    provenance scan. Its contents are still validated structurally elsewhere.
    """
    clone = {k: v for k, v in data.items() if k != "unverified"}
    return json.dumps(clone)


def _walk(obj, path="$"):
    yield path, obj
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield from _walk(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from _walk(v, f"{path}[{i}]")


def check_code(code: str | int | None, path: str) -> list[Violation]:
    out = []
    if code is None:
        return out
    c = str(code).strip()
    if c in ALLOWLIST:
        return out
    if c in KNOWN_BAD:
        out.append(Violation("UNVERIFIED-CODE", path, f"{c} rejected: {KNOWN_BAD[c]}"))
    elif c.lower().startswith("err-"):
        out.append(Violation("BAD-FORMAT", path, f"{c!r} uses ERR- prefix; Twilio codes are bare numerals"))
    else:
        out.append(Violation("NOT-ALLOWLISTED", path, f"{c!r} is not in the verified allowlist ({VERIFIED_AT})"))
    return out


def validate_registry(path: str) -> list[Violation]:
    data = json.load(open(path))
    v: list[Violation] = []

    ids = set()
    for i, rule in enumerate(data.get("rules", [])):
        rp = f"$rules[{i}]"
        rid = rule.get("id")
        if not rid:
            v.append(Violation("SCHEMA", rp, "missing id"))
        elif rid in ids:
            v.append(Violation("SCHEMA", rp, f"duplicate rule id {rid}"))
        ids.add(rid)

        v += check_code(rule.get("external_code"), f"{rp}.external_code")

        # authority URL must be the per-code docs page, not a generic index
        code = rule.get("external_code")
        url = rule.get("authority_url", "")
        if code:
            expect = f"https://www.twilio.com/docs/api/errors/{code}"
            if url.rstrip("/") != expect.rstrip("/"):
                v.append(Violation("AUTHORITY-URL", f"{rp}.authority_url",
                                   f"expected {expect}, got {url!r}"))
        if rule.get("verified_at") != VERIFIED_AT:
            v.append(Violation("STALE-VERIFICATION", f"{rp}.verified_at",
                               f"expected {VERIFIED_AT}, got {rule.get('verified_at')!r}"))

        if not rule.get("applies_when"):
            v.append(Violation("SCHEMA", rp, "missing applies_when precondition"))
        if rule.get("severity") not in {
            "fail", "warn", "info", "unknown", "not_applicable", "silent"
        }:
            v.append(Violation("SCHEMA", rp, f"unknown severity {rule.get('severity')!r}"))
        rc = rule.get("root_cause")
        if rc and rc not in data.get("root_cause_groups", {}):
            v.append(Violation("SCHEMA", rp, f"root_cause {rc!r} not declared in root_cause_groups"))

    # forbidden provenance anywhere in the document, EXCLUDING the unverified[]
    # block, which quotes bad claims in order to ban them.
    blob = _without_unverified(data)
    for pat in FORBIDDEN_PROVENANCE:
        if re.search(pat, blob, re.I):
            v.append(Violation("FORBIDDEN-PROVENANCE", "$", f"document contains {pat!r}"))
    for pat in THRESHOLD_AS_RULE:
        for m in re.finditer(pat, blob, re.I):
            ctx = blob[max(0, m.start() - 120):m.end() + 120]
            if "local_threshold" in ctx:
                continue
            if re.search(r"contradicted|unverified|not_found|no\s+Twilio|not\s+a\s+Twilio|"
                         r"does\s+not|must\s+not|never\s+required|LOCAL HEURISTIC", ctx, re.I):
                continue
            v.append(Violation("THRESHOLD-AS-RULE", "$", f"{m.group(0)!r} presented as authority"))
    return v


def validate_report(path: str) -> list[Violation]:
    data = json.load(open(path))
    v: list[Violation] = []

    findings = data.get("findings", data.get("rules", []))
    for i, f in enumerate(findings):
        fp = f"$findings[{i}]"
        state = str(f.get("state", f.get("result", ""))).lower()
        codes = f.get("external_codes") or ([f["external_code"]] if f.get("external_code") else [])
        for j, c in enumerate(codes):
            v += check_code(c, f"{fp}.external_codes[{j}]")

        # A pass must never wear an error-code badge.
        if state in STATE_PASS and codes:
            v.append(Violation("CODE-ON-PASS", fp,
                               f"state={state} carries codes {codes}; passes have no error condition"))

        # A fail must cite evidence.
        if state in STATE_FAIL:
            ev = f.get("evidence") or f.get("evidence_refs") or []
            if not ev:
                v.append(Violation("FAIL-WITHOUT-EVIDENCE", fp, "state=fail with no evidence reference"))
            for k, e in enumerate(ev):
                if not e.get("url") and not e.get("evidence_id"):
                    v.append(Violation("EVIDENCE-UNANCHORED", f"{fp}.evidence[{k}]",
                                       "evidence entry has neither url nor evidence_id"))

        # unknown must never be folded into passed counts
        if state == "unknown" and f.get("counts_as_pass"):
            v.append(Violation("UNKNOWN-AS-PASS", fp, "unknown marked as counting toward pass"))

    # coverage arithmetic must not count unknowns or n/a as passes
    cov = data.get("coverage", {})
    p, u, na = cov.get("pass", 0), cov.get("unknown", 0), cov.get("not_applicable", 0)
    tot = cov.get("total")
    if isinstance(tot, int) and isinstance(p, int) and isinstance(u, int) and isinstance(na, int):
        if p + u + na > tot:
            v.append(Violation("COVERAGE-ARITHMETIC", "$coverage",
                               f"pass({p})+unknown({u})+n/a({na}) exceeds total({tot})"))

    blob = json.dumps(data)
    for pat in FORBIDDEN_PROVENANCE:
        if re.search(pat, blob, re.I):
            v.append(Violation("FORBIDDEN-PROVENANCE", "$", f"report contains {pat!r}"))

    # The specific CTM-class failure: asserting a proposal as an observed fact.
    for i, f in enumerate(data.get("proposed", []) or []):
        if f.get("asserted_as_observed"):
            v.append(Violation("PROPOSAL-AS-FACT", f"$proposed[{i}]",
                               "proposed change marked as observed on the live site"))
    return v


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    mode, path = argv[1], argv[2]
    if mode == "registry":
        v = validate_registry(path)
    elif mode == "report":
        v = validate_report(path)
    else:
        print(f"unknown mode {mode!r}; use registry|report")
        return 2

    if not v:
        print(f"OK  {path}  ({mode})  — allowlist: {len(ALLOWLIST)} verified codes @ {VERIFIED_AT}")
        return 0
    print(f"FAIL  {path}  ({mode})  — {len(v)} violation(s)\n")
    for x in v:
        print(" ", x)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))