import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require_("playwright"));
} catch {
  const override = process.env.PLAYWRIGHT_PATH;
  if (!override) {
    console.error("playwright not found. Run: npm install && npx playwright install chromium");
    process.exit(1);
  }
  ({ chromium } = await import(override));
}
const url = process.argv[2];
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext();
const page = await ctx.newPage();
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForTimeout(700);
  const data = await page.evaluate(() => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const all = [];
    const roots = [];
    const walk = (root, depth = 0) => {
      if (!root || depth > 12) return;
      for (const el of root.querySelectorAll("*")) {
        all.push(el);
        if (el.shadowRoot) { roots.push(el.tagName.toLowerCase()); walk(el.shadowRoot, depth + 1); }
      }
    };
    walk(document);
    const inputs = all.filter((el) => /^(input|select|textarea|button)$/i.test(el.tagName));

    const readLabel = (el) => {
      let out = "";
      const root = el.getRootNode();
      if (el.id) {
        const l = root.querySelector && root.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (l) out = l.innerText;
      }
      if (!out && el.closest("label")) out = el.closest("label").innerText;
      if (!out) out = el.getAttribute("aria-label") || "";
      if (!out) out = el.parentElement ? el.parentElement.innerText : "";
      return (out || "").replace(/\s+/g, " ").trim();
    };
    const owner = (el) => {
      let n = el;
      while (n) {
        if (n.tagName === "FORM") return n;
        n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
      }
      return null;
    };
    const cbs = inputs.filter((el) => (el.type || "").toLowerCase() === "checkbox").map((el) => ({
      name: el.name || "", checked: el.checked === true, defaultChecked: el.defaultChecked,
      required: el.hasAttribute("required"), ariaRequired: el.getAttribute("aria-required"),
      visible: vis(el), label: readLabel(el), inShadow: Boolean(el.getRootNode().host),
    }));
    const tel = inputs.filter((el) => (el.type || "").toLowerCase() === "tel")
      .map((el) => ({ name: el.name, visible: vis(el), inShadow: Boolean(el.getRootNode().host) }));
    const forms = all.filter((el) => el.tagName === "FORM").map((f, i) => {
      const ctl = inputs.filter((x) => owner(x) === f);
      return {
        index: i, id: f.id || "", control_count: ctl.filter(vis).length,
        has_tel: ctl.some((c) => (c.type || "").toLowerCase() === "tel"),
        has_checkbox: ctl.some((c) => (c.type || "").toLowerCase() === "checkbox"),
        inputs: ctl.filter(vis).map((c) => ({ type: (c.type || "").toLowerCase(), name: c.name || "", visible: vis(c) })),
        buttons: ctl.filter((c) => c.tagName === "BUTTON" && vis(c)).map((b) => (b.innerText || "").trim()),
      };
    });

    const closedSuspects = all.filter((el) =>
      !el.shadowRoot && vis(el) && !(el.textContent || "").trim() && (!el.children || !el.children.length)
    ).map((el) => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}`);

    const limitations = [];
    if (roots.length) limitations.push(`open shadow roots traversed: ${roots.length}`);
    if (closedSuspects.length) limitations.push(`possible closed shadow root on ${closedSuspects.join(", ")}`);

    return {
      forms, cbs, tel,
      iframes: all.filter((f) => f.tagName === "IFRAME").map((f) => ({ src: f.getAttribute("src") || "", title: f.title || "" })),
      shadowRoots: roots.length, inShadowControls: [...cbs, ...tel].filter((x) => x.inShadow).length,
      limitations,
      wordCount: (document.body?.innerText || "").trim().split(/\s+/).filter(Boolean).length,
      title: document.title,
    };
  });
  console.log(JSON.stringify(data));
} catch (e) {
  console.log(JSON.stringify({error:e.message}));
}
await browser.close();
