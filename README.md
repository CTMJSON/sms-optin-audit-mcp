# SMS Opt-In Audit (MCP server)

Evidence-backed **A2P 10DLC / Toll-Free SMS opt-in audits**, run by your agent.

Point it at a website. It crawls the page and the privacy/terms policies,
extracts form evidence, evaluates a versioned rule registry, and returns a
report that says what it observed — and, just as importantly, what it could not.

No external LLM. No API key. Runs locally.

```bash
git clone <this repo> sms-optin-audit-mcp
cd sms-optin-audit-mcp
./install.sh --register
```

Then ask your agent:

> Audit https://example.com/ for SMS opt-in readiness, brand Example Co.

---

## Why this exists

Most opt-in checkers produce a score and a wall of errors. Two failure modes
made that untrustworthy enough to build a replacement:

**One gap reported as five errors.** Codes 30924, 30925, 30931, 30923, and
30556 all describe a missing or unusable consent control. A tool that lists them
separately tells you nothing about which one is actually blocking you. This tool
groups by root cause: one finding, all codes listed as references.

**Negatives asserted from partial evidence.** "This policy never states that…"
requires having read the whole policy. If the capture was truncated, the honest
answer is `unknown`. This tool enforces that with an evidence floor.

A third, less common: **proposed fixes described as though they were already
live.** The validator rejects that outright.

## What it will not do

| Claim | Why not |
|---|---|
| Report an unverified error code | Only codes that resolve at `twilio.com/docs/api/errors/<code>` are emitted |
| Attach an error code to a passing check | A pass has no error condition |
| Count `unknown` as `passed` | Unretrieved pages and truncated text are counted separately |
| Cite a policy name or effective date | None are named in Twilio's own documentation |
| Present a numeric threshold as a rule | The 55-word form-only heuristic is labelled a local default |
| Guarantee carrier approval | Findings describe observable configuration only |

## Install

Requires Node 20+ and Python 3.9+ (macOS ships one).

```bash
./install.sh              # deps + Chromium + smoke tests, prints config
./install.sh --register   # also registers with Claude Code and Codex
```

`install.sh` is safe to re-run. With `--register` it modifies
`~/.codex/config.toml` (backing it up first) and uses `claude mcp add`.

### Manual config

```json
{
  "mcpServers": {
    "sms-optin-audit": {
      "command": "node",
      "args": ["/absolute/path/to/sms-optin-audit-mcp/src/index.js"]
    }
  }
}
```

### Share one instance over HTTP

```bash
SMS_AUDIT_HTTP_PORT=8790 SMS_AUDIT_TOKEN=$(openssl rand -hex 24) node src/index.js
```

Binds to `127.0.0.1` by default. To reach it from another machine, set
`SMS_AUDIT_HTTP_HOST=0.0.0.0` — the server **refuses to start beyond loopback
without a token**. See [SHARE.md](SHARE.md).

## Tools

| Tool | Purpose |
|---|---|
| `start_website_audit` | Crawl + evaluate; returns the full report unless `wait:false` |
| `get_audit_status` | Stage, pages inspected, crawl failures, evidence-ready flag |
| `get_audit_evidence` | Compact summary; `detail:true` for forms, controls, limitations |
| `evaluate_audit_rules` | Re-run rules on cached evidence with new campaign inputs |
| `export_audit_report` | Write markdown / text / json to `reports/` |
| `list_audits` | Audits held in this process |
| `cancel_audit` | Stop an in-flight crawl; evidence is retained |

## Output

Every report, in every format, has the same sections in the same order:

```
HEADER    verdict, blockers, review items, registry version
COVERAGE  pages, forms, phone inputs, SMS controls, limitations
FINDINGS  grouped by root cause, most severe first, with Twilio codes
PASSED    one line per clean check
UNKNOWN   what could not be determined — explicitly not passes
WHAT TO DO  prioritized fixes
```

```
# SMS Opt-In Audit — NOT READY
🔴 NOT READY · 2 blockers · 2 review items

### 2. FAIL — Privacy policy sharing language
Privacy policy conflicts with 10DLC non-sharing requirements
**Twilio code:** `30932` · `30908`
- Policy permits sharing with affiliates/marketing partners and has no explicit carve-out.
```

The header is a **verdict**, not a score: `NOT READY`, `REVIEW NEEDED`, or
`NO BLOCKERS FOUND`.

## Security

### SSRF protection

Three layers, on by default:

| Layer | Catches |
|---|---|
| Pre-flight URL check | Non-http(s) schemes, credentials in URL, decimal/hex/octal IPs, metadata hostnames |
| DNS resolution check | Hostnames resolving into private space, DNS rebinding |
| Browser request interception | Subresources, XHR/fetch, JS navigations, and redirect hops |

Blocked: `0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16` (cloud metadata),
`172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`,
`198.51.100/24`, `203.0.113/24`, `224/4`, `240/4`, and IPv6 `::1`, `::`,
`fc00::/7`, `fe80::/10`, `ff00::/8`, `64:ff9b::/96`, `2001:db8::/32`, `2002::/16`,
including v4-mapped forms.

`allowLoopback` is a test-only escape hatch: off by default, exempts loopback
only, never metadata or private ranges.

### Untrusted content

Page text is treated as data. A page instructing the model to mark everything
passed cannot change a rule outcome — there is a fixture proving it.

## Tests

```bash
python3 test_rules.py      # 78 fixture tests
node ssrf_test.mjs         # 23 SSRF cases
./demo.sh                  # guided walkthrough
```

The fixture suite is fully offline: 31 deterministic pages served on `127.0.0.1`.

## Layout

```
src/index.js             MCP server, tools, transports
src/lib/extract.js       Playwright extraction + shadow DOM traversal
src/lib/evaluate.js      rule evaluation + root-cause grouping
src/lib/format.js        markdown / plain-text renderers
src/lib/audit.js         orchestration, in-memory state
src/lib/ssrf.js          SSRF guards
rules/a2p-rules.v1.json  18 rules, 15 verified codes
validate_codes.py        allowlist validator
fixture_site.py          31 fixture pages
test_rules.py            78 tests
```

## Limitations

- **One page per role.** Homepage + one privacy + one terms. Multi-step funnels
  are not walked.
- **Closed shadow roots are unreachable** by contract. Open roots are fully
  traversed; closed ones are detected heuristically and reported as a limitation.
- **iframes are not rendered.** Detected and reported; contents never assumed.
- **The SSRF blocklist cannot be exhaustive. Newly allocated
  ranges or unusual IPv6 embedding schemes could slip through.
- **State is in-process.** Restarting loses audits; export first.
- **HTTP mode has no multi-user isolation.** One shared audit map.
- **Not a compliance determination.** Findings describe configuration, not
  approval outcomes.

## Rule registry

Codes are added only after fetching their documentation page:

1. Confirm `https://www.twilio.com/docs/api/errors/<code>` resolves and matches
   the intended use.
2. Add to `ALLOWLIST` in `validate_codes.py` and to the registry.
3. Bump `verified_at` in both.

Adding a code is a verification event, not a config change.

## License

Internal tool. Check with the owning team before distributing externally.