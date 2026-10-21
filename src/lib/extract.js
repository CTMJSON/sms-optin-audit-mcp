/**
 * DOM evidence extraction with shadow DOM traversal and SSRF guards.
 *
 * Website content is treated strictly as data: nothing here can influence rule
 * outcomes. Labels are truncated ONLY with an explicit evidence_floor flag so a
 * downstream rule can refuse to assert a negative from a partial read.
 *
 * Shadow DOM: open shadow roots are traversed via a deep query. Closed roots
 * are unreachable by contract, so their presence is recorded as a limitation
 * rather than silently ignored.
 */
import { createHash } from "node:crypto";
import { assertUrlSafe, makeRequestGuard, SsrfError } from "./ssrf.js";

export const LABEL_CAP = 4000;
const DEFAULT_TIMEOUT_MS = 30_000;
const SETTLE_MS = 900;

let _pw = null;
async function playwright() {
  if (_pw) return _pw;
  _pw = await import("playwright");
  return _pw;
}

export function evidenceId(kind, url, seed) {
  return `${kind}-${createHash("sha1").update(`${url}|${seed ?? ""}`).digest("hex").slice(0, 10)}`;
}

/* ------------------------------------------------------------------ */
/* In-page extraction (runs in the browser)                            */
/* ------------------------------------------------------------------ */
const EXTRACT = () => {
  const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);

  /* ---- deep traversal ------------------------------------------- */
  // Records every element, descending into open shadow roots.
  const deepElements = (root, out = [], depth = 0) => {
    if (!root || depth > 12) return out;
    let all;
    try {
      all = root.querySelectorAll("*");
    } catch {
      return out;
    }
    for (const el of all) {
      out.push(el);
      if (el.shadowRoot) {
        shadowRoots.push({ host: describe(el), mode: "open" });
        deepElements(el.shadowRoot, out, depth + 1);
      }
    }
    return out;
  };

  const describe = (el) =>
    `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${
      el.getAttribute("type") ? `[type=${el.getAttribute("type")}]` : ""
    }`;

  const shadowRoots = [];
  const all = deepElements(document);

  const isInput = (el) => /^(input|select|textarea|button)$/i.test(el.tagName);
  const inputs = all.filter(isInput);
  const forms = all.filter((el) => el.tagName === "FORM");

  /* ---- label resolution (works across shadow boundaries) -------- */
  const rootOf = (el) => el.getRootNode();
  const readLabel = (el) => {
    let out = "";
    if (el.id) {
      const root = rootOf(el);
      const l = root.querySelector?.(`label[for="${CSS.escape(el.id)}"]`);
      if (l) out = l.innerText;
    }
    if (!out && el.closest("label")) out = el.closest("label").innerText;
    if (!out) out = el.getAttribute("aria-label") || "";
    if (!out && el.getAttribute("aria-labelledby")) {
      const root = rootOf(el);
      const ref = root.getElementById?.(el.getAttribute("aria-labelledby"));
      if (ref) out = ref.innerText;
    }
    if (!out) {
      const wrap = el.closest(".gfield, .field, .form-group, [class*=consent], li, p, div");
      if (wrap) out = wrap.innerText;
    }
    return (out || "").replace(/\s+/g, " ").trim();
  };

  /** Which form (or nearest container) an input belongs to, across shadows. */
  const formOwner = (el) => {
    let node = el;
    while (node) {
      if (node.tagName === "FORM") return node;
      node = node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
    }
    return null;
  };

  const controlsOf = (formEl) => inputs.filter((i) => formOwner(i) === formEl);

  const serializeControl = (el) => ({
    tag: el.tagName.toLowerCase(),
    type: (el.type || "").toLowerCase(),
    name: el.name || "",
    id: el.id || "",
    placeholder: el.placeholder || "",
    has_required_attr: el.hasAttribute("required"),
    aria_required: el.getAttribute("aria-required"),
    checked: el.checked === true,
    default_checked: el.defaultChecked === true,
    disabled: el.disabled === true,
    visible: vis(el),
    in_shadow: !el.getRootNode().host ? false : true,
  });

  const formRecords = forms.map((f, i) => {
    const controls = controlsOf(f).map(serializeControl);
    const visible = controls.filter((c) => c.visible);
    return {
      index: i,
      id: f.id || "",
      action: f.getAttribute("action"),
      method: (f.method || "get").toUpperCase(),
      role: f.getAttribute("role") || "",
      control_count: visible.length,
      buttons: controlsOf(f)
        .filter((e) => /^(button)$/i.test(e.tagName) && vis(e))
        .map((b) => (b.innerText || b.value || "").trim())
        .filter(Boolean),
      labels: all
        .filter((l) => l.tagName === "LABEL" && formOwner(l) === f)
        .map((l) => l.innerText.trim())
        .filter(Boolean)
        .slice(0, 40),
      inputs: visible,
      has_tel: visible.some((c) => c.type === "tel"),
      has_checkbox: visible.some((c) => c.type === "checkbox"),
      text_length: (f.innerText || "").length,
      in_shadow: Boolean(f.getRootNode().host),
    };
  });

  /* ---- controls outside any form (React/Webflow often do this) --- */
  const orphanControls = inputs
    .filter((i) => !formOwner(i))
    .map(serializeControl)
    .filter((c) => c.visible && ["tel", "email", "checkbox", "text"].includes(c.type));

  const checkboxes = inputs
    .filter((i) => (i.type || "").toLowerCase() === "checkbox")
    .map((el, i) => {
      const label = readLabel(el);
      return {
        i,
        name: el.name || "",
        id: el.id || "",
        visible: vis(el),
        checked: el.checked === true,
        default_checked: el.defaultChecked === true,
        has_checked_attr: el.hasAttribute("checked"),
        has_required_attr: el.hasAttribute("required"),
        aria_required: el.getAttribute("aria-required"),
        disabled: el.disabled === true,
        read_only: el.readOnly === true,
        in_shadow: Boolean(el.getRootNode().host),
        label,
      };
    });

  const telInputs = inputs
    .filter((i) => (i.type || "").toLowerCase() === "tel")
    .map((el) => ({
      name: el.name || "",
      id: el.id || "",
      visible: vis(el),
      has_required_attr: el.hasAttribute("required"),
      in_shadow: Boolean(el.getRootNode().host),
    }));

  /* ---- closed shadow roots are detectable only by side effect ---- */
  // Closed shadow roots are unreachable by contract (shadowRoot === null), so we
  // detect them indirectly. A host with a closed root still paints pixels while
  // exposing no children and no light-DOM text. Custom-ish elements and elements
  // that occupy space but render nothing are the tell.
  const closedShadowSuspects = [];
  for (const el of all) {
    if (el.shadowRoot) continue;
    if (el.children && el.children.length) continue;
    const tag = el.tagName.toLowerCase();
    const customish = /-/.test(tag) || Boolean(el.getAttribute("is"));
    const occupied = el.offsetWidth > 0 || el.offsetHeight > 0;
    const noLightText = !(el.textContent || "").trim();
    // Occupied but renders nothing and exposes no children: either an empty
    // spacer or a closed shadow root. Either way the auditor cannot see inside,
    // so flag it rather than assume it is inert.
    if (occupied && noLightText && (!el.children || !el.children.length)) {
      closedShadowSuspects.push(`${describe(el)} (${el.offsetWidth}x${el.offsetHeight})`);
    } else if (customish && occupied) {
      closedShadowSuspects.push(describe(el));
    }
  }

  const textOf = (el) => (el.innerText || el.textContent || "").trim();

  return {
    title: document.title,
    forms: formRecords,
    orphanControls,
    checkboxes,
    telInputs,
    shadowRoots,
    closedShadowSuspects: [...new Set(closedShadowSuspects)].slice(0, 20),
    renderedRootCount: 1 + shadowRoots.length,
    iframes: all
      .filter((f) => f.tagName === "IFRAME")
      .map((f) => ({ src: f.getAttribute("src") || "", title: f.title || "", visible: vis(f) })),
    links: all
      .filter((a) => a.tagName === "A" && a.href)
      .map((a) => ({ href: a.href, text: (a.innerText || "").trim().slice(0, 80) }))
      .filter((l) => /privacy|terms|tos|legal|sms|text|consent/i.test(`${l.href} ${l.text}`)),
    bodyText: (document.body?.innerText || "").replace(/\n{2,}/g, "\n").trim(),
  };
};

/* ------------------------------------------------------------------ */
/* Crawl one URL                                                       */
/* ------------------------------------------------------------------ */
export async function extractPage(url, { timeoutMs = DEFAULT_TIMEOUT_MS, allowLoopback = false } = {}) {
  // Layer 1+2: shape and DNS, before a browser is even launched.
  try {
    await assertUrlSafe(url, { allowLoopback });
  } catch (err) {
    if (err instanceof SsrfError) {
      return {
        url,
        final_url: url,
        http_status: null,
        fetched_at: new Date().toISOString(),
        blocked: true,
        error: err.message,
        ssrf: err.detail,
        forms: [],
        checkboxes: [],
        tel_inputs: [],
        iframes: [],
        policy_links: [],
        access_limitations: [{ kind: "ssrf_blocked", detail: err.message }],
      };
    }
    throw err;
  }

  const pw = await playwright();
  const browser = await pw.chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    ignoreHTTPSErrors: false,
    javaScriptEnabled: true,
  });

  // Layer 3: block non-public subresources and JS-initiated navigations.
  const guard = makeRequestGuard({ allowLoopback });
  await ctx.route("**/*", guard.handler);

  const page = await ctx.newPage();
  const started = Date.now();

  // Re-check redirect hops as they happen.
  const redirectBlocked = [];
  page.on("response", async (resp) => {
    const s = resp.status();
    if (s >= 300 && s < 400) {
      const loc = resp.headers()["location"];
      if (loc) {
        try {
          const target = new URL(loc, resp.url()).toString();
          await assertUrlSafe(target, { allowLoopback });
        } catch (err) {
          redirectBlocked.push({ from: resp.url(), to: loc, error: err.message });
          await page.close().catch(() => {});
        }
      }
    }
  });

  try {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    await page.waitForTimeout(SETTLE_MS);
    const raw = await page.evaluate(EXTRACT);
    const finalUrl = page.url();

    // A redirected final URL must also be public.
    await assertUrlSafe(finalUrl, { allowLoopback }).catch((err) => {
      redirectBlocked.push({ to: finalUrl, error: err.message });
    });

    const truncations = [];
    const checkboxes = raw.checkboxes.map((c) => {
      const truncated = c.label.length > LABEL_CAP;
      if (truncated) truncations.push(c.name || `cb#${c.i}`);
      return {
        ...c,
        label_full_length: c.label.length,
        label: truncated ? c.label.slice(0, LABEL_CAP) : c.label,
        evidence_floor: truncated ? "TRUNCATED: do not assert absence from this label" : null,
      };
    });

    const bodyText = raw.bodyText || "";
    const limitations = [];

    if (raw.iframes.some((f) => f.visible)) {
      limitations.push({
        kind: "embedded_content",
        detail: "Page contains iframes; content inside them was not rendered. Treat related checks as unknown.",
      });
    }
    if (truncations.length) {
      limitations.push({ kind: "truncated_label", detail: `Labels capped: ${truncations.join(", ")}` });
    }
    if (raw.closedShadowSuspects.length) {
      limitations.push({
        kind: "closed_shadow_dom",
        detail:
          `Possible closed shadow roots on: ${raw.closedShadowSuspects.join(", ")}. ` +
          "Content inside closed shadow roots cannot be inspected; a consent control there " +
          "would not be seen. Verify manually before trusting an OPTIN-ABSENT result.",
      });
    }
    if (guard.blocked.length) {
      limitations.push({
        kind: "ssrf_blocked_subresources",
        detail: `${guard.blocked.length} request(s) blocked by SSRF policy: ` +
          guard.blocked.slice(0, 5).map((b) => `${b.url} (${b.reason})`).join("; "),
      });
    }
    if (redirectBlocked.length) {
      limitations.push({
        kind: "ssrf_blocked_redirect",
        detail: redirectBlocked.map((r) => `${r.from || ""} -> ${r.to}: ${r.error}`).join("; "),
      });
    }

    return {
      url,
      final_url: finalUrl,
      http_status: resp ? resp.status() : null,
      fetched_at: new Date().toISOString(),
      render_ms: Date.now() - started,
      title: raw.title,
      word_count: bodyText.split(/\s+/).filter(Boolean).length,
      body_text: bodyText,
      body_text_truncated: false,
      forms: raw.forms,
      orphan_controls: raw.orphanControls,
      checkboxes,
      tel_inputs: raw.telInputs,
      iframes: raw.iframes,
      policy_links: raw.links,
      shadow: {
        roots_traversed: raw.shadowRoots.length,
        roots: raw.shadowRoots.slice(0, 20),
        closed_suspects: raw.closedShadowSuspects,
        controls_found_in_shadow:
          raw.checkboxes.filter((c) => c.in_shadow).length +
          raw.telInputs.filter((t) => t.in_shadow).length,
      },
      ssrf: { blocked_requests: guard.blocked.length, blocked_redirects: redirectBlocked.length },
      access_limitations: limitations,
    };
  } catch (err) {
    return {
      url,
      final_url: page.url ? page.url() : url,
      http_status: null,
      fetched_at: new Date().toISOString(),
      error: String(err && err.message ? err.message : err),
      forms: [],
      checkboxes: [],
      tel_inputs: [],
      iframes: [],
      policy_links: [],
      access_limitations: [{ kind: "render_failed", detail: String(err?.message || err) }],
    };
  } finally {
    await browser.close().catch(() => {});
  }
}