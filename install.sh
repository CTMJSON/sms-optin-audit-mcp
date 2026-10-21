#!/usr/bin/env bash
# Install sms-optin-audit-mcp for the current user.
#
#   ./install.sh              install deps + browsers, print config snippets
#   ./install.sh --register   also register with Claude Code and Codex
#
# Safe to re-run. Does not modify files outside this directory except the
# agent config files named below, and only with --register.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REGISTER="${1:-}"
BOLD=$'\033[1m'; DIM=$'\033[2m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RED=$'\033[31m'; OFF=$'\033[0m'

say()  { printf '%s\n' "$*"; }
ok()   { printf '%s✔%s %s\n' "$GREEN" "$OFF" "$*"; }
warn() { printf '%s!%s %s\n' "$YELLOW" "$OFF" "$*"; }
die()  { printf '%s✘%s %s\n' "$RED" "$OFF" "$*" >&2; exit 1; }

say "${BOLD}sms-optin-audit-mcp installer${OFF}"
say "${DIM}$HERE${OFF}"
say ""

# ---- 1. prerequisites ------------------------------------------------------
say "Checking prerequisites…"
command -v node >/dev/null || die "node not found. Install Node 20+ (brew install node)."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "Node 20+ required (found $(node -v))."
ok "node $(node -v)"

command -v python3 >/dev/null || die "python3 not found. macOS should have it; try xcode-select --install."
ok "python3 $(python3 -V 2>&1 | awk '{print $2}')"

# ---- 2. dependencies -------------------------------------------------------
say ""
say "Installing dependencies…"
cd "$HERE"
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund >/dev/null 2>&1 || npm install --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi
ok "node modules installed"

# ---- 3. browsers -----------------------------------------------------------
say ""
say "Checking Playwright browser…"
BROWSER_OK=0
if [ -d "$HOME/Library/Caches/ms-playwright" ] && ls "$HOME/Library/Caches/ms-playwright" 2>/dev/null | grep -q '^chromium'; then
  BROWSER_OK=1
fi
if [ "$BROWSER_OK" -eq 1 ]; then
  ok "chromium present"
else
  warn "chromium not found; installing (one-time, ~150MB)"
  npx playwright install chromium
  ok "chromium installed"
fi

# ---- 4. smoke test ---------------------------------------------------------
say ""
say "Running smoke test…"
node ssrf_test.mjs >/dev/null 2>&1 && ok "SSRF guards (23 cases)" || die "SSRF tests failed"
python3 validate_codes.py registry rules/a2p-rules.v1.json >/dev/null 2>&1 \
  && ok "rule registry validates" || die "registry validation failed"

# ---- 5. optional registration ---------------------------------------------
if [ "$REGISTER" = "--register" ]; then
  say ""
  say "Registering with local agents…"

  if command -v claude >/dev/null 2>&1; then
    claude mcp remove sms-optin-audit >/dev/null 2>&1 || true
    claude mcp add sms-optin-audit -- node "$HERE/src/index.js" >/dev/null 2>&1 \
      && ok "Claude Code: registered" \
      || warn "Claude Code: registration failed, add manually (see below)"
  else
    warn "claude CLI not found; skipping Claude Code"
  fi

  CODEX_CFG="$HOME/.codex/config.toml"
  if [ -f "$CODEX_CFG" ]; then
    if grep -q '\[mcp_servers.smsOptinAudit\]' "$CODEX_CFG"; then
      ok "Codex: already registered"
    else
      cp "$CODEX_CFG" "$CODEX_CFG.bak.$(date +%s)"
      {
        printf '\n[mcp_servers.smsOptinAudit]\n'
        printf 'command = "node"\n'
        printf 'args = ["%s/src/index.js"]\n' "$HERE"
      } >> "$CODEX_CFG"
      ok "Codex: registered (backup written)"
    fi
  else
    warn "Codex config not found; skipping"
  fi
fi

# ---- 6. print config -------------------------------------------------------
say ""
say "${BOLD}Add to your MCP host${OFF}"
cat <<JSON

{
  "mcpServers": {
    "sms-optin-audit": {
      "command": "node",
      "args": ["$HERE/src/index.js"]
    }
  }
}

JSON

say "${BOLD}Try it${OFF}"
say "  cd $HERE && npm start        ${DIM}# starts on stdio${OFF}"
say ""
say "Then ask your agent:"
say "  \"Audit https://example.com/ for SMS opt-in readiness, brand Example Co.\""
say ""

if [ "$REGISTER" != "--register" ]; then
  say "${DIM}Re-run with --register to wire it into Claude Code and Codex automatically.${OFF}"
fi
ok "done"