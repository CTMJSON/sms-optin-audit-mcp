#!/usr/bin/env node
/**
 * SMS Opt-In Audit MCP server.
 *
 * Tools:
 *   start_website_audit   crawl a URL and evaluate A2P 10DLC / Toll-Free opt-in readiness
 *   get_audit_status      progress, pages inspected, crawl failures
 *   get_audit_evidence    compact summary by default, detailed on request
 *   evaluate_audit_rules  re-run rules against cached evidence
 *   export_audit_report   markdown / text / json, written to reports/
 *   list_audits           recent audits in this process
 *   cancel_audit          stop an in-flight crawl
 *
 * Transport: stdio by default; set SMS_AUDIT_HTTP_PORT for Streamable HTTP,
 * which binds to 127.0.0.1 and requires SMS_AUDIT_TOKEN beyond loopback.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { writeFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAudit,
  getAudit,
  listAudits,
  cancelAudit,
  runAudit,
  statusOf,
  renderReport,
} from "./lib/audit.js";
import { evaluate, loadRegistry } from "./lib/evaluate.js";
import { toMarkdown } from "./lib/format.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORTS_DIR = join(HERE, "..", "reports");

const server = new McpServer({ name: "sms-optin-audit", version: "0.1.0" });

function text(value) {
  return {
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
  };
}

function fail(message) {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/* ------------------------------------------------------------------ */
/* start_website_audit                                                 */
/* ------------------------------------------------------------------ */
const startSchema = {
  url: z.string().url().describe("Page to audit, usually the homepage or the page containing the opt-in form."),
  brand_name: z.string().optional().describe("Registered brand name, used for the brand-identification check."),
  usecase: z
    .string()
    .optional()
    .describe("Campaign use case, e.g. MARKETING, ACCOUNT_NOTIFICATION. Affects whether authentication rules apply."),
  description: z.string().optional().describe("The campaign description as it will be registered."),
  sample_messages: z.array(z.string()).optional().describe("Sample messages as they will be registered."),
  message_flow: z.string().optional().describe("The message_flow field as it will be registered."),
  privacy_policy_url: z.string().url().optional().describe("Privacy policy URL. Found from the page if omitted."),
  terms_url: z.string().url().optional().describe("Terms of service URL. Found from the page if omitted."),
  claims_website_optin: z
    .boolean()
    .optional()
    .describe("Whether the campaign claims website opt-in. Defaults to true."),
  bare_entry_url: z
    .boolean()
    .optional()
    .describe("True if this URL is a standalone form/funnel rather than a business site, enabling the 30920 check."),
  timeout_ms: z.number().int().positive().optional().describe("Per-page render timeout. Default 30000."),
  wait: z.boolean().optional().describe("Block until the audit finishes and return the report. Default true."),
};

server.tool(
  "start_website_audit",
  "Crawl a website and evaluate A2P 10DLC / Toll-Free SMS opt-in readiness. Returns a grouped, readable report.",
  startSchema,
  async (args) => {
    try {
      const record = createAudit({
        ...args,
        timeout_ms: args.timeout_ms ?? 30000,
        claims_website_optin: args.claims_website_optin ?? true,
      });

      if (args.wait === false) {
        runAudit(record);
        return text({
          audit_id: record.id,
          status: "running",
          note: "Poll get_audit_status, then export_audit_report.",
        });
      }

      await runAudit(record);
      if (record.status === "failed") return fail(`Audit failed: ${record.error}`);
      return text(toMarkdown(record.report));
    } catch (err) {
      return fail(`start_website_audit error: ${err?.message || err}`);
    }
  },
);

/* ------------------------------------------------------------------ */
/* get_audit_status                                                    */
/* ------------------------------------------------------------------ */
server.tool(
  "get_audit_status",
  "Progress for an audit: stage, pages inspected, crawl failures, whether evidence is ready.",
  { audit_id: z.string().describe("Audit id returned by start_website_audit.") },
  async ({ audit_id }) => {
    const rec = getAudit(audit_id);
    if (!rec) return fail(`No audit with id ${audit_id}.`);
    return text(statusOf(rec));
  },
);

/* ------------------------------------------------------------------ */
/* get_audit_evidence                                                  */
/* ------------------------------------------------------------------ */
server.tool(
  "get_audit_evidence",
  "Evidence captured during an audit. Compact summary by default; set detail=true for per-form and per-control data.",
  {
    audit_id: z.string(),
    page: z.enum(["home", "privacy", "terms"]).optional().describe("Limit to one page role."),
    detail: z.boolean().optional().describe("Return full form and checkbox records. Default false."),
  },
  async ({ audit_id, page, detail }) => {
    const rec = getAudit(audit_id);
    if (!rec) return fail(`No audit with id ${audit_id}.`);
    const pages = page ? rec.evidence.filter((e) => e.role === page) : rec.evidence;

    if (!detail) {
      return text(
        pages.map((e) => ({
          role: e.role,
          url: e.final_url || e.url,
          http_status: e.http_status,
          title: e.title,
          word_count: e.word_count,
          forms: (e.forms || []).filter((f) => f.control_count > 0).length,
          phone_inputs: (e.tel_inputs || []).filter((t) => t.visible).length,
          sms_checkboxes: (e.checkboxes || []).filter((c) => c.visible && /sms|text message/i.test(c.label)).length,
          limitations: (e.access_limitations || []).map((l) => l.detail),
        })),
      );
    }

    return text(
      pages.map((e) => ({
        role: e.role,
        url: e.final_url || e.url,
        http_status: e.http_status,
        title: e.title,
        word_count: e.word_count,
        fetched_at: e.fetched_at,
        forms: e.forms,
        checkboxes: e.checkboxes,
        tel_inputs: e.tel_inputs,
        iframes: e.iframes,
        policy_links: e.policy_links,
        access_limitations: e.access_limitations,
        body_text_excerpt: (e.body_text || "").slice(0, 1500),
      })),
    );
  },
);

/* ------------------------------------------------------------------ */
/* evaluate_audit_rules                                                */
/* ------------------------------------------------------------------ */
server.tool(
  "evaluate_audit_rules",
  "Run the rule registry against already-captured evidence. Use to re-check with different campaign inputs without recrawling.",
  {
    audit_id: z.string(),
    description: z.string().optional(),
    sample_messages: z.array(z.string()).optional(),
    message_flow: z.string().optional(),
    usecase: z.string().optional(),
  },
  async ({ audit_id, ...overrides }) => {
    const rec = getAudit(audit_id);
    if (!rec) return fail(`No audit with id ${audit_id}.`);
    if (!rec.evidence.length) return fail("No evidence captured yet.");

    const registry = loadRegistry();
    const campaign = {
      ...rec.input,
      ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)),
    };
    const { results, findings } = evaluate(rec.evidence, campaign, registry);

    const c = results.reduce((a, r) => ((a[r.state] = (a[r.state] || 0) + 1), a), {});
    return text({
      registry_version: registry.registry_version,
      registry_verified_at: registry.verified_at,
      counts: c,
      findings: findings.map((f) => ({
        root_cause: f.root_cause,
        label: f.label,
        state: f.state,
        codes: f.codes,
        details: [...new Set(f.details)],
      })),
      results: results.map((r) => ({
        rule_id: r.rule_id,
        code: r.external_code,
        state: r.state,
        detail: r.detail,
      })),
      note: "unknown is never counted as pass.",
    });
  },
);

/* ------------------------------------------------------------------ */
/* export_audit_report                                                 */
/* ------------------------------------------------------------------ */
server.tool(
  "export_audit_report",
  "Write the audit report to disk. Returns the saved path and the rendered content.",
  {
    audit_id: z.string(),
    format: z.enum(["markdown", "text", "json"]).optional().describe("Default markdown."),
    filename: z.string().optional().describe("Override the generated filename."),
  },
  async ({ audit_id, format, filename }) => {
    const rec = getAudit(audit_id);
    if (!rec) return fail(`No audit with id ${audit_id}.`);
    if (!rec.report) return fail(`Audit ${audit_id} has no report yet (status: ${rec.status}).`);

    const fmt = format || "markdown";
    const ext = fmt === "json" ? "json" : fmt === "text" ? "txt" : "md";
    const name = filename || `sms-audit-${audit_id}.${ext}`;
    const outPath = join(REPORTS_DIR, name);

    try {
      mkdirSync(REPORTS_DIR, { recursive: true });
      const body = renderReport(rec, fmt);
      writeFileSync(outPath, typeof body === "string" ? body : JSON.stringify(body, null, 2), "utf8");
      return text({
        saved_to: outPath,
        format: fmt,
        bytes: typeof body === "string" ? Buffer.byteLength(body) : Buffer.byteLength(JSON.stringify(body)),
        preview: typeof body === "string" ? body.slice(0, 2000) : undefined,
      });
    } catch (err) {
      return fail(`export failed: ${err?.message || err}`);
    }
  },
);

/* ------------------------------------------------------------------ */
/* list_audits / cancel_audit                                          */
/* ------------------------------------------------------------------ */
server.tool("list_audits", "Recent audits held in this server process.", {}, async () => text(listAudits()));

server.tool(
  "cancel_audit",
  "Stop an in-flight audit. Completed evidence is retained.",
  { audit_id: z.string() },
  async ({ audit_id }) => text(cancelAudit(audit_id)),
);

/* ------------------------------------------------------------------ */
/* Transport                                                           */
/* ------------------------------------------------------------------ */
const port = process.env.SMS_AUDIT_HTTP_PORT;
if (port) {
  const { StreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/streamableHttp.js"
  );
  const { createServer } = await import("node:http");
  const host = process.env.SMS_AUDIT_HTTP_HOST || "127.0.0.1";
  const token = process.env.SMS_AUDIT_TOKEN;
  const beyondLoopback = !["127.0.0.1", "localhost", "::1"].includes(host);

  if (beyondLoopback && !token) {
    console.error("Refusing to bind beyond loopback without SMS_AUDIT_TOKEN.");
    process.exit(1);
  }

  // One shared transport with session management. A transport per request
  // breaks the initialize -> listTools -> callTool handshake.
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
  });
  await server.connect(transport);

  createServer(async (req, res) => {
    if (token && req.headers["authorization"] !== `Bearer ${token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    try {
      await transport.handleRequest(req, res);
    } catch (err) {
      console.error("request error:", err?.message || err);
      if (!res.headersSent) res.writeHead(500).end("internal error");
    }
  }).listen(Number(port), host, () => {
    console.error(`sms-optin-audit listening on http://${host}:${port}`);
  });
} else {
  await server.connect(new StdioServerTransport());
  console.error("sms-optin-audit ready on stdio");
}