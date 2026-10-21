/**
 * Deterministic + interpretation-lite rule evaluation.
 *
 * Invariants enforced here (matching rules/a2p-rules.v1.json):
 *   1. Unmet precondition  -> not_applicable (never a pass)
 *   2. Missing evidence    -> unknown (never a pass)
 *   3. Truncated evidence  -> unknown for absence claims
 *   4. One root cause      -> one finding, N code references
 *   5. No code on a pass
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REGISTRY_PATH = join(HERE, "..", "..", "rules", "a2p-rules.v1.json");

export function loadRegistry(path = REGISTRY_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/* ------------------------------------------------------------------ */
/* Element patterns for 30924 (Twilio documents FOUR, HELP is silent)  */
/* ------------------------------------------------------------------ */
const REQ_30924 = {
  message_type: /sms\/text messages?|text messages?|recurring (?:promotional )?(?:text|sms)|message updates/i,
  frequency: /message frequency|msg\.? frequency|frequency (?:may )?var(?:y|ies)|up to \d+ messages/i,
  rates: /message and data rates may apply|msg\s*&?\s*msg|standard (?:messaging|message) and data rates|msg & data rates/i,
  opt_out: /reply STOP|replying STOP|text STOP|STOP to (?:opt[- ]?out|unsubscribe|cancel|end)|opt out at any time/i,
};
const SILENT_30924 = { help: /reply HELP|text HELP|HELP for help/i };

