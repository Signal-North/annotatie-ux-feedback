import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { APIGatewayProxyEventV2, Context } from "aws-lambda";
import { handler } from "../src/handler.js";

// The deployed Lambda refuses anything that did not come through CloudFront (origin lock).
describe("auth handler origin lock", () => {
  const before = process.env.ORIGIN_SECRET;
  beforeAll(() => {
    process.env.ORIGIN_SECRET = "test-origin-secret-0123456789abcdef";
  });
  afterAll(() => {
    if (before === undefined) delete process.env.ORIGIN_SECRET;
    else process.env.ORIGIN_SECRET = before;
  });

  const call = (headers: Record<string, string>) =>
    handler(
      { rawPath: "/oauth/token", rawQueryString: "", headers, requestContext: { http: { method: "POST", path: "/oauth/token", sourceIp: "203.0.113.9" } } } as unknown as APIGatewayProxyEventV2,
      {} as Context,
    );

  it("refuses a direct call to the execute-api endpoint (no secret header)", async () => {
    const r = await call({ "content-type": "application/json" });
    expect(r.statusCode).toBe(403);
  });

  it("refuses a wrong secret", async () => {
    const r = await call({ "x-origin-verify": "guess" });
    expect(r.statusCode).toBe(403);
    expect(r.body).not.toContain("guess");
  });
});
