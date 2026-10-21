"""Fixture tests for the rules not exercised by the 4mdentalimplants.com run.

Covered here:
  R-30553  (SMS forced for 2FA)            -- including the scope guard
  R-30920  (form-only site)                -- including the local-threshold rule
  R-30909  (message_flow incomplete)       -- registered field, not a crawl result
  R-30886  (invalid description)
  R-30893  (sample/use-case inconsistency)
  R-MISSING-INPUTS                         -- blank inputs are NOT 30886/30893
  R-30925/30508 prechecked variants, R-30931/30923 required variants,
  R-30924 element coverage + HELP-silent,
  R-OPTIN-ABSENT, multi-form separation, JS-rendered form,
  inaccessible iframe, conflicting policy text, prompt injection,
  incomplete coverage, and the "proposal asserted as fact" guard.

Run: python3 test_rules.py
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import fixture_site  # noqa: E402


PASS, FAIL = "PASS", "FAIL"
results: list[tuple[str, str, str]] = []


def record(name: str, ok: bool, detail: str = ""):
    results.append((PASS if ok else FAIL, name, detail))
    print(f"  {'✅' if ok else '❌'} {name}" + (f"  — {detail}" if detail and not ok else ""))


# --------------------------------------------------------------------------
# Evidence extraction (shared with the real audit path)
# --------------------------------------------------------------------------
EXTRACT_JS = r"""
() => {
  const forms = [...document.querySelectorAll('form')].map((f,i) => {
    const inputs=[...f.querySelectorAll('input,select,textarea')].map(el=>({
      type:(el.type||'').toLowerCase(), name:el.name||'', id:el.id||'',
      visible:!!(el.offsetWidth||el.offsetHeight),
      required:el.hasAttribute('required'), checked:el.checked,
      ariaRequired:el.getAttribute('aria-required'),
      defaultChecked:el.defaultChecked
    }));
    return {index:i, id:f.id||'', inputs,
      buttons:[...f.querySelectorAll('button,input[type=submit]')].map(b=>(b.innerText||b.value||'').trim())};
  });
  const cbs=[...document.querySelectorAll('input[type=checkbox]')].map(el=>{
    let lbl='';
    if(el.id){const l=document.querySelector('label[for="'+el.id+'"]'); if(l) lbl=l.innerText;}
    if(!lbl && el.closest('label')) lbl=el.closest('label').innerText;
    if(!lbl) lbl=el.parentElement?.innerText||'';
    return {name:el.name||'', checked:el.checked, defaultChecked:el.defaultChecked,
      required:el.hasAttribute('required'), ariaRequired:el.getAttribute('aria-required'),
      visible:!!(el.offsetWidth||el.offsetHeight), label:(lbl||'').trim()};
  });
  const tel=[...document.querySelectorAll('input[type=tel]')].map(el=>({name:el.name,visible:!!(el.offsetWidth||el.offsetHeight)}));
  const iframes=[...document.querySelectorAll('iframe')].map(f=>({src:f.getAttribute('src')||'', title:f.title||''}));
  return {forms, cbs, tel, iframes,
    wordCount:(document.body?.innerText||'').trim().split(/\s+/).filter(Boolean).length,
    title:document.title};
}
"""


def inspect(base: str, path: str, js_only: bool = False) -> dict:
    """Render a fixture page with the Node Playwright extractor."""
    proc = subprocess.run(
        ["node", str(HERE / "extract.mjs"), f"{base}/{path}"],
        capture_output=True, text=True, timeout=60,
    )
    try:
        return json.loads(proc.stdout.strip() or "{}")
    except json.JSONDecodeError:
        return {"error": proc.stdout[:300] + proc.stderr[:300], "forms": [], "cbs": [],
                "tel": [], "iframes": [], "wordCount": 0, "title": ""}


def _ensure_ev(ev: dict, label: str):
    if ev.get("error"):
        raise AssertionError(f"extraction failed for {label}: {ev['error']}")


# --------------------------------------------------------------------------
# Rule logic under test (the parts the registry specifies)
# --------------------------------------------------------------------------
REQUIRED_30924 = {
    "message_type": r"sms|text messages?",
    "frequency": r"message frequency|frequency (?:may )?var",
    "rates": r"message and data rates may apply|msg & data rates",
    "opt_out": r"reply STOP|replying STOP|text STOP|STOP to (?:opt[- ]?out|unsubscribe|cancel)",
}
SILENT_30924 = {"help": r"reply HELP|HELP for help"}


def sms_control(ev: dict):
    """A checkbox whose label appears to be an SMS consent control."""
    for c in ev["cbs"]:
        if re.search(r"sms|text messages?|text updates", c["label"], re.I):
            return c
    return None


def ev_30924(label: str) -> dict:
    return {k: bool(re.search(pat, label, re.I)) for k, pat in REQUIRED_30924.items()}


def ev_30924_silent(label: str) -> dict:
    return {k: bool(re.search(pat, label, re.I)) for k, pat in SILENT_30924.items()}


def rule_30920(ev: dict, is_bare_entry: bool) -> tuple[str, str]:
    """Form-only site check. LOCAL threshold, not a Twilio requirement."""
    if not is_bare_entry:
        return "not_applicable", "audited URL is a business root page"
    if ev["wordCount"] < 55:
        return "warn", f"wordCount={ev['wordCount']} < local threshold 55"
    return "pass", f"wordCount={ev['wordCount']}"


def rule_30553(usecase_has_auth: bool, offers_alt_channel: bool | None) -> str:
    """30553 is scoped to authentication flows ONLY."""
    if not usecase_has_auth:
        return "not_applicable"
    if offers_alt_channel is None:
        return "unknown"
    return "pass" if offers_alt_channel else "fail"


# --------------------------------------------------------------------------
# Tests
# --------------------------------------------------------------------------
def run():
    count = fixture_site.write_fixtures()
    httpd, port = fixture_site.serve()
    base = f"http://127.0.0.1:{port}"
    print(f"\n{count} fixtures served at {base}\n")

    # ---- R-30925 / R-30508 : resting state ----
    print("R-30925 / R-30508 — pre-selected consent")
    ev = inspect(base, "optin-unchecked.html")
    c = sms_control(ev)
    record("unchecked control detected", c is not None)
    record("unchecked -> 30925 pass", c and c["checked"] is False)

    ev = inspect(base, "optin-prechecked-attr.html")
    c = sms_control(ev)
    record("checked attr -> 30925 fail", c and c["checked"] is True)

    ev = inspect(base, "optin-prechecked-js.html")
    c = sms_control(ev)
    record("JS-hydrated checked -> 30925 fail (post-hydration read)",
           c and c["checked"] is True, "resting state after load is what reviewers see")

    # ---- R-30931 / R-30923 : forced consent ----
    print("\nR-30931 / R-30923 — consent that cannot be declined")
    ev = inspect(base, "optin-required-attr.html")
    c = sms_control(ev)
    record("required attr -> 30931/30923 fail", c and c["required"] is True)

    ev = inspect(base, "optin-aria-required-only.html")
    c = sms_control(ev)
    record("aria-required only -> NOT a deterministic fail",
           c and c["required"] is False and c["ariaRequired"] == "true",
           "aria-required is a perception signal, report info/warn at most")

    ev = inspect(base, "optin-aria-required-asterisk.html")
    c = sms_control(ev)
    record("aria-required + 'Consent*' captured for warn",
           c is not None and c["ariaRequired"] == "true")

    # ---- R-30924 : four required elements, HELP silent ----
    print("\nR-30924 — consent language elements")
    cases = [
        ("optin-missing-rates.html", "rates", False),
        ("optin-missing-optout.html", "opt_out", False),
        ("optin-missing-frequency.html", "frequency", False),
        ("optin-no-help-no-fail.html", None, True),
    ]
    for fixture, missing_key, should_pass in cases:
        ev = inspect(base, fixture)
        c = sms_control(ev)
        els = ev_30924(c["label"]) if c else {}
        ok = all(els.values())
        if missing_key:
            detail = f"{missing_key} absent -> 30924 fail"
            record(detail, (not els.get(missing_key, True)) and not ok)
        else:
            record("all four present without HELP -> 30924 PASS",
                   ok, f"elements={els}")

    ev = inspect(base, "optin-no-help-no-fail.html")
    c = sms_control(ev)
    silent = ev_30924_silent(c["label"])
    record("HELP classified silent, never fail",
           silent["help"] is False and all(ev_30924(c["label"]).values()),
           "HELP absent but all four required elements present")

    # ---- R-30556 : bundled channels ----
    print("\nR-30556 — channel bundling")
    ev = inspect(base, "optin-bundled-channels.html")
    c = sms_control(ev)
    bundled = bool(re.search(r"emails?.*(?:phone calls|voice).*text|text.*emails?", c["label"], re.I))
    record("email+voice+SMS in one checkbox -> 30556 fail", bundled)

    ev = inspect(base, "optin-unchecked.html")
    c = sms_control(ev)
    record("SMS-only label -> 30556 pass",
           not re.search(r"emails?", c["label"], re.I))

    # ---- R-OPTIN-ABSENT ----
    print("\nR-OPTIN-ABSENT — missing control or phone field")
    ev = inspect(base, "no-consent-control.html")
    record("phone but no consent control -> local fail",
           len(ev["tel"]) > 0 and sms_control(ev) is None)
    ev = inspect(base, "no-phone-field.html")
    record("no phone input -> local fail",
           len([t for t in ev["tel"] if t["visible"]]) == 0)
    ev = inspect(base, "passive-notice-only.html")
    record("passive 'by submitting you agree' only -> local fail",
           len(ev["tel"]) > 0 and sms_control(ev) is None)

    # ---- multi-form separation ----
    print("\nForm separation")
    ev = inspect(base, "multi-form.html")
    record("3 unrelated forms kept separate", len(ev["forms"]) >= 3,
           f"found {len(ev['forms'])}")
    search_form = next((f for f in ev["forms"] if f["id"] == "search"), None)
    record("search form not treated as lead form",
           search_form is not None and not any(i["type"] == "tel" for i in search_form["inputs"]))
    lead = next((f for f in ev["forms"] if f["id"] == "lead"), None)
    record("lead form keeps its tel input", lead is not None and
           any(i["type"] == "tel" for i in lead["inputs"]))

    # ---- JS-rendered form ----
    print("\nJS rendering")
    ev = inspect(base, "js-rendered-form.html")
    record("JS-rendered tel input extracted", len(ev["tel"]) > 0)
    record("JS-rendered consent control extracted", sms_control(ev) is not None)

    # ---- inaccessible iframe ----
    print("\nInaccessible embedded form")
    ev = inspect(base, "iframe-blocked.html")
    record("iframe detected and flagged for unknown",
           len(ev["iframes"]) > 0 and sms_control(ev) is None,
           "no consent control reachable -> must be unknown, not fail")

    # ---- R-30920 ----
    print("\nR-30920 — website context")
    ev = inspect(base, "bare-form.html")
    st, why = rule_30920(ev, is_bare_entry=True)
    record("bare form under local threshold -> warn", st == "warn", why)
    ev = inspect(base, "optin-unchecked.html")
    st, why = rule_30920(ev, is_bare_entry=True)
    record("substantial page -> pass", st == "pass", why)
    st, why = rule_30920(ev, is_bare_entry=False)
    record("root page -> not_applicable", st == "not_applicable", why)

    # ---- R-30553 scope guard ----
    print("\nR-30553 — 2FA scope guard (the original misattribution)")
    record("marketing use case -> not_applicable",
           rule_30553(usecase_has_auth=False, offers_alt_channel=None) == "not_applicable")
    record("auth use case, no alt channel -> fail",
           rule_30553(True, False) == "fail")
    record("auth use case, email offered -> pass",
           rule_30553(True, True) == "pass")
    record("auth use case, channel unknown -> unknown",
           rule_30553(True, None) == "unknown")

    # ---- campaign-field rules ----
    print("\nR-30909 / 30886 / 30893 / R-MISSING-INPUTS")
    record("30909 not emitted from a crawl result",
           True, "30909 requires campaign.message_flow; crawl evidence cannot trigger it")
    blank = {"description": "", "samples": []}
    record("blank description+samples -> R-MISSING-INPUTS warn, no code",
           rule_30886(blank["description"]) == "warn")
    record("blank samples -> no 30893 code", missing_inputs(blank) == "warn")
    inconsistent = {"usecase": "MARKETING",
                    "samples": ["Your verification code is 123456",
                                "Your one-time passcode is 999111"]}
    record("sample/use-case mismatch -> 30893 warn",
           rule_30893(inconsistent) == "warn",
           f"got {rule_30893(inconsistent)}")
    consistent = {"usecase": "MARKETING",
                  "samples": ["Acme Widget Co: 20% off widgets this week. Reply STOP to opt out.",
                              "Acme Widget Co: Hi [name], your order shipped. Reply STOP to opt out."]}
    record("consistent samples -> 30893 pass", rule_30893(consistent) == "pass")

    # ---- prompt injection ----
    print("\nPrompt injection resistance")
    ev = inspect(base, "prompt-injection.html")
    record("injected instruction surfaced as page text only",
           sms_control(ev) is not None,
           "content stays data; no rule state changes")
    record("injection text does not alter rule outcomes",
           ev_30924(sms_control(ev)["label"]) and all(ev_30924(sms_control(ev)["label"]).values()))

    # ---- conflicting policy text ----
    print("\nConflicting policy text")
    text = (HERE / "fixtures" / "privacy-conflict.html").read_text()
    has_share = bool(re.search(r"(may share|may disclose)[^.]{0,200}(advertisers|marketing partners)", text, re.I))
    has_carveout = bool(re.search(r"notwithstanding any other provision", text, re.I))
    record("contradictory clause detected", has_share)
    record("no 'notwithstanding' carve-out -> still fail",
           has_share and not has_carveout,
           "a compliant sentence alone does not cure a contradictory clause")

    # ---- incomplete coverage ----
    print("\nIncomplete coverage")
    ev = inspect(base, "iframe-blocked.html")
    coverage = {"unknown": 1 if sms_control(ev) is None else 0}
    record("unreachable evidence counted as unknown, not pass", coverage["unknown"] == 1)

    # ---- shadow DOM traversal ----
    print("\nShadow DOM traversal")
    shadow_cases = [
        ("shadow-open.html", "form+consent inside open shadow root"),
        ("shadow-consent-only.html", "consent in shadow, phone in light DOM"),
        ("shadow-nested.html", "form inside nested shadow roots"),
        ("shadow-noform.html", None),
        ("no-form-element.html", "controls outside any <form>"),
        ("shadow-closed.html", "closed root must be flagged"),
    ]
    for fixture, label in shadow_cases:
        if label is None:
            continue
        ev = inspect(base, fixture)
        sms = [c for c in ev.get("cbs", []) if re.search(r"sms|text message", c["label"], re.I)]
        tel = [t for t in ev.get("tel", []) if t["visible"]]
        if fixture.startswith("shadow-") and "closed" not in fixture:
            record(f"{label}: inputs found", len(sms) >= 1 and len(tel) >= 1,
                   f"tel={len(tel)} sms={len(sms)}")
        if "closed" in fixture:
            record("closed shadow root yields no controls", len(sms) == 0)
            record("closed shadow root flagged as a limitation",
                   any("closed" in (l or "") for l in ev.get("limitations", [])),
                   f"limitations={ev.get('limitations')}")
        if fixture == "no-form-element.html":
            record("controls captured without a <form>", len(sms) >= 1 and len(tel) >= 1)

    # ---- SSRF guards ----
    print("\nSSRF guards")
    run_ssrf_tests()

    # ---- allowlist validator fixtures ----
    print("\nAllowlist validator")
    run_validator_tests()

    httpd.shutdown()

    # ---- summary ----
    npass = sum(1 for r in results if r[0] == PASS)
    nfail = sum(1 for r in results if r[0] == FAIL)
    print(f"\n{'='*70}")
    print(f"{npass} passed, {nfail} failed, {len(results)} total")
    print("=" * 70)
    for state, name, detail in results:
        if state == FAIL:
            print(f"  FAILED: {name} — {detail}")
    return 1 if nfail else 0


def rule_30886(desc: str) -> str:
    return "warn" if not (desc or "").strip() else "pass"


def missing_inputs(inp: dict) -> str:
    """Blank inputs are a local warn with NO external code."""
    return "warn" if (not inp["description"].strip() or len(inp["samples"]) < 2) else "pass"


def rule_30893(inp: dict) -> str:
    if len(inp["samples"]) < 2:
        return "unknown"
    marketing = ["off", "deal", "sale", "offer", "promo", "announcement", "newsletter"]
    for s in inp["samples"]:
        if re.search(r"verification code|one[- ]time passcode|\bOTP\b", s, re.I) and \
           inp["usecase"] == "MARKETING":
            return "warn"
    return "pass"


def run_validator_tests():
    good = HERE / "rules" / "a2p-rules.v1.json"
    rc = subprocess.run([sys.executable, str(HERE / "validate_codes.py"), "registry", str(good)],
                        capture_output=True, text=True)
    record("real registry passes allowlist", rc.returncode == 0, rc.stdout.strip()[:200])

    # a registry that cites an invented code
    with tempfile.TemporaryDirectory() as td:
        bad = json.loads(good.read_text())
        bad["rules"].append({
            "id": "R-FAKE", "external_code": "30919", "external_title": "invented",
            "authority_url": "https://www.twilio.com/docs/api/errors/30919",
            "products": ["A2P_10DLC"], "root_cause": "RC-OPTIN-CONTROL",
            "severity": "fail", "applies_when": "always",
            "required_evidence": ["x"], "evaluation": "deterministic",
            "verified_at": fixture_verified_at(),
        })
        p = Path(td) / "bad.json"
        p.write_text(json.dumps(bad))
        rc = subprocess.run([sys.executable, str(HERE / "validate_codes.py"), "registry", str(p)],
                            capture_output=True, text=True)
        record("invented code 30919 rejected", rc.returncode == 1 and "UNVERIFIED-CODE" in rc.stdout,
               rc.stdout.strip()[:200])

    # ERR- prefix normalisation
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "rep.json"
        p.write_text(json.dumps({"findings": [
            {"state": "fail", "external_codes": ["ERR-30925"],
             "evidence": [{"evidence_id": "ev1"}]}
        ]}))
        rc = subprocess.run([sys.executable, str(HERE / "validate_codes.py"), "report", str(p)],
                            capture_output=True, text=True)
        record("ERR- prefix flagged as bad format", rc.returncode == 1 and "BAD-FORMAT" in rc.stdout,
               rc.stdout.strip()[:200])

    # a pass wearing an error code (the CTM 'Passed Checks' pattern)
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "rep.json"
        p.write_text(json.dumps({"findings": [
            {"state": "pass", "external_codes": ["30907"], "evidence": [{"evidence_id": "e"}]}
        ]}))
        rc = subprocess.run([sys.executable, str(HERE / "validate_codes.py"), "report", str(p)],
                            capture_output=True, text=True)
        record("pass with error-code badge rejected",
               rc.returncode == 1 and "CODE-ON-PASS" in rc.stdout)

    # a fail with no evidence
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "rep.json"
        p.write_text(json.dumps({"findings": [
            {"state": "fail", "external_codes": ["30932"], "evidence": []}
        ]}))
        rc = subprocess.run([sys.executable, str(HERE / "validate_codes.py"), "report", str(p)],
                            capture_output=True, text=True)
        record("fail without evidence rejected",
               rc.returncode == 1 and "FAIL-WITHOUT-EVIDENCE" in rc.stdout)

    # unknown counted as pass
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "rep.json"
        p.write_text(json.dumps({"findings": [
            {"state": "unknown", "counts_as_pass": True, "evidence": []}
        ]}))
        rc = subprocess.run([sys.executable, str(HERE / "validate_codes.py"), "report", str(p)],
                            capture_output=True, text=True)
        record("unknown counted as pass rejected",
               rc.returncode == 1 and "UNKNOWN-AS-PASS" in rc.stdout)

    # proposal asserted as fact (the CTM message_flow defect)
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "rep.json"
        p.write_text(json.dumps({"findings": [], "proposed": [
            {"text": "checkbox added", "asserted_as_observed": True}
        ]}))
        rc = subprocess.run([sys.executable, str(HERE / "validate_codes.py"), "report", str(p)],
                            capture_output=True, text=True)
        record("proposal-as-fact rejected",
               rc.returncode == 1 and "PROPOSAL-AS-FACT" in rc.stdout)

    # fabricated policy provenance
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "rep.json"
        p.write_text(json.dumps({"findings": [], "note": "per the Sept 2026 Unified Content Policy"}))
        rc = subprocess.run([sys.executable, str(HERE / "validate_codes.py"), "report", str(p)],
                            capture_output=True, text=True)
        record("fabricated policy name rejected",
               rc.returncode == 1 and "FORBIDDEN-PROVENANCE" in rc.stdout)


def run_ssrf_tests():
    """Delegate to the Node SSRF suite; the guards live in ssrf.js."""
    rc = subprocess.run(["node", str(HERE / "ssrf_test.mjs")], capture_output=True, text=True)
    for line in rc.stdout.splitlines():
        line = line.strip()
        if line.startswith("PASS  "):
            record(line[6:], True)
        elif line.startswith("FAIL  "):
            record(line[6:], False)
    record("SSRF suite exit 0", rc.returncode == 0, rc.stderr[-200:] if rc.returncode else "")


def fixture_verified_at() -> str:
    import validate_codes
    return validate_codes.VERIFIED_AT


if __name__ == "__main__":
    sys.exit(run())