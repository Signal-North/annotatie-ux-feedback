import { afterEach, describe, expect, it, vi } from "vitest";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { ORIGIN_HEADER, originCheck, originRefusal } from "../src/origin.js";

const SECRET = "s3cr3t-value-from-cloudfront-0123456789";

function event(headers: Record<string, string | undefined>): APIGatewayProxyEventV2 {
  return { rawPath: "/api/health", headers } as unknown as APIGatewayProxyEventV2;
}

describe("originCheck (CloudFront origin lock)", () => {
  it("lets every request through when no secret is configured (local runs, upstream deploys)", () => {
    expect(originCheck(event({}), undefined)).toBe(true);
    expect(originCheck(event({}), "")).toBe(true);
  });

  it("accepts the request that carries CloudFront's secret header", () => {
    expect(originCheck(event({ [ORIGIN_HEADER]: SECRET }), SECRET)).toBe(true);
  });

  it("matches the header name case-insensitively", () => {
    expect(originCheck(event({ "X-Origin-Verify": SECRET }), SECRET)).toBe(true);
  });

  it("refuses a request with no header (someone calling the execute-api endpoint directly)", () => {
    expect(originCheck(event({}), SECRET)).toBe(false);
  });

  it("refuses a wrong value, a prefix of the secret and a longer value", () => {
    expect(originCheck(event({ [ORIGIN_HEADER]: "nope" }), SECRET)).toBe(false);
    expect(originCheck(event({ [ORIGIN_HEADER]: SECRET.slice(0, -1) }), SECRET)).toBe(false);
    expect(originCheck(event({ [ORIGIN_HEADER]: SECRET + "x" }), SECRET)).toBe(false);
    expect(originCheck(event({ [ORIGIN_HEADER]: "" }), SECRET)).toBe(false);
  });

  it("refuses when headers are missing altogether", () => {
    expect(originCheck({ rawPath: "/" } as unknown as APIGatewayProxyEventV2, SECRET)).toBe(false);
  });
});

describe("originRefusal", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is a 403 that names no secret and logs nothing secret", () => {
    const logged: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
    const r = originRefusal(event({ [ORIGIN_HEADER]: "attacker-guess" }));
    expect(r.statusCode).toBe(403);
    expect(r.headers?.["cache-control"]).toBe("no-store");
    expect(r.body).not.toContain("attacker-guess");
    expect(logged.join("\n")).not.toContain("attacker-guess");
    expect(logged.join("\n")).not.toContain(SECRET);
  });
});
