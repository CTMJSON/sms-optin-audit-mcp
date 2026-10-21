# Changelog

All notable changes to this project. Versions follow semver.

## [0.1.0] — 2026-10-21

Initial release.

### Added

- **MCP server** (`src/index.js`) with 7 tools:
  `start_website_audit`, `get_audit_status`, `get_audit_evidence`,
  `evaluate_audit_rules`, `export_audit_report`, `list_audits`, `cancel_audit`.
  stdio by default; Streamable HTTP with bearer auth when bound beyond loopback.
- **Rule registry** (`rules/a2p-rules.v1.json`): 18 rules covering 15 Twilio
  codes, each verified against `twilio.com/docs/api/errors/<code>` on 2026-10-21.
  Five commonly repeated claims are explicitly quarantined as unverified.
- **Root-cause grouping**: codes describing one gap render as a single finding.
  30924/30925/30931/30923/30556 collapse into `RC-OPTIN-CONTROL`;
  30932/30908 collapse into `RC-POLICY-CONFLICT`.
- **Evidence floor**: a negative claim about a document requires a full-text
  read. Truncated captures return `unknown`, never `fail`.
- **SSRF protection** (`src/lib/ssrf.js`), three layers:
  pre-flight URL check, DNS resolution check, browser request interception.
  Blocks loopback, private, CGNAT, link-local, reserved, multicast, and cloud
  metadata ranges for IPv4 and IPv6, plus decimal/hex IP encodings and
  credential-bearing URLs.
- **Shadow DOM traversal**: open shadow roots walked recursively (10 levels),
  including label resolution and form ownership across shadow boundaries.
  Closed roots detected heuristically and reported as a coverage limitation.
- **Allowlist validator** (`validate_codes.py`): rejects unverified codes,
  error codes on passing checks, fails without evidence, unknowns counted as
  passes, fabricated policy provenance, and proposals asserted as observed.
- **Report formatter** producing one consistent layout in markdown, plain text,
  and JSON: header verdict, coverage, grouped findings, passed, unknown, actions.
- **Fixture suite**: 31 deterministic local pages and 78 tests, fully offline.
- `install.sh` (one-command setup with smoke tests) and `demo.sh` (guided
  walkthrough).

### Notes

- Verified codes: 30508, 30553, 30556, 30563, 30886, 30893, 30907, 30908,
  30909, 30920, 30923, 30924, 30925, 30931, 30932.
- Not emitted, because no Twilio documentation was found: 30919, 30922, the
  claimed 30940–30971 and 30532–30567 ranges, and any named "Unified" policy.
- Twilio documents **four** required elements for 30924. "Reply HELP" is not
  one of them and is treated as optional (`severity: silent`).
- 30553 is "SMS forced for 2FA" and is scoped away from marketing opt-in forms.