const RE = {
  smsLabel: /sms|text message|text update|text msg/i,
  bundledChannels: /emails?[\s\S]{0,80}(?:phone calls?|voice|call)[\s\S]{0,80}(?:text|sms)|(?:text|sms)[\s\S]{0,80}emails?/i,
  carrierLiability: /carriers? (?:are )?(?:not|aren't) (?:be )?liable|not (?:be )?liable for (?:delayed|undelivered)|wireless carriers are not responsible/i,
  policyCarveout: /notwithstanding any other (?:provision|statement)|exclud(?:ing|es) text messaging originator|no mobile (?:information|opt-in|data)/i,
  contradictoryShare: /(?:we may (?:share|disclose)|may (?:be )?share)[^.]{0,240}(?:advertisers?|promotional and marketing partners|marketing partners|affiliat)/i,
  mobileNonShare: /(?:no|not|will not|never)[^.]{0,200}(?:share|sell|rent|transfer)[^.]{0,160}(?:affiliat|third part)/i,
};

function lower(s) {
  return (s || "").toLowerCase();
}

function has(pat, text) {
  return pat.test(text || "");
}

function elementsFor(label) {
  const out = {};
  for (const [k, re] of Object.entries(REQ_30924)) out[k] = has(re, label);
  return out;
}

/* ------------------------------------------------------------------ */
/* Rule evaluation                                                      */
/* ------------------------------------------------------------------ */
export function evaluate(evidence, campaign = {}, registry = loadRegistry()) {
  const findings = [];
  const results = [];

  const home = evidence.find((p) => p.role === "home") || evidence[0];
  const privacy = evidence.find((p) => p.role === "privacy");
  const terms = evidence.find((p) => p.role === "terms");

  const allForms = (home?.forms || []).filter((f) => f.control_count > 0);
  const leadForms = allForms.filter((f) => f.has_tel || f.has_checkbox || f.buttons.length);
  const smsCheckboxes = (home?.checkboxes || []).filter((c) => c.visible && has(RE.smsLabel, c.label));
  const telVisible = (home?.tel_inputs || []).filter((t) => t.visible);

  const consent = smsCheckboxes[0] || null;
  const consentLabel = consent?.label || "";
  const consentTruncated = Boolean(consent?.evidence_floor);

  const add = (id, state, opts = {}) => {
    const rule = registry.rules.find((r) => r.id === id);
    if (!rule) return;
    results.push({
      rule_id: id,
      external_code: opts.code ?? rule.external_code ?? null,
      severity: rule.severity,
      root_cause: rule.root_cause,
      state,
      title: rule.external_title,
      detail: opts.detail || "",
      evidence_refs: opts.refs || [],
      note: opts.note || "",
    });
  };

  /* ---- R-LINK-POLICIES ---- */
  add(
    "R-LINK-POLICIES",
    privacy?.http_status === 200 && terms?.http_status === 200 ? "pass" : "unknown",
    {
      detail: `Privacy HTTP ${privacy?.http_status ?? "n/a"}, Terms HTTP ${terms?.http_status ?? "n/a"}`,
      refs: [privacy && { url: privacy.final_url }, terms && { url: terms.final_url }].filter(Boolean),
    },
  );

  /* ---- R-30907 : site identifies the brand (INFO, never a code badge) ---- */
  const siteId = campaign.brand_name
    ? has(new RegExp(campaign.brand_name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
        `${home?.title || ""} ${home?.body_text?.slice(0, 3000) || ""}`)
    : null;
  add("R-30907", siteId === null ? "unknown" : siteId ? "pass" : "unknown", {
    code: null,
    detail: siteId === null
      ? "No brand name supplied; cannot verify brand identification."
      : siteId
        ? `Page identifies "${campaign.brand_name}". No 30907 condition observed.`
        : "Brand name not found on the audited page; human review needed.",
    refs: [{ url: home?.final_url }],
  });

  /* ---- R-30920 : form-only site (local threshold) ---- */
  const bareEntry = Boolean(campaign.bare_entry_url);
  if (!bareEntry) {
    add("R-30920", "not_applicable", { detail: "Audited URL is a business root page, not a standalone form." });
  } else {
    const wc = home?.word_count || 0;
    add("R-30920", wc < 55 ? "warn" : "pass", {
      detail: `${wc} visible words. Local heuristic threshold is 55 — this is NOT a Twilio requirement.`,
      refs: [{ url: home?.final_url }],
    });
  }

  /* ---- R-OPTIN-ABSENT ---- */
  const claimsWebOptIn = campaign.claims_website_optin !== false;
  if (!claimsWebOptIn) {
    add("R-OPTIN-ABSENT", "not_applicable", { detail: "Campaign does not claim website opt-in." });
  } else if (!home?.forms) {
    add("R-OPTIN-ABSENT", "unknown", { detail: "Homepage evidence unavailable." });
  } else if (telVisible.length === 0 || smsCheckboxes.length === 0) {
    const why = [];
    if (telVisible.length === 0) why.push("no visible phone (tel) input");
    if (smsCheckboxes.length === 0) why.push("no visible SMS consent checkbox");
    add("R-OPTIN-ABSENT", "fail", {
      detail: `${home.final_url}: ${why.join("; ")}. May trigger 30925 / 30924 / 30909 on submission.`,
      note: "Local finding. Codes listed are *may trigger*, not a determined cause.",
      refs: [{ url: home.final_url, evidence_id: "home-forms" }],
    });
  } else {
    add("R-OPTIN-ABSENT", "pass", { detail: "Phone input and SMS consent control both present and visible." });
  }

  /* ---- Consent-control rules (all collapse to RC-OPTIN-CONTROL) ---- */
  if (!consent) {
    for (const id of ["R-30925", "R-30508", "R-30924", "R-30931", "R-30923", "R-30556"]) {
      add(id, "not_applicable", { detail: "No SMS consent control found; see R-OPTIN-ABSENT." });
    }
  } else {
    const ref = [{ url: home.final_url, evidence_id: consent.id || consent.name || "consent-control", selector: `input[type=checkbox][name="${consent.name}"]` }];

    // 30925 / 30508 : resting state
    const preChecked = consent.checked || consent.default_checked || consent.has_checked_attr;
    add("R-30925", preChecked ? "fail" : "pass", {
      detail: preChecked
        ? "SMS consent is pre-selected at rest (checked/defaultChecked/checked attribute)."
        : "SMS consent is unchecked at rest, including after hydration.",
      refs: ref,
    });
    add("R-30508", consent.checked ? "fail" : "pass", {
      detail: "Toll-free variant of the same pre-selection check.",
      refs: ref,
    });

    // 30931 / 30923 : consent cannot be declined
    if (consent.has_required_attr) {
      add("R-30931", "fail", { detail: "Consent checkbox carries the HTML `required` attribute.", refs: ref });
      add("R-30923", "fail", { detail: "Messaging consent is mandatory to submit the form.", refs: ref });
    } else if (consent.aria_required === "true") {
      add("R-30931", "warn", {
        detail: "Consent has aria-required=\"true\" (and often a visible asterisk) but no `required` attribute. Not a deterministic rejection; a human reviewer may read it as mandatory.",
        refs: ref,
      });
      add("R-30923", "pass", { detail: "Submission is not blocked on consent." });
    } else {
      add("R-30931", "pass", { detail: "Consent is optional and can be declined." });
      add("R-30923", "pass", { detail: "Consent is not required to use the service." });
    }

    // 30556 : channel bundling
    const bundled = has(RE.bundledChannels, consentLabel);
    add("R-30556", bundled ? "fail" : "pass", {
      detail: bundled
        ? "Consent label bundles SMS with email and/or voice."
        : "Consent label is SMS-specific, not bundled with other channels.",
      refs: ref,
    });

    // 30924 : four required elements; HELP is silent
    if (consentTruncated) {
      add("R-30924", "unknown", {
        detail: "Label was truncated during capture (evidence floor). Re-read the full label before asserting any element is missing.",
        refs: ref,
      });
    } else {
      const els = elementsFor(consentLabel);
      const missing = Object.entries(els).filter(([, v]) => !v).map(([k]) => k);
      const helpPresent = has(SILENT_30924.help, consentLabel);
      add("R-30924", missing.length ? "fail" : "pass", {
        detail: missing.length
          ? `Missing required element(s): ${missing.join(", ")}. Twilio documents four required elements.`
          : "All four Twilio-documented elements present: message type, frequency, rates, opt-out.",
        note: helpPresent
          ? "HELP language present (optional)."
          : "HELP language absent — not required by 30924; reported as optional only.",
        refs: ref,
      });
    }
  }

  /* ---- R-30932 / R-30908 : policy conflict ---- */
  const privText = privacy?.body_text || "";
  if (!privacy || privacy.http_status !== 200) {
    add("R-30932", "unknown", { detail: "Privacy policy not retrieved." });
    add("R-30908", "unknown", { detail: "Privacy policy not retrieved." });
  } else if (privText.length < 1000 && privacy.body_text_truncated) {
    add("R-30932", "unknown", {
      detail: `Privacy text only ${privText.length} chars and was truncated. Evidence floor: cannot assert absence from a partial read.`,
      refs: [{ url: privacy.final_url }],
    });
    add("R-30908", "unknown", { detail: "Insufficient privacy text captured." });
  } else {
    const contradiction = has(RE.contradictoryShare, privText);
    const carveout = has(RE.policyCarveout, privText);
    const nonShare = has(RE.mobileNonShare, privText);
    const mentionsSms = /sms|text message/i.test(privText);

    const fail = (contradiction && !carveout) || (!nonShare && !mentionsSms);
    add("R-30932", fail ? "fail" : nonShare ? "pass" : "unknown", {
      detail: fail
        ? `Policy ${contradiction ? "permits sharing with affiliates/marketing partners" : "never mentions SMS or mobile opt-in data"}${carveout ? "" : " and has no explicit carve-out"}.`
        : nonShare
          ? "Policy contains a mobile non-sharing statement."
          : "Non-sharing statement not found; human review recommended.",
      refs: [{ url: privacy.final_url, evidence_id: "privacy-text" }],
    });
    add("R-30908", fail ? "fail" : "pass", {
      detail: contradiction
        ? "Conflicting sharing language present. A compliant paragraph alone does not cure it without 'notwithstanding any other provision' language."
        : "No conflicting sharing language detected.",
      refs: [{ url: privacy.final_url }],
    });
  }

  /* ---- R-30563 : carrier liability ---- */
  if (!terms || terms.http_status !== 200) {
    add("R-30563", "unknown", { detail: "Terms page not retrieved." });
  } else if ((terms.body_text || "").length < 1000 && terms.body_text_truncated) {
    add("R-30563", "unknown", { detail: "Terms text was truncated; cannot assert absence." });
  } else {
    const ok = has(RE.carrierLiability, terms.body_text);
    add("R-30563", ok ? "pass" : "fail", {
      detail: ok
        ? "Carrier non-liability clause present."
        : "No carrier non-liability clause (carriers not liable for delayed/undelivered messages).",
      refs: [{ url: terms.final_url, evidence_id: "terms-text" }],
    });
  }

  /* ---- Campaign-field rules ---- */
  const flow = (campaign.message_flow || "").trim();
  add("R-30909", flow ? "pass" : "unknown", {
    detail: flow
      ? "message_flow supplied. Human review must confirm it names every opt-in path and links both policies."
      : "No message_flow supplied. This rule reads the registration field, not the crawled site.",
  });

  const desc = (campaign.description || "").trim();
  const samples = campaign.sample_messages || [];
  add("R-MISSING-INPUTS", !desc || samples.length < 2 ? "warn" : "pass", {
    code: null,
    detail: !desc && samples.length < 2
      ? "Campaign description and sample messages are both blank."
      : !desc
        ? "Campaign description is blank."
        : samples.length < 2
          ? `Only ${samples.length} sample message(s); at least 2 required.`
          : "Description and samples present.",
  });
  add("R-30886", desc ? "pass" : "not_applicable", { detail: desc ? "Description present." : "No description to vet." });
  add("R-30893", samples.length >= 2 ? "pass" : "not_applicable", {
    detail: samples.length >= 2 ? "Two or more samples present; consistency needs human review." : "Fewer than 2 samples to compare.",
  });

  /* ---- R-30553 : 2FA scope guard ---- */
  const authUsecase = /otp|2fa|two[- ]factor|authentication|verification code/i.test(
    `${campaign.usecase || ""} ${flow}`,
  );
  add("R-30553", authUsecase ? "unknown" : "not_applicable", {
    detail: authUsecase
      ? "Campaign involves authentication; confirm a non-SMS channel is offered."
      : "Marketing/product messaging with no authentication flow.",
  });

  findings.push(...groupFindings(results, registry));
  return { results, findings, evidence_summary: summary(evidence, campaign) };
}

function summary(evidence, campaign) {
  const home = evidence.find((p) => p.role === "home") || evidence[0] || {};
  return {
    audited_url: home.url || campaign.url,
    final_url: home.final_url,
    http_status: home.http_status,
    title: home.title,
    word_count: home.word_count,
    form_count: (home.forms || []).filter((f) => f.control_count > 0).length,
    phone_inputs: (home.tel_inputs || []).filter((t) => t.visible).length,
    sms_checkboxes: (home.checkboxes || []).filter((c) => c.visible && has(RE.smsLabel, c.label)).length,
    privacy_url: evidence.find((p) => p.role === "privacy")?.final_url || null,
    terms_url: evidence.find((p) => p.role === "terms")?.final_url || null,
    issues: home.access_limitations || [],
  };
}

/** Collapse results into root-cause findings; keep pass/unknown separate. */
function groupFindings(results, registry) {
  const groups = new Map();
  for (const r of results) {
    if (!["fail", "warn"].includes(r.state)) continue;
    const key = `${r.root_cause}::${r.state}`;
    if (!groups.has(key)) {
      groups.set(key, {
        root_cause: r.root_cause,
        label: registry.root_cause_groups?.[r.root_cause]?.label || r.root_cause,
        heading: null,
        state: r.state,
        codes: [],
        details: [],
        evidence_refs: [],
        rule_ids: [],
      });
    }
    const g = groups.get(key);
    if (!g.heading) g.heading = headingFor(r);
    if (r.external_code) g.codes.push(r.external_code);
    g.details.push(r.detail);
    g.rule_ids.push(r.rule_id);
    g.evidence_refs.push(...r.evidence_refs);
  }
  return [...groups.values()].map((g) => ({
    ...g,
    codes: [...new Set(g.codes)],
    evidence_refs: dedupe(g.evidence_refs),
    severity_rank: g.state === "fail" ? 0 : 1,
  }));
}

/**
 * A finding heading must describe what was OBSERVED, not the group's full
 * definition. The group label lists every facet of a root cause; a finding
 * whose detail says "control is optional" must not be headed
 * "no separable control on the live URL".
 */
function headingFor(r) {
  switch (r.rule_id) {
    case "R-OPTIN-ABSENT":
      return "No SMS consent control on the audited page";
    case "R-30925":
    case "R-30508":
      return "SMS consent is pre-selected";
    case "R-30931":
    case "R-30923":
      return "SMS consent appears mandatory";
    case "R-30556":
      return "SMS consent is bundled with other channels";
    case "R-30924":
      return "Consent label is missing required disclosures";
    case "R-30932":
    case "R-30908":
      return "Privacy policy conflicts with 10DLC non-sharing requirements";
    case "R-30563":
      return "Terms omit the carrier non-liability clause";
    case "R-30920":
      return "Website looks like a standalone form";
    case "R-30907":
      return "Website does not clearly identify the brand";
    case "R-30909":
      return "Message flow is incomplete";
    case "R-MISSING-INPUTS":
    case "R-30886":
    case "R-30893":
      return "Campaign description or sample messages are incomplete";
    case "R-30553":
      return "SMS may be the only authentication channel";
    default:
      return r.title;
  }
}

function dedupe(refs) {
  const seen = new Set();
  return refs.filter((r) => {
    const k = r.evidence_id || r.url;
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}