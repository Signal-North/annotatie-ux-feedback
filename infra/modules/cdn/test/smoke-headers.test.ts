// The comparison behind the deploy smoke test's header check (scripts/smoke-headers.mjs).
import { describe, expect, it } from "vitest";
import { SDK_GET_HEADERS, diffHeaders } from "../../../../scripts/smoke-headers.mjs";

describe("smoke-headers diff", () => {
  it("passes exact matches, ignores extra headers and the case of names", () => {
    expect(diffHeaders({ "x-frame-options": "DENY" }, { "X-Frame-Options": "DENY", "content-type": "text/html" })).toEqual([]);
  });

  it("reports a wrong and a missing header", () => {
    expect(diffHeaders({ "x-frame-options": "DENY", "referrer-policy": "no-referrer" }, { "x-frame-options": "SAMEORIGIN" })).toEqual([
      'x-frame-options: expected "DENY", got "SAMEORIGIN"',
      'referrer-policy: expected "no-referrer", got (missing)',
    ]);
  });

  it("checks the SDK headers a CORS GET gets in both layouts", () => {
    expect(SDK_GET_HEADERS).toEqual(["access-control-allow-origin", "x-content-type-options", "strict-transport-security"]);
  });
});
