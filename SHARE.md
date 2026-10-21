# Share this with a teammate

Three ways, depending on what the other person needs.

---

## Option A — They clone and install (best for anyone on macOS/Linux)

```bash
git clone <repo> sms-optin-audit-mcp        # or: unzip the tarball
cd sms-optin-audit-mcp
./install.sh --register
```

`install.sh` checks Node 20+, installs dependencies, downloads Chromium once
(~150 MB), runs the SSRF suite and registry validator as a smoke test, then
registers the server with Claude Code and Codex if their CLIs are present.

Requirements: Node 20+, Python 3.9+ (stdlib only; macOS ships it).
Nothing else. No API keys, no accounts, no network at runtime except the site
being audited.

---

## Option B — No install, run from your machine over HTTP

Use this if they can't clone anything, or you want eleven people to use one
instance.

**On your machine:**

```bash
SMS_AUDIT_HTTP_PORT=8790 SMS_AUDIT_TOKEN=$(openssl rand -hex 24) node src/index.js
```

Print the token so you can hand it over:

```bash
echo $SMS_AUDIT_TOKEN
```

By default this binds to `127.0.0.1`, which only you can reach. To let a
teammate on your LAN reach it, bind wider — **the token becomes mandatory and
the server refuses to start without it**:

```bash
SMS_AUDIT_HTTP_PORT=8790 \
SMS_AUDIT_HTTP_HOST=0.0.0.0 \
SMS_AUDIT_TOKEN=<the-token> \
node src/index.js
```

**On their machine**, add to their agent config:

```json
{
  "mcpServers": {
    "sms-optin-audit": {
      "type": "http",
      "url": "http://<your-lan-ip>:8790",
      "headers": { "Authorization": "Bearer <the-token>" }
    }
  }
}
```

Find your LAN IP with `ipconfig getifaddr en0`.

**Do not** use this across the public internet as-is. If you must, put it behind
a reverse proxy with TLS, or use a tunnel (`cloudflared tunnel`, `tailscale
serve`). A laptop's `localhost` is not reachable by anyone else — that is the
most common reason a shared MCP server "doesn't work."

---

## Option C — Independent copies (best for a team that will modify rules)

Each person keeps their own checkout. Good when people disagree about rules or
want to audit offline.

```bash
./install.sh
```

No shared state, no network between machines. Rule changes are made locally in
`rules/a2p-rules.v1.json` and validated with:

```bash
python3 validate_codes.py registry rules/a2p-rules.v1.json
```

If you want those changes shared, commit the registry and bump
`registry_version`. Everyone re-runs `./install.sh` to pick it up.

---

## Which one?

| Situation | Use |
|---|---|
| One or two people, comfortable in a terminal | **A** |
| Non-technical teammates, or demoing from your laptop | **B** |
| People who will edit rules or audit offline | **C** |
| Anything exposed beyond a trusted network | **B + TLS proxy** |

---

## What to tell them up front

The tool reports **what it observed**, not an approval prediction. Three things
it deliberately will not do:

1. **Report five errors when there is one problem.** Codes 30924, 30925, 30931,
   30923, and 30556 all describe a missing or unusable consent control. The
   report collapses them into one finding with all codes listed.
2. **Count "unknown" as "passed."** Unretrieved pages, truncated text, and
   unreachable iframes are counted separately.
3. **Describe a fix as if it were already live.** The validator rejects that.

Anyone who expects a compliance score will be surprised. The header shows a
verdict — `NOT READY`, `REVIEW NEEDED`, or `NO BLOCKERS FOUND` — plus coverage
and unknowns.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Executable doesn't exist at …/chrome-headless-shell` | Playwright browser version mismatch | `npx playwright install chromium`, and check `playwright` is pinned to the version matching the installed browsers |
| `Cannot find package '@modelcontextprotocol/sdk'` | Running the client script from outside the project | Run from the project directory, or pass absolute paths |
| Audit returns every page as `unknown` with `net::ERR_CONNECTION_REFUSED` | Local fixture server died, or the URL is genuinely unreachable | Re-run `./demo.sh`; for real sites check the URL in a browser |
| `Blocked destination 127.0.0.1` when auditing a local test site | SSRF guard doing its job | Pass `allow_loopback: true` **only** for fixtures |
| Consent control not found on a component-heavy site | Closed shadow root, unreachable by design | Check the coverage limitations section — it will say so |
| Teammate can't connect over HTTP | Server bound to loopback only | Set `SMS_AUDIT_HTTP_HOST=0.0.0.0` and a token |

---

## Verifying their install works

```bash
./install.sh                                  # smoke tests run automatically
python3 test_rules.py                         # 78 tests
node ssrf_test.mjs                            # 23 SSRF cases
./demo.sh                                     # full walkthrough
```

A healthy install ends with `78 passed, 0 failed` and `23 passed, 0 failed`.