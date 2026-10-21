/**
 * Report formatting.
 *
 * One canonical layout for every surface: chat markdown, plain text, HTML.
 * Sections are always in the same order and always present, even when empty,
 * so a reader learns the shape once and can scan any report.
 *
 *   HEADER   verdict, URL, timestamp
 *   COVERAGE what was actually inspected
 *   FINDINGS fail/warn, grouped by root cause, most severe first
 *   PASSED   what came back clean
 *   UNKNOWN  what could not be determined, and why
 *   NEXT     prioritized actions
 */

const DIV = "─".repeat(64);

/* ------------------------------------------------------------------ */
/* Terminology                                                         */
/* ------------------------------------------------------------------ */
const STATE_LABEL = {
  fail: "FAIL",
  warn: "WARN",
  pass: "PASS",
  unknown: "UNKNOWN",
  not_applicable: "N/A",
  info: "INFO",
  silent: "SILENT",
};

const ROOT_CAUSE_PLAIN = {
  "RC-OPTIN-CONTROL": "SMS consent control on the live site",
  "RC-POLICY-CONFLICT": "Privacy policy sharing language",
  "RC-TERMS-LIABILITY": "Terms: carrier non-liability clause",
  "RC-WEBSITE-CONTEXT": "Website context / brand identification",
  "RC-MESSAGE-FLOW": "Registration: message_flow field",
  "RC-SAMPLES": "Registration: description and sample messages",
  "RC-AUTH-2FA": "Authentication channel requirement",
};

function verdictOf(findings) {
  const fails = findings.filter((f) => f.state === "fail").length;
  const warns = findings.filter((f) => f.state === "warn").length;
  if (fails) return { word: "NOT READY", tone: "fail", fails, warns };
  if (warns) return { word: "REVIEW NEEDED", tone: "warn", fails, warns };
  return { word: "NO BLOCKERS FOUND", tone: "pass", fails, warns };
}

function counts(results) {
  const c = { pass: 0, fail: 0, warn: 0, unknown: 0, not_applicable: 0, info: 0, silent: 0 };
  for (const r of results) c[r.state] = (c[r.state] || 0) + 1;
  return c;
}

function fixFor(rootCause) {
  switch (rootCause) {
    case "RC-OPTIN-CONTROL":
      return [
        "Add one dedicated SMS consent checkbox, unchecked by default.",
        "Do not add the `required` attribute; users must submit without opting in.",
        "Keep SMS consent separate from Terms/Privacy acceptance and from email/voice.",
        "Put all four disclosures directly in the label: message type, frequency, \"message and data rates may apply\", and \"Reply STOP\".",
      ];
    case "RC-POLICY-CONFLICT":
      return [
        'Add, near the top of the policy: "Notwithstanding any other provision of this Privacy Policy, no mobile information or SMS opt-in data will be shared with third parties or affiliates for marketing or promotional purposes."',
        "Revise or scope any general clause that permits sharing with advertisers, marketing partners, or affiliated companies.",
        "State message frequency and include the \"message and data rates may apply\" line.",
      ];
    case "RC-TERMS-LIABILITY":
      return ['Add: "Carriers are not liable for delayed or undelivered messages."'];
    case "RC-WEBSITE-CONTEXT":
      return ["Submit the main business site, not a standalone form or funnel page."];
    case "RC-MESSAGE-FLOW":
      return ["Rewrite message_flow to name every opt-in path and link both the privacy policy and terms."];
    case "RC-SAMPLES":
      return [
        "Provide at least two sample messages that name the brand and include STOP.",
        "Wrap template variables in [brackets].",
        "Make samples match the declared use case.",
      ];
    case "RC-AUTH-2FA":
      return ["Offer at least one non-SMS delivery channel (email link, voice fallback, or push)."];
    default:
      return [];
  }
}

