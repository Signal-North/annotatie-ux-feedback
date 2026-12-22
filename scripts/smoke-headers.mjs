#!/usr/bin/env node
// Deploy smoke test for the edge's response headers, in either CloudFront layout.
// Usage: node scripts/smoke-headers.mjs <base url> <response_headers.json>
// The JSON is `tofu output -json response_headers` from infra/live: { static: {...}, sdk: {...} }.
//
// The portal path must carry every header of the static set, exactly. The SDK script and module are each
// fetched as a cross-origin request (with an Origin header) and must carry the headers sent on every SDK response:
// Access-Control-Allow-Origin, nosniff and HSTS. Access-Control-Allow-Methods and -Headers are left out:
// a response-headers policy sends them only on preflight responses, the function on every response.

/** Headers a CORS GET gets in both layouts. */
export const SDK_GET_HEADERS = ["access-control-allow-origin", "x-content-type-options", "strict-transport-security"];

/**
 * @param {Record<string, string>} expected header name (lower case) -> exact value
 * @param {Record<string, string>} actual response headers, any case
 * @returns {string[]} one line per wrong or missing header; empty when all match
 */
export function diffHeaders(expected, actual) {
  /** @type {Record<string, string>} */
  const got = {};
  for (const [k, v] of Object.entries(actual)) got[k.toLowerCase()] = v;
  /** @type {string[]} */
  const problems = [];
  for (const [name, value] of Object.entries(expected)) {
    const have = got[name];
    if (have !== value) problems.push(`${name}: expected ${JSON.stringify(value)}, got ${have === undefined ? "(missing)" : JSON.stringify(have)}`);
  }
  return problems;
}

/** @param {string} url @param {Record<string, string>} [headers] */
async function fetchHeaders(url, headers = {}) {
  const res = await fetch(url, { headers, redirect: "manual" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Object.fromEntries(res.headers.entries());
}

async function main() {
  const [base, file] = process.argv.slice(2);
  if (!base || !file) {
    console.error("usage: smoke-headers <base url> <response_headers.json>");
    process.exit(2);
  }
  const { readFileSync } = await import("node:fs");
  const sets = JSON.parse(readFileSync(file, "utf8"));
  const sdkExpected = Object.fromEntries(SDK_GET_HEADERS.map((h) => [h, sets.sdk[h]]));

  const checks = [
    { url: `${base}/board/`, expected: sets.static, headers: {} },
    { url: `${base}/sdk/v1/annotatie.js`, expected: sdkExpected, headers: { origin: "https://example.com" } },
    { url: `${base}/sdk/v1/annotatie-widget.mjs`, expected: sdkExpected, headers: { origin: "https://example.com" } },
  ];
  let failed = false;
  for (const c of checks) {
    const problems = diffHeaders(c.expected, await fetchHeaders(c.url, c.headers));
    for (const p of problems) console.error(`${c.url}: ${p}`);
    if (problems.length > 0) failed = true;
    else console.log(`${c.url}: headers OK`);
  }
  if (failed) process.exit(1);
}

// Run as a script, not when a test imports diffHeaders.
if (process.argv[1]?.endsWith("smoke-headers.mjs")) {
  await main();
}
