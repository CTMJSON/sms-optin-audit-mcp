#!/usr/bin/env bash
# Demo walkthrough for a team session. Runs three audits and prints the reports.
#
#   ./demo.sh            run the whole demo
#   ./demo.sh 1          run only step 1
#
# Uses the local fixture site so the demo is fast and works offline, then runs a
# live site to show real output.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STEP="${1:-all}"
BOLD=$'\033[1m'; DIM=$'\033[2m'; CYAN=$'\033[36m'; OFF=$'\033[0m'

banner() {
  printf '\n%s\n' "${CYAN}════════════════════════════════════════════════════════════════${OFF}"
  printf '%s%s%s\n' "$BOLD" "$1" "$OFF"
  printf '%s\n\n' "${CYAN}════════════════════════════════════════════════════════════════${OFF}"
}

cd "$HERE"

if [ "$STEP" = "all" ] || [ "$STEP" = "1" ]; then
  banner "STEP 1 — The rule registry"
  printf '%sVersion, verification date, and what is deliberately excluded:%s\n\n' "${DIM}" "${OFF}"
  python3 - <<'PY'
import json
r = json.load(open("rules/a2p-rules.v1.json"))
print(f"  registry version : {r['registry_version']}")
print(f"  verified         : {r['verified_at']}")
print(f"  rules            : {len(r['rules'])}")
codes = [x['external_code'] for x in r['rules'] if x['external_code']]
print(f"  verified codes   : {len(codes)}")
print(f"    {', '.join(sorted(codes))}")
print(f"  quarantined claims: {len(r['unverified'])}")
for u in r["unverified"]:
    print(f"    - {u['claim']}  [{u['status']}]")
PY
  printf '\n%sEvery code resolves at twilio.com/docs/api/errors/<code>. Nothing else may be emitted.%s\n' "${DIM}" "${OFF}"
fi

if [ "$STEP" = "all" ] || [ "$STEP" = "2" ]; then
  banner "STEP 2 — SSRF protection (23 cases)"
  printf '%sAn audit tool opens arbitrary URLs. These must never be reachable.%s\n\n' "${DIM}" "${OFF}"
  node ssrf_test.mjs 2>&1 | head -18
fi

if [ "$STEP" = "all" ] || [ "$STEP" = "3" ]; then
  banner "STEP 3 — Live audit against a real site"
  printf '%sWatching the shape of the report matters more than this site%s result.%s\n\n' "${DIM}" "${OFF}" "${OFF}"
  node --input-type=module -e "
import { createAudit, runAudit } from './src/lib/audit.js';
import { toMarkdown } from './src/lib/format.js';
const r = createAudit({
  url: 'https://4mdentalimplants.com/',
  brand_name: '4M Dental Implant Center',
  usecase: 'MARKETING',
  privacy_policy_url: 'https://4mdentalimplants.com/privacy-policy/',
  terms_url: 'https://4mdentalimplants.com/terms-of-use/',
  timeout_ms: 45000,
  claims_website_optin: true,
});
await runAudit(r);
if (r.status !== 'complete') { console.error('audit failed:', r.error); process.exit(1); }
console.log(toMarkdown(r.report));
"
fi

if [ "$STEP" = "all" ] || [ "$STEP" = "4" ]; then
  banner "STEP 4 — The guard that matters most"
  printf '%sFeed it the bad report from the original example. It must be rejected.%s\n\n' "${DIM}" "${OFF}"
  if [ -f samples/ctm-original-report.json ]; then
    python3 validate_codes.py report samples/ctm-original-report.json
  else
    printf '  samples/ctm-original-report.json missing\n'
  fi
fi

banner "WHAT TO SAY"
cat <<'TXT'
  Three claims this tool will not make:

  1. "Five errors" when there is one root cause.
     Codes 30924/30925/30931/30923/30556 all describe the same missing consent
     control. The report collapses them into one finding with code references.

  2. "Unknown" reported as "passed".
     Unretrieved pages, truncated text, and unreachable iframes are counted
     separately and never folded into the pass total.

  3. A proposed fix described as if it were already live.
     The original example did exactly that. export_audit_report rejects it.

  The single number in the header is a verdict, not a score:
    NOT READY / REVIEW NEEDED / NO BLOCKERS FOUND
TXT
printf '\n'