/* ------------------------------------------------------------------ */
/* Markdown (chat + HTML source)                                       */
/* ------------------------------------------------------------------ */
export function toMarkdown(report) {
  const { audit, coverage, findings, results, campaign } = report;
  const v = verdictOf(findings);
  const c = counts(results);
  const L = [];

  const icon = v.tone === "fail" ? "🔴" : v.tone === "warn" ? "🟠" : "🟢";
  L.push(`# SMS Opt-In Audit — ${v.word}`);
  L.push("");
  L.push(`**${icon} ${v.word}** · ${v.fails} blocker${v.fails === 1 ? "" : "s"} · ${v.warns} review item${v.warns === 1 ? "" : "s"}`);
  L.push("");
  L.push(`| | |`);
  L.push(`|---|---|`);
  L.push(`| **URL** | ${audit.audited_url} |`);
  L.push(`| **Brand** | ${campaign.brand_name || "—"} |`);
  L.push(`| **Use case** | ${campaign.usecase || "—"} |`);
  L.push(`| **Audited** | ${audit.finished_at || audit.started_at} |`);
  L.push(`| **Registry** | v${report.registry_version} (verified ${report.registry_verified_at}) |`);
  L.push("");

  // COVERAGE
  L.push("## Coverage");
  L.push("");
  L.push("| Page | HTTP | Forms | Phone inputs | SMS controls |");
  L.push("|---|---|---|---|---|");
  for (const p of coverage.pages) {
    L.push(
      `| ${p.url} | ${p.http_status ?? "—"} | ${p.form_count} | ${p.phone_inputs} | ${p.sms_checkboxes} |`,
    );
  }
  L.push("");
  L.push(
    `**Checks:** ${c.pass} passed · ${c.fail + c.warn} findings · ${c.unknown} unknown · ${c.not_applicable} not applicable`,
  );
  if (coverage.limitations.length) {
    L.push("");
    L.push("**Limitations**");
    for (const lim of coverage.limitations) L.push(`- ${lim}`);
  }
  L.push("");

  // FINDINGS
  L.push("## Findings");
  L.push("");
  if (!findings.length) {
    L.push("_No blocking findings._");
    L.push("");
  } else {
    findings.forEach((f, i) => {
      const badge = STATE_LABEL[f.state];
      const codes = f.codes.length ? f.codes.map((x) => `\`${x}\``).join(" · ") : "no external code";
      L.push(`### ${i + 1}. ${badge} — ${ROOT_CAUSE_PLAIN[f.root_cause] || f.root_cause}`);
      L.push("");
      L.push(f.heading || f.label);
      L.push("");
      L.push(`**Twilio code:** ${codes}`);
      L.push("");
      for (const d of [...new Set(f.details)]) L.push(`- ${d}`);
      for (const ref of f.evidence_refs) {
        if (ref.url) L.push(`  - Evidence: ${ref.url}${ref.evidence_id ? ` (\`${ref.evidence_id}\`)` : ""}`);
      }
      L.push("");
    });
  }

  // PASSED
  const passed = results.filter((r) => r.state === "pass");
  if (passed.length) {
    L.push("## Passed");
    L.push("");
    L.push("| Check | Result |");
    L.push("|---|---|");
    for (const p of passed) {
      L.push(`| ${p.rule_id.replace(/^R-/, "")} ${p.title} | ✅ ${p.detail} |`);
    }
    L.push("");
  }

  // UNKNOWN
  const unknown = results.filter((r) => r.state === "unknown");
  if (unknown.length) {
    L.push("## Unknown — needs your input");
    L.push("");
    L.push("These are **not** passes. Nothing was concluded.");
    L.push("");
    for (const u of unknown) {
      L.push(`- **${u.rule_id.replace(/^R-/, "")}** ${u.title} — ${u.detail}`);
    }
    L.push("");
  }

  // NEXT
  const fixes = [];
  for (const f of findings) {
    for (const s of fixFor(f.root_cause)) if (!fixes.includes(s)) fixes.push(s);
  }
  if (fixes.length) {
    L.push("## What to do");
    L.push("");
    fixes.forEach((s, i) => L.push(`${i + 1}. ${s}`));
    L.push("");
  }

  L.push("---");
  L.push("");
  L.push(
    `_Findings are grouped by root cause: several Twilio codes can describe one gap, and fixing that gap clears all of them. Unknown items are never counted as passes. No carrier approval is guaranteed._`,
  );
  return L.join("\n");
}

/* ------------------------------------------------------------------ */
/* Plain text (terminal / email)                                       */
/* ------------------------------------------------------------------ */
export function toPlainText(report) {
  const { audit, coverage, findings, results } = report;
  const v = verdictOf(findings);
  const c = counts(results);
  const L = [];

  L.push(DIV);
  L.push(`SMS OPT-IN AUDIT — ${v.word}`);
  L.push(DIV);
  L.push(`URL        ${audit.audited_url}`);
  L.push(`Brand      ${report.campaign.brand_name || "—"}`);
  L.push(`Audited    ${audit.finished_at || audit.started_at}`);
  L.push(`Registry   v${report.registry_version}`);
  L.push("");
  L.push(`CHECKS     ${c.pass} passed  ${c.fail + c.warn} findings  ${c.unknown} unknown  ${c.not_applicable} n/a`);
  L.push("");
  L.push("COVERAGE");
  for (const p of coverage.pages) {
    L.push(`  ${String(p.http_status ?? "—").padEnd(4)} ${p.url}`);
    L.push(`       ${p.form_count} form(s), ${p.phone_inputs} phone input(s), ${p.sms_checkboxes} SMS control(s)`);
  }
  L.push("");

  if (!findings.length) {
    L.push("FINDINGS   none");
    L.push("");
  } else {
    L.push("FINDINGS");
    findings.forEach((f, i) => {
      L.push("");
      L.push(`  ${i + 1}. [${STATE_LABEL[f.state]}] ${f.heading || ROOT_CAUSE_PLAIN[f.root_cause] || f.root_cause}`);
      L.push(`     codes: ${f.codes.length ? f.codes.join(", ") : "none (local finding)"}`);
      for (const d of [...new Set(f.details)]) L.push(`     - ${d}`);
    });
    L.push("");
  }

  const failed = results.filter((r) => r.state === "fail" || r.state === "warn").length;
  if (failed && findings.length) {
    const seen = new Set();
    L.push("WHAT TO DO");
    let n = 1;
    for (const f of findings) {
      for (const s of fixFor(f.root_cause)) {
        if (seen.has(s)) continue;
        seen.add(s);
        L.push(`  ${n++}. ${s}`);
      }
    }
    L.push("");
  }

  const unknown = results.filter((r) => r.state === "unknown");
  if (unknown.length) {
    L.push("UNKNOWN (not passes)");
    for (const u of unknown) L.push(`  - ${u.rule_id.replace(/^R-/, "")}: ${u.detail}`);
    L.push("");
  }

  L.push(DIV);
  return L.join("\n");
}