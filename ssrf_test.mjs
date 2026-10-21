/**
 * SSRF guard tests. Run with: node ssrf_test.mjs
 * Exits 0 when all cases behave correctly.
 */
import { assertUrlAllowed } from "./src/lib/ssrf.js";

const BLOCKED = [
  ["http://127.0.0.1/", "loopback v4"],
  ["http://[::1]/", "loopback v6"],
  ["http://169.254.169.254/latest/meta-data/", "AWS metadata"],
  ["http://metadata.google.internal/", "GCP metadata hostname"],
  ["http://metadata/", "bare metadata hostname"],
  ["http://10.0.0.5/", "private 10/8"],
  ["http://192.168.1.1/", "private 192.168/16"],
  ["http://172.16.0.1/", "private 172.16/12"],
  ["http://100.64.0.1/", "CGNAT"],
  ["http://[fd00::1]/", "IPv6 unique-local"],
  ["http://[fe80::1]/", "IPv6 link-local"],
  ["http://[::ffff:127.0.0.1]/", "v4-mapped loopback"],
  ["http://2130706433/", "decimal-encoded loopback"],
  ["http://0x7f000001/", "hex-encoded loopback"],
  ["file:///etc/passwd", "file scheme"],
  ["gopher://example.com/", "gopher scheme"],
  ["javascript:alert(1)", "javascript scheme"],
  ["http://user:pass@example.com/", "embedded credentials"],
];

const ALLOWED = ["https://example.com/", "http://4mdentalimplants.com/"];

let pass = 0;
let fail = 0;
const check = (ok, name, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  ok ? pass++ : fail++;
};

for (const [url, label] of BLOCKED) {
  try {
    assertUrlAllowed(url);
    check(false, `blocks ${label}`, `${url} was allowed`);
  } catch {
    check(true, `blocks ${label}`);
  }
}
for (const url of ALLOWED) {
  try {
    assertUrlAllowed(url);
    check(true, `allows ${url}`);
  } catch (e) {
    check(false, `allows ${url}`, e.message);
  }
}

// The loopback exemption is scoped: loopback only, never private ranges.
try {
  assertUrlAllowed("http://127.0.0.1:8899/", { allowLoopback: true });
  check(true, "loopback exemption permits fixtures");
} catch (e) {
  check(false, "loopback exemption permits fixtures", e.message);
}
try {
  assertUrlAllowed("http://10.0.0.5/", { allowLoopback: true });
  check(false, "loopback exemption still blocks private ranges", "10.0.0.5 allowed");
} catch {
  check(true, "loopback exemption still blocks private ranges");
}
try {
  assertUrlAllowed("http://169.254.169.254/", { allowLoopback: true });
  check(false, "loopback exemption still blocks metadata", "metadata allowed");
} catch {
  check(true, "loopback exemption still blocks metadata");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
