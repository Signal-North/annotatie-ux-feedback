// Origin lock: CloudFront adds a secret header to every request it sends to the HTTP API, and the
// Lambdas behind that API refuse any request without it, so the raw execute-api endpoint cannot be
// used to go around CloudFront (and its WAF). With no secret configured (local runs, and deploys that
// do not set ORIGIN_SECRET) every request is let through.
import { createHash, timingSafeEqual } from "node:crypto";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";

/** The header CloudFront adds (lower case, as API Gateway delivers it). */
export const ORIGIN_HEADER = "x-origin-verify";

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** True when the request may be served. Constant time: both sides are hashed to equal length first. */
export function originCheck(event: APIGatewayProxyEventV2, secret: string | undefined = process.env.ORIGIN_SECRET): boolean {
  if (!secret) return true;
  let got: string | undefined;
  for (const [k, v] of Object.entries(event.headers ?? {})) {
    if (k.toLowerCase() === ORIGIN_HEADER) got = v;
  }
  if (got === undefined) return false;
  return timingSafeEqual(digest(got), digest(secret));
}

/** The answer to a request that did not come through CloudFront. Never echoes or logs the header. */
export function originRefusal(event: APIGatewayProxyEventV2): APIGatewayProxyStructuredResultV2 {
  console.warn(JSON.stringify({ msg: "origin lock refused a request", path: event.rawPath }));
  return {
    statusCode: 403,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify({ error: "forbidden" }),
  };
}
