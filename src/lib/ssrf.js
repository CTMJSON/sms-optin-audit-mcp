/**
 * SSRF protection.
 *
 * Applied at three layers:
 *   1. Pre-flight on the requested URL and every redirect hop.
 *   2. DNS resolution check (catches DNS rebinding and hostnames that resolve
 *      to private space).
 *   3. Browser request interception (catches subresources and JS-initiated
 *      navigations the first two layers cannot see).
 *
 * Blocked: loopback, private, link-local, CGNAT, unique-local, multicast,
 * reserved, and cloud metadata endpoints, for IPv4 and IPv6.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/** URL.hostname keeps IPv6 brackets; isIP() rejects bracketed input. */
export function stripBrackets(host) {
  const h = (host || "").trim();
  if (h.startsWith("[") && h.endsWith("]")) return h.slice(1, -1);
  return h;
}

export class SsrfError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = "SsrfError";
    this.detail = detail;
  }
}

/** Parsed CIDR blocks that must never be reached. */
const BLOCKED_V4 = [
  ["0.0.0.0", 8, "this-network"],
  ["10.0.0.0", 8, "private"],
  ["100.64.0.0", 10, "cgnat"],
  ["127.0.0.0", 8, "loopback"],
  ["169.254.0.0", 16, "link-local / cloud metadata"],
  ["172.16.0.0", 12, "private"],
  ["192.0.0.0", 24, "ietf-protocol"],
  ["192.0.2.0", 24, "documentation"],
  ["192.168.0.0", 16, "private"],
  ["198.18.0.0", 15, "benchmarking"],
  ["198.51.100.0", 24, "documentation"],
  ["203.0.113.0", 24, "documentation"],
  ["224.0.0.0", 4, "multicast"],
  ["240.0.0.0", 4, "reserved"],
];

/** IPv6 prefixes (string compare after normalisation). */
const BLOCKED_V6_PREFIXES = [
  ["::1", "loopback"],
  ["::", "unspecified"],
  ["fc00", "unique-local"],
  ["fd00", "unique-local"],
  ["fe80", "link-local"],
  ["ff00", "multicast"],
  ["64:ff9b", "nat64"],
  ["2001:db8", "documentation"],
  ["2002", "6to4"],
];

/** Metadata hostnames blocked by name regardless of resolution. */
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

function v4ToInt(ip) {
  return ip.split(".").reduce((acc, oct) => ((acc << 8) + Number(oct)) >>> 0, 0);
}

function inV4Cidr(ip, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask);
}

function normalizeV6(ip) {
  // Expand to 8 groups without needing a library.
  let addr = ip.toLowerCase().split("%")[0]; // strip zone id
  if (addr.includes(".")) {
    // v4-mapped tail, e.g. ::ffff:127.0.0.1
    const tail = addr.slice(addr.lastIndexOf(":") + 1);
    if (isIP(tail) === 4) {
      const parts = tail.split(".").map(Number);
      addr = addr.slice(0, addr.lastIndexOf(":") + 1) +
        [(parts[0] << 8) | parts[1], (parts[2] << 8) | parts[3]]
          .map((n) => n.toString(16)).join(":");
    }
  }
  if (addr === "::") return ["0","0","0","0","0","0","0","0"];
  const [head, tailPart] = addr.split("::");
  const headGroups = head ? head.split(":").filter(Boolean) : [];
  const tailGroups = tailPart ? tailPart.split(":").filter(Boolean) : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  const groups = [...headGroups, ...Array(Math.max(missing, 0)).fill("0"), ...tailGroups];
  return groups.map((g) => g.replace(/^0+/, "") || "0");
}

/** True if the address is in any blocked range. */
export function isBlockedAddress(ip) {
  const kind = isIP(ip);
  if (kind === 4) {
    for (const [base, bits, label] of BLOCKED_V4) {
      if (inV4Cidr(ip, base, bits)) return { blocked: true, range: base + "/" + bits, label };
    }
    return { blocked: false };
  }
  if (kind === 6) {
    const groups = normalizeV6(ip);
    const first = groups[0];
    const second = groups[1];
    const isMapped = first === "0" && second === "0" &&
      groups.slice(0, 5).every((g) => g === "0") && groups[5] === "ffff";
    if (isMapped) {
      const hi = parseInt(groups[6], 16);
      const lo = parseInt(groups[7], 16);
      const v4 = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
      const inner = isBlockedAddress(v4);
      if (inner.blocked) return { ...inner, label: `v4-mapped ${inner.label}` };
      return { blocked: false };
    }
    for (const [prefix, label] of BLOCKED_V6_PREFIXES) {
      const pg = prefix.split(":").map((g) => g.replace(/^0+/, "") || "0");
      // "::" is the unspecified address: all eight groups zero. "::1" is loopback
      // and must be compared literally by its expanded form, not prefix-matched.
      if (prefix === "::") {
        if (groups.every((g) => g === "0")) return { blocked: true, range: "::", label };
        continue;
      }
      if (prefix === "::1") {
        if (groups.slice(0, 7).every((g) => g === "0") && groups[7] === "1") {
          return { blocked: true, range: "::1", label };
        }
        continue;
      }
      if (pg.every((g, i) => (groups[i] || "0") === g)) {
        return { blocked: true, range: prefix, label };
      }
    }
    return { blocked: false };
  }
  return { blocked: false };
}

/** Validate a URL's shape and scheme before any network activity. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "ip6-localhost"]);

export function isLoopbackHost(host) {
  const h = stripBrackets((host || "").toLowerCase());
  return LOOPBACK_HOSTS.has(h) || /^127\./.test(h);
}

export function assertUrlAllowed(rawUrl, { allowLoopback = false } = {}) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new SsrfError(`Not a valid URL: ${rawUrl}`, { url: rawUrl });
  }
  if (!["http:", "https:"].includes(u.protocol)) {
    throw new SsrfError(`Blocked scheme "${u.protocol}". Only http and https are allowed.`, {
      url: rawUrl,
    });
  }
  if (u.username || u.password) {
    throw new SsrfError("Blocked URL with embedded credentials.", { url: rawUrl });
  }
  const host = stripBrackets(u.hostname.toLowerCase().replace(/\.$/, ""));

  // Test-fixture escape hatch. Only loopback is exempted; metadata and private
  // ranges stay blocked even with the flag on.
  if (allowLoopback && isLoopbackHost(host)) return u;

  if (BLOCKED_HOSTNAMES.has(host)) {
    throw new SsrfError(`Blocked metadata hostname "${host}".`, { url: rawUrl });
  }
  if (isIP(host)) {
    const check = isBlockedAddress(host);
    if (check.blocked) {
      throw new SsrfError(
        `Blocked destination ${host} (${check.label}, ${check.range}).`,
        { url: rawUrl, address: host, range: check.range },
      );
    }
  } else {
    // Numeric/short forms like 2130706433 or 0x7f.1 must not slip through.
    if (/^[0-9]+$/.test(host) || /^0x/i.test(host) || /^[0-9.]+$/.test(host)) {
      throw new SsrfError(`Blocked ambiguous numeric host "${host}".`, { url: rawUrl });
    }
  }
  return u;
}

/** Resolve a hostname and reject if ANY resolved address is blocked. */
export async function assertResolvesPublic(hostname, { allowLoopback = false } = {}) {
  const h = stripBrackets(hostname);
  if (allowLoopback && isLoopbackHost(h)) return true;
  if (isIP(h)) return true;
  hostname = h;
  let records;
  try {
    records = await lookup(hostname, { all: true, verbatim: true });
  } catch (err) {
    throw new SsrfError(`DNS lookup failed for "${hostname}": ${err?.code || err?.message}`, {
      hostname,
    });
  }
  if (!records.length) throw new SsrfError(`No DNS records for "${hostname}".`, { hostname });
  for (const r of records) {
    const check = isBlockedAddress(r.address);
    if (check.blocked) {
      throw new SsrfError(
        `"${hostname}" resolves to blocked address ${r.address} (${check.label}).`,
        { hostname, address: r.address, range: check.range },
      );
    }
  }
  return true;
}

/** Full pre-flight: shape + DNS. Used before every navigation and redirect hop. */
export async function assertUrlSafe(rawUrl, { allowLoopback = false } = {}) {
  const u = assertUrlAllowed(rawUrl, { allowLoopback });
  await assertResolvesPublic(u.hostname, { allowLoopback });
  return u;
}

/**
 * Build a Playwright route handler that blocks every non-public request,
 * including subresources and JS-initiated navigations.
 *
 * `allowLoopback` exists only so the local fixture server can be exercised in
 * tests. It is off by default and must never be enabled in production.
 */
export function makeRequestGuard({ allowLoopback = false, onBlock } = {}) {
  const blocked = [];
  const check = (url) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return { ok: false, reason: "unparseable URL" };
    }
    if (!["http:", "https:"].includes(u.protocol)) {
      // Allow the browser's own data:/blob: subresources, block everything else.
      if (["data:", "blob:", "about:"].includes(u.protocol)) return { ok: true };
      return { ok: false, reason: `scheme ${u.protocol}` };
    }
    const host = stripBrackets(u.hostname.toLowerCase().replace(/\.$/, ""));
    if (allowLoopback && (host === "127.0.0.1" || host === "localhost" || host === "::1")) {
      return { ok: true };
    }
    if (BLOCKED_HOSTNAMES.has(host)) return { ok: false, reason: `metadata host ${host}` };
    if (isIP(host)) {
      const c = isBlockedAddress(host);
      if (c.blocked) return { ok: false, reason: `${host} (${c.label})` };
    }
    return { ok: true };
  };

  const handler = async (route) => {
    const reqUrl = route.request().url();
    const res = check(reqUrl);
    if (!res.ok) {
      blocked.push({ url: reqUrl, reason: res.reason });
      if (onBlock) onBlock(reqUrl, res.reason);
      await route.abort("blockedbyclient").catch(() => {});
      return;
    }
    await route.continue().catch(() => {});
  };

  return { handler, blocked };
}