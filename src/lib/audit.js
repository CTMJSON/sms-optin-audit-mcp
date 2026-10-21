/**
 * Audit orchestration: crawl -> evaluate -> report, with in-memory state so a
 * host can ask follow-up questions without recrawling.
 */
import { randomUUID } from "node:crypto";
import { extractPage } from "./extract.js";
import { evaluate, loadRegistry } from "./evaluate.js";
import { toMarkdown, toPlainText } from "./format.js";

const AUDITS = new Map();
const MAX_KEPT = 25;

export function createAudit(input) {
  const id = randomUUID().slice(0, 8);
  const record = {
    id,
    status: "queued",
    stage: "queued",
    started_at: new Date().toISOString(),
    finished_at: null,
    input,
    evidence: [],
    failures: [],
    report: null,
    error: null,
    cancel: false,
  };
  AUDITS.set(id, record);
  if (AUDITS.size > MAX_KEPT) {
    const oldest = [...AUDITS.keys()][0];
    if (oldest !== id) AUDITS.delete(oldest);
  }
  return record;
}

export function getAudit(id) {
  return AUDITS.get(id) || null;
}

export function listAudits() {
  return [...AUDITS.values()].map((a) => ({
    id: a.id,
    status: a.status,
    url: a.input.url,
    started_at: a.started_at,
  }));
}

export function cancelAudit(id) {
  const a = AUDITS.get(id);
  if (!a) return { ok: false, reason: "not found" };
  if (["complete", "failed", "cancelled"].includes(a.status)) {
    return { ok: false, reason: `already ${a.status}` };
  }
  a.cancel = true;
  a.status = "cancelled";
  return { ok: true, id };
}

export function statusOf(record) {
  return {
    audit_id: record.id,
    status: record.status,
    stage: record.stage,
    pages_inspected: record.evidence.length,
    pages_planned: record.plan?.length ?? 0,
    crawl_failures: record.failures,
    evidence_ready: Boolean(record.evidence.length),
    started_at: record.started_at,
    finished_at: record.finished_at,
    error: record.error,
  };
}

/** Build the page plan: homepage first, then policy pages. */
async function planPages(input) {
  const plan = [{ role: "home", url: input.url }];
  if (input.privacy_policy_url) plan.push({ role: "privacy", url: input.privacy_policy_url });
  if (input.terms_url) plan.push({ role: "terms", url: input.terms_url });
  return plan;
}

export async function runAudit(record) {
  const { input } = record;
  try {
    record.status = "running";
    record.stage = "planning";
    record.plan = await planPages(input);

    for (const step of record.plan) {
      if (record.cancel) {
        record.status = "cancelled";
        return record;
      }
      record.stage = `fetching ${step.role}`;
      const ev = await extractPage(step.url, {
        timeoutMs: input.timeout_ms,
        allowLoopback: input.allow_loopback === true, // test fixtures only
      });
      ev.role = step.role;
      if (ev.error) {
        record.failures.push({ url: step.url, role: step.role, error: ev.error });
      }
      record.evidence.push(ev);
    }

    record.stage = "evaluating";
    const registry = loadRegistry();
    const { results, findings } = evaluate(record.evidence, {
      url: input.url,
      brand_name: input.brand_name,
      usecase: input.usecase,
      description: input.description,
      sample_messages: input.sample_messages,
      message_flow: input.message_flow,
      claims_website_optin: input.claims_website_optin,
      bare_entry_url: input.bare_entry_url,
    }, registry);

    const coverage = {
      pages: record.evidence.map((e) => ({
        url: e.final_url || e.url,
        role: e.role,
        http_status: e.http_status,
        form_count: (e.forms || []).filter((f) => f.control_count > 0).length,
        phone_inputs: (e.tel_inputs || []).filter((t) => t.visible).length,
        sms_checkboxes: (e.checkboxes || []).filter((c) => c.visible && /sms|text message/i.test(c.label)).length,
      })),
      limitations: record.evidence.flatMap((e) =>
        (e.access_limitations || []).map((l) => `${e.final_url || e.url}: ${l.detail}`),
      ),
      crawl_failures: record.failures,
    };

    record.report = {
      audit: {
        audit_id: record.id,
        audited_url: input.url,
        started_at: record.started_at,
        finished_at: new Date().toISOString(),
      },
      campaign: {
        brand_name: input.brand_name || null,
        usecase: input.usecase || null,
      },
      registry_version: registry.registry_version,
      registry_verified_at: registry.verified_at,
      coverage,
      results,
      findings,
    };
    record.stage = "complete";
    record.status = "complete";
    record.finished_at = new Date().toISOString();
  } catch (err) {
    record.status = "failed";
    record.error = String(err?.stack || err);
    record.finished_at = new Date().toISOString();
  }
  return record;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */
export function renderReport(record, format = "markdown") {
  if (!record.report) return null;
  if (format === "json") return record.report;
  return format === "text" ? toPlainText(record.report) : toMarkdown(record.report);
}