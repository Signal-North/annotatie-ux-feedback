// The viewer-response CloudFront Function used by the Free-plan layout (cloudfront_free_plan_layout).
// OpenTofu renders response-headers.js.tftpl with templatefile(), putting jsonencode(local.response_headers)
// where ${headers} stands. This test renders it the same way from expected-headers.json; the module's
// `tofu test -test-directory=test` (test/layout.tftest.hcl) proves local.response_headers equals that same file.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const expected = JSON.parse(readFileSync(join(here, "expected-headers.json"), "utf8")) as Record<
  "static" | "sdk",
  Record<string, string>
>;

type Headers = Record<string, { value: string }>;
type Event = { request: { uri: string; method: string; headers: Headers }; response: { statusCode: number; headers: Headers } };

function loadHandler(): (event: Event) => Event["response"] {
  const template = readFileSync(join(here, "..", "response-headers.js.tftpl"), "utf8");
  expect(template.match(/\$\{/g)).toHaveLength(1); // only the one templatefile placeholder
  const code = template.replace("${headers}", JSON.stringify(expected));
  return new Function(`${code}\nreturn handler;`)() as (event: Event) => Event["response"];
}

const event = (uri: string, originHeaders: Headers = {}): Event => ({
  request: { uri, method: "GET", headers: {} },
  response: { statusCode: 200, headers: { ...originHeaders } },
});

const flat = (h: Headers) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, v.value]));

describe("response-headers CloudFront Function", () => {
  const handler = loadHandler();

  it.each(["/", "/index.html", "/board/x", "/board/index.html", "/sdk", "/sdkx/a.js"])(
    "sets exactly the portal set on %s",
    (uri) => {
      expect(flat(handler(event(uri)).headers)).toEqual(expected.static);
    },
  );

  it.each(["/sdk/v1/annotatie.js", "/sdk/v1/annotatie-widget.mjs", "/sdk/v1/annotatie-node.mjs"])("sets exactly the SDK set on %s", (uri) => {
    expect(flat(handler(event(uri)).headers)).toEqual(expected.sdk);
  });

  it("overwrites what the origin sent and keeps the origin's other headers (override = true)", () => {
    const res = handler(
      event("/board/x", {
        "content-type": { value: "text/html" },
        "x-frame-options": { value: "SAMEORIGIN" },
        "content-security-policy": { value: "default-src *" },
      }),
    );
    expect(flat(res.headers)).toEqual({ ...expected.static, "content-type": "text/html" });
  });

  it("does not leak the portal's CSP or frame headers onto the SDK script", () => {
    const res = flat(handler(event("/sdk/v1/annotatie.js", { "x-frame-options": { value: "DENY" } })).headers);
    expect(res["content-security-policy"]).toBeUndefined();
    expect(res["access-control-allow-origin"]).toBe("*");
    // An origin header outside the SDK set is the origin's own business; the function adds, never strips.
    expect(res["x-frame-options"]).toBe("DENY");
  });

  it("keeps the status code", () => {
    const e = event("/board/");
    e.response.statusCode = 304;
    expect(handler(e).statusCode).toBe(304);
  });
});
