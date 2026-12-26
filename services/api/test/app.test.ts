import { beforeAll, describe, expect, it } from "vitest";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import type { CaptureFile } from "@annotatie/core";
import { Service } from "@annotatie/store";
import { createApp } from "../src/app.js";
import type { CaptureStore } from "../src/captures.js";
import { sanitisePageCopy } from "../src/captures.js";
import { freshDb } from "../../../packages/store/test/helpers.js";

const BASE = "https://annotatie.test";
const SHOP = "https://shop.example.com";
let sign: (claims: Record<string, unknown>, aud?: string, key?: CryptoKey) => Promise<string>;
let otherKey: CryptoKey;
let app: ReturnType<typeof createApp>;
let svc: Service;
let ownerId: string;
let jwks: ReturnType<typeof createLocalJWKSet>;

const fakeCaptures: CaptureStore = {
  async uploadPolicies(_s, _i, files) {
    return Object.fromEntries(files.map((f) => [f, { url: "https://s3.test/bucket", fields: { key: `pending/${f}` } }]));
  },
  async confirm(_s, _i, claimed) {
    return { files: Object.fromEntries(Object.entries(claimed).map(([f, v]) => [f, { size: v.size }])), notes: [] };
  },
  async viewUrl(_s, _i, f: CaptureFile) {
    return `https://s3.test/view/${f}`;
  },
  async html() {
    return Buffer.from("gz");
  },
  async bytes() {
    return Buffer.from("RIFF0000WEBP");
  },
  async purge() {},
};

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const other = await generateKeyPair("ES256");
  otherKey = other.privateKey as CryptoKey;
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256", use: "sig" };
  sign = (claims, aud = `${BASE}/api`, key = privateKey as CryptoKey) =>
    new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid: "k1" }).setIssuer(BASE).setAudience(aud).setIssuedAt().setExpirationTime("5m").sign(key);
  svc = new Service(await freshDb(), { autoApproveAllowed: true, baseUrl: BASE });
  ownerId = await svc.createUser("Riley Chen", "riley@example.com");
  jwks = createLocalJWKSet({ keys: [jwk] });
  app = createApp({ svc, captures: fakeCaptures, baseUrl: BASE, keys: jwks, vapidPublicKey: async () => "vapid", buildSha: "abc1234" });
});

function ev(method: string, path: string, opts: { token?: string; body?: unknown; origin?: string; fetchSite?: string; query?: Record<string, string> } = {}): APIGatewayProxyEventV2 {
  return {
    rawPath: path,
    requestContext: { http: { method } },
    headers: {
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.fetchSite ? { "sec-fetch-site": opts.fetchSite } : {}),
    },
    queryStringParameters: opts.query,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  } as unknown as APIGatewayProxyEventV2;
}

async function call(...a: Parameters<typeof ev>) {
  const r = await app(ev(...a));
  const headers = (r.headers ?? {}) as Record<string, string>;
  const isJson = headers["content-type"]?.startsWith("application/json");
  return { status: r.statusCode!, body: r.body ? (isJson ? JSON.parse(r.body) : r.body) : null, headers };
}

const portal = () => sign({ sub: ownerId, client_id: "annotatie-portal", scope: "openid offline_access" });
const widgetTok = (site: string, sub = "host-1") => sign({ sub, client_id: `site:${site}`, scope: "report", site, name: "Sam Patel" });

describe("health and routing", () => {
  it("answers the health check with the build sha", async () => {
    const r = await call("GET", "/api/health");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: "ok", service: "annotatie-api", version: "abc1234" });
    expect(r.headers["cache-control"]).toBe("no-store");
  });

  it("404 for unknown routes, 401 without a token", async () => {
    expect((await call("GET", "/api/does-not-exist")).status).toBe(404);
    const r = await call("GET", "/api/me");
    expect(r.status).toBe(401);
    expect(r.headers["www-authenticate"]).toContain("Bearer");
  });
});

describe("token checks", () => {
  it("refuses an MCP-audience token, a forged token and an unknown client", async () => {
    expect((await call("GET", "/api/me", { token: await sign({ sub: ownerId, client_id: "x", gid: "g" }, `${BASE}/mcp`) })).status).toBe(401);
    expect((await call("GET", "/api/me", { token: await sign({ sub: ownerId, client_id: "annotatie-portal" }, `${BASE}/api`, otherKey) })).status).toBe(401);
    expect((await call("GET", "/api/me", { token: await sign({ sub: ownerId, client_id: "some-agent" }) })).status).toBe(401);
  });

  it("the portal reads its user", async () => {
    const r = await call("GET", "/api/me", { token: await portal() });
    expect(r.status).toBe(200);
    expect(r.body.user.name).toBe("Riley Chen");
  });
});

describe("portal and widget over HTTP", () => {
  it("full flow: site, report with capture, draft, approve, undo, reject", async () => {
    const tok = await portal();
    const site = (await call("POST", "/api/sites", { token: tok, body: { name: "Acme Shop", origins: [SHOP] } })).body;
    expect(site.role).toBe("owner");
    const wt = await widgetTok(site.id);

    // origin checks
    expect((await call("GET", "/api/w/items", { token: wt })).status).toBe(403);
    expect((await call("GET", "/api/w/items", { token: wt, origin: "https://evil.example" })).status).toBe(403);
    // a widget token can't use portal routes; a portal token can't use widget routes
    expect((await call("GET", "/api/me", { token: wt, origin: SHOP })).status).toBe(403);
    expect((await call("GET", "/api/w/items", { token: tok })).status).toBe(403);

    const created = await call("POST", "/api/w/items", {
      token: wt,
      origin: SHOP,
      body: {
        body: "Price looks wrong",
        page: { url: `${SHOP}/cart`, path: "/cart" },
        anchor: { selector: "#total" },
        capture: { context: { url: `${SHOP}/cart`, viewport: { width: 390, height: 844 }, method: "dom" }, files: { page: { size: 10 }, html: { size: 5 }, bogus: {} } },
      },
    });
    expect(created.status).toBe(201);
    expect(created.headers["access-control-allow-origin"]).toBe(SHOP);
    expect(Object.keys(created.body.uploads).sort()).toEqual(["html", "page"]);
    const itemId = created.body.item.id;

    const conf = await call("POST", `/api/w/items/${itemId}/capture`, { token: wt, origin: SHOP, body: { files: { page: { size: 10, sha256: "x" }, html: { size: 5, sha256: "y" } } } });
    expect(conf.status).toBe(200);
    expect(conf.body.capture.confirmed).toBe(true);

    const view = await call("GET", `/api/w/items/${itemId}/capture/page`, { token: wt, origin: SHOP });
    expect(view.body.url).toBe("https://s3.test/view/page");
    const html = await call("GET", `/api/sites/${site.id}/items/${itemId}/capture/html`, { token: tok });
    expect(html.headers["content-type"]).toContain("text/plain");
    expect(html.headers["content-security-policy"]).toContain("sandbox");

    expect((await call("GET", "/api/w/items", { token: wt, origin: SHOP, query: { path: "/cart" } })).body.items).toHaveLength(1);
    expect((await call("GET", "/api/w/items", { token: await widgetTok(site.id, "host-2"), origin: SHOP, query: { mine: "1" } })).body.items).toHaveLength(0);

    await call("POST", `/api/sites/${site.id}/items/${itemId}/messages`, { token: tok, body: { body: "Checking the tax rule", visibility: "internal" } });
    const draft = await svc.postMessage(
      { kind: "agent", userId: ownerId, name: "Riley Chen", sites: null, scopes: new Set(["reply:user"]), via: { kind: "agent" } },
      site.id,
      itemId,
      { body: "Fixed in the next release", visibility: "user" },
    );
    let thread = await call("GET", `/api/w/items/${itemId}`, { token: wt, origin: SHOP });
    expect(thread.body.messages.map((m: { body: string }) => m.body)).toEqual(["Price looks wrong"]);

    expect((await call("GET", "/api/attention", { token: tok })).body.drafts).toHaveLength(1);

    const approved = await call("POST", `/api/sites/${site.id}/items/${itemId}/messages/${draft.id}/approve`, { token: tok, body: {} });
    expect(approved.body.state).toBe("published");
    const undo = await call("POST", `/api/sites/${site.id}/items/${itemId}/messages/${draft.id}/undo`, { token: tok });
    expect(undo.body.state).toBe("draft");
    const rej = await call("POST", `/api/sites/${site.id}/items/${itemId}/messages/${draft.id}/reject`, { token: tok, body: { reason: "Not yet true" } });
    expect(rej.body.state).toBe("rejected");

    thread = await call("GET", `/api/w/items/${itemId}`, { token: wt, origin: SHOP });
    expect(thread.body.messages).toHaveLength(1);

    const reply = await call("POST", `/api/w/items/${itemId}/messages`, { token: wt, origin: SHOP, body: { body: "Any news?" } });
    expect(reply.status).toBe(201);
    expect(reply.body.via).toBeUndefined();

    // the reporter closes once the team marks it resolved; nobody else can
    expect((await call("POST", `/api/w/items/${itemId}/close`, { token: wt, origin: SHOP })).status).toBe(409);
    await call("PATCH", `/api/sites/${site.id}/items/${itemId}`, { token: tok, body: { status: "resolved" } });
    expect((await call("POST", `/api/w/items/${itemId}/close`, { token: await widgetTok(site.id, "host-2"), origin: SHOP })).status).toBe(404);
    const closed = await call("POST", `/api/w/items/${itemId}/close`, { token: wt, origin: SHOP });
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe("closed");

    const other = (await call("POST", "/api/sites", { token: tok, body: { name: "Other", origins: [SHOP] } })).body;
    expect((await call("GET", `/api/w/items/${itemId}`, { token: await widgetTok(other.id), origin: SHOP })).status).toBe(404);
  });

  it("validation errors are 400 with a message", async () => {
    const r = await call("POST", "/api/sites", { token: await portal(), body: { name: "", origins: ["ftp://x"] } });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_request");
  });

  it("updates: a widget token from an allowed origin reads them and marks them seen; nothing else does", async () => {
    const tok = await portal();
    const site = (await call("POST", "/api/sites", { token: tok, body: { name: "Updates Shop", origins: [SHOP] } })).body;
    const wt = await widgetTok(site.id, "host-u");
    const first = await call("GET", "/api/w/updates", { token: wt, origin: SHOP });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ user: "host-u", intro: true, updates: [] });
    expect(Date.parse(first.body.since)).toBeLessThanOrEqual(Date.parse(first.body.asAt));
    // The dialogue was for someone else (the sign-in has changed since): answered, and nothing is marked.
    const other = await call("POST", "/api/w/updates/seen", { token: wt, origin: SHOP, body: { asAt: first.body.asAt, intro: true, user: "host-before" } });
    expect(other.status).toBe(204);
    expect((await call("GET", "/api/w/updates", { token: wt, origin: SHOP })).body).toMatchObject({ since: first.body.since, intro: true });
    expect((await call("POST", "/api/w/updates/seen", { token: wt, origin: SHOP, body: { asAt: first.body.asAt, user: 7 } })).status).toBe(400);
    const seen = await call("POST", "/api/w/updates/seen", { token: wt, origin: SHOP, body: { asAt: first.body.asAt, intro: true } });
    expect(seen.status).toBe(204);
    expect(seen.headers["access-control-allow-origin"]).toBe(SHOP);
    expect((await call("GET", "/api/w/updates", { token: wt, origin: SHOP })).body.intro).toBe(false);
    expect((await call("POST", "/api/w/updates/seen", { token: wt, origin: SHOP, body: { asAt: "soon" } })).status).toBe(400);

    expect((await call("GET", "/api/w/updates", { token: tok })).status).toBe(403);
    expect((await call("POST", "/api/w/updates/seen", { token: tok, body: { asAt: first.body.asAt } })).status).toBe(403);
    expect((await call("GET", "/api/w/updates", { token: wt, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("POST", "/api/w/updates/seen", { token: wt, origin: "https://evil.example", body: { asAt: first.body.asAt } })).status).toBe(403);
    expect((await call("GET", "/api/w/updates", { origin: SHOP })).status).toBe(401);
  });

  it("preflight answers CORS for the widget only", async () => {
    const r = await call("OPTIONS", "/api/w/items", { origin: SHOP });
    expect(r.status).toBe(204);
    expect(r.headers["access-control-allow-origin"]).toBe(SHOP);
    const p = await call("OPTIONS", "/api/me", { origin: SHOP });
    expect(p.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("a site in privacy mode", () => {
  it("takes no picture, no page copy and no words of the part, whatever the widget sends", async () => {
    const tok = await portal();
    const site = (await call("POST", "/api/sites", { token: tok, body: { name: "Quiet Shop", origins: [SHOP] } })).body;
    const wt = await widgetTok(site.id);
    const send = () =>
      call("POST", "/api/w/items", {
        token: wt,
        origin: SHOP,
        body: {
          body: "It broke",
          page: { url: `${SHOP}/cart?who=Words`, path: "/cart" },
          anchor: { selector: 'main > button[aria-label="Words"]', label: "button “Words”" },
          capture: {
            context: { url: `${SHOP}/cart?who=Words`, viewport: { width: 390, height: 844 }, method: "dom" },
            part: { selector: "button", label: "button “Words”", name: "Words", text: "Words", outerHTML: "<button>Words</button>", box: {} },
            files: { page: { size: 10 }, pageMarked: { size: 10 }, closeup: { size: 10 }, html: { size: 5 } },
          },
        },
      });
    const files = { page: { size: 10, sha256: "x" }, html: { size: 5, sha256: "y" } };

    // Turned on between a report and its files: they are not taken either.
    const before = await send();
    expect(Object.keys(before.body.uploads)).toHaveLength(4);
    expect((await call("PATCH", `/api/sites/${site.id}`, { token: tok, body: { privacyMode: true } })).status).toBe(200);
    const late = await call("POST", `/api/w/items/${before.body.item.id}/capture`, { token: wt, origin: SHOP, body: { files } });
    expect(late.body.capture.files).toEqual({});

    const created = await send();
    expect(created.status).toBe(201);
    expect(created.body.uploads).toEqual({});
    expect(JSON.stringify(created.body.item)).not.toContain("Words");
    expect(created.body.item).toMatchObject({ anchor: { selector: "main > button", label: "button" }, capture: { files: {}, context: { method: "none", privacyMode: true } } });
    const id = created.body.item.id;
    expect((await call("POST", `/api/w/items/${id}/capture`, { token: wt, origin: SHOP, body: { files } })).body.capture.files).toEqual({});
    for (const f of ["page", "html"]) expect((await call("GET", `/api/sites/${site.id}/items/${id}/capture/${f}`, { token: tok })).status).toBe(404);
  });
});

describe("a report on a large part", () => {
  it("is taken when the part's name is long, as a whole pane's words are, and the name is cut", async () => {
    const tok = await portal();
    const site = (await call("POST", "/api/sites", { token: tok, body: { name: "Big Pane", origins: [SHOP] } })).body;
    const wt = await widgetTok(site.id);
    // The widget names a part by its words, cut at 500 characters.
    const words = "Back to the list of everything you have saved here ".repeat(12).slice(0, 500);
    const created = await call("POST", "/api/w/items", {
      token: wt,
      origin: SHOP,
      body: {
        body: "A link from the log page would help",
        page: { url: `${SHOP}/log`, path: "/log" },
        anchor: { selector: "main", label: "main “Back to the action log …”" },
        capture: {
          context: { url: `${SHOP}/log`, viewport: { width: 1280, height: 800 }, method: "dom" },
          part: { selector: "main", label: "main “Back to the action log …”", name: words, text: words, outerHTML: "<main>Back</main>", box: {} },
          files: {},
        },
      },
    });
    expect(created.status).toBe(201);
    const { item } = (await call("GET", `/api/sites/${site.id}/items/${created.body.item.id}`, { token: tok })).body;
    expect(item.capture.part.name).toBe(words.slice(0, 300));
  });
});

describe("the fields the widget fills in by itself", () => {
  type Sent = { page?: object; context?: object; part?: object };
  let tok: string;
  let siteId: string;
  beforeAll(async () => {
    tok = await portal();
    siteId = (await call("POST", "/api/sites", { token: tok, body: { name: "Long Words", origins: [SHOP] } })).body.id;
  });
  const send = async (over: Sent) =>
    call("POST", "/api/w/items", {
      token: await widgetTok(siteId),
      origin: SHOP,
      body: {
        body: "The list is empty",
        page: { url: `${SHOP}/list`, path: "/list", ...over.page },
        capture: { context: { url: `${SHOP}/list`, method: "dom", ...over.context }, part: { selector: "main", box: {}, ...over.part }, files: {} },
      },
    });
  const stored = async (over: Sent) => {
    const r = await send(over);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return (await call("GET", `/api/sites/${siteId}/items/${r.body.item.id}`, { token: tok })).body.item;
  };
  const long = "x".repeat(1000);

  it.each([
    ["page.title", { page: { title: long } }, 300],
    ["page.route", { page: { route: long } }, 200],
    ["capture.context.title", { context: { title: long } }, 300],
    ["capture.context.route", { context: { route: long } }, 200],
    ["capture.context.userAgent", { context: { userAgent: long } }, 500],
    ["capture.part.role", { part: { role: long } }, 60],
    ["capture.part.name", { part: { name: long.slice(0, 500) } }, 300],
  ] as Array<[string, Sent, number]>)("%s over its limit is cut, and the report is taken", async (field, over, max) => {
    const item = await stored(over);
    expect(field.split(".").reduce((o, k) => o[k], item)).toBe("x".repeat(max));
  });

  it("a cut never leaves half a character", async () => {
    expect((await stored({ page: { title: `${"x".repeat(299)}😀 and more` } })).page.title).toBe("x".repeat(299));
  });

  it.each([
    ["page.title", { page: { title: 7 } }],
    ["capture.context.title", { context: { title: 7 } }],
    ["capture.part.name", { part: { name: 7 } }],
  ] as Array<[string, Sent]>)("%s of the wrong type is refused", async (_field, over) => {
    const r = await send(over);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_request");
  });

  it("a blank part name is left out", async () => {
    expect((await stored({ part: { name: "   " } })).capture.part).not.toHaveProperty("name");
  });

  it.each([
    ["page.url", { page: { url: `${SHOP}/${"x".repeat(2000)}` } }],
    ["page.path", { page: { path: `/${"x".repeat(2000)}` } }],
    ["capture.context.url", { context: { url: `${SHOP}/${"x".repeat(2000)}` } }],
    ["capture.context.buildId", { context: { buildId: long } }],
    ["capture.part.selector", { part: { selector: "x".repeat(2001) } }],
  ] as Array<[string, Sent]>)("%s is never cut: over its limit it is refused", async (_field, over) => {
    const r = await send(over);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("too_long");
  });
});

describe("a part with a long accessible name", () => {
  // A part with no aria-label is named by its text (sdk-browser anchor.ts accessibleName), so a block of a
  // data-dense page gives a name of hundreds of characters. The widget sent up to 500 and the server refused
  // anything over 300, so the whole report failed with "Something went wrong on the server" (CIS staging,
  // 22 Dec 2026). Like the part's text, outerHTML and ancestors, the name is now trimmed and kept, never refused.
  it("is trimmed to 300 characters and the report is taken", async () => {
    const tok = await portal();
    const site = (await call("POST", "/api/sites", { token: tok, body: { name: "Busy Shop", origins: [SHOP] } })).body;
    const name = "Boat 7 NZL 3rd 1.2 kn faster ".repeat(20).trim();
    expect(name.length).toBeGreaterThan(500);
    const r = await call("POST", "/api/w/items", {
      token: await widgetTok(site.id),
      origin: SHOP,
      body: {
        body: "The gap column is wrong",
        page: { url: `${SHOP}/race/1`, path: "/race/1" },
        capture: {
          context: { url: `${SHOP}/race/1`, viewport: { width: 1440, height: 900 }, method: "dom" },
          part: { selector: "main > section", label: "region “Boat 7 NZL …”", name: name.slice(0, 500), text: name.slice(0, 500), box: {} },
          files: { page: { size: 10 } },
        },
      },
    });
    expect(r.status).toBe(201);
    expect(r.body.item.capture.part.name).toBe(name.slice(0, 300).trim());
  });
});

describe("page copy sanitising (server side)", () => {
  it("removes scripts, handlers, javascript: and data:text/html URLs, frames and base", () => {
    const dirty = `<!doctype html><html><head><base href="https://evil/"><meta http-equiv="refresh" content="0;url=https://evil"><link rel="stylesheet" href="https://evil/x.css"><script>alert(1)</script></head>
      <body onload="x()"><a href="javascript:alert(1)">a</a><a href="JaVa&#x09;script:alert(1)">b</a><img src="x" onerror="alert(1)"><img src="https://tracker/p.gif">
      <iframe srcdoc="<script>1</script>"></iframe><object data="x"></object><form action="javascript:1"><button formaction="javascript:1">b</button></form>
      <a href="data:text/html,<script>1</script>">c</a><svg><a xlink:href="javascript:1"></a></svg><div style="background:url(https://tracker/x)">s</div>
      <style>@import url(https://evil/x.css); .a{background:url(https://evil/y)}</style><p data-annotatie-target>kept</p></body></html>`;
    const out = sanitisePageCopy(dirty);
    expect(out).not.toMatch(/<script|onload|onerror|javascript:|<iframe|<object|<base|http-equiv|<link|data:text\/html|https:\/\/tracker|@import|https:\/\/evil/i);
    expect(out).toContain("data-annotatie-target");
    expect(out).toContain("kept");
  });
});

describe("the portal as a host: GET /api/self/widget-token", () => {
  it("signs an assertion for members of Annotatie's own site and exchanges it; 404 for everyone else", async () => {
    expect((await call("GET", "/api/self/widget-token", { token: await portal() })).status).toBe(404);

    const { generateSiteKey } = await import("@annotatie/sdk-server-node");
    const { decodeJwt, decodeProtectedHeader } = await import("jose");
    const key = generateSiteKey();
    const ownerP = { kind: "person" as const, userId: ownerId, name: "Riley Chen", via: { kind: "portal" as const } };
    const site = await svc.createSite(ownerP, { name: "Annotatie", origins: [BASE] });
    const outsiderId = await svc.createUser("Ola Out", "ola@example.com");
    const seen: string[] = [];
    let refuse = false;
    const selfApp = createApp({
      svc,
      captures: fakeCaptures,
      baseUrl: BASE,
      keys: jwks,
      vapidPublicKey: async () => "vapid",
      buildSha: "abc1234",
      selfSite: async () => ({ siteId: site.id, kid: key.kid, privateKeyPem: key.privateKeyPem }),
      exchange: async (a) => {
        if (refuse) throw new Error("invalid_grant");
        seen.push(a);
        return { access_token: "widget-tok", expires_in: 300, scope: "report" };
      },
    });
    const get = async (sub: string) => {
      const r = await selfApp(ev("GET", "/api/self/widget-token", { token: await sign({ sub, client_id: "annotatie-portal", scope: "openid" }) }));
      return { status: r.statusCode!, body: JSON.parse(r.body ?? "null"), headers: r.headers as Record<string, string> };
    };

    const ok = await get(ownerId);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ siteId: site.id, access_token: "widget-tok", expires_in: 300 });
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(JSON.stringify(ok.body)).not.toContain("PRIVATE");
    expect(decodeProtectedHeader(seen[0]!)).toMatchObject({ alg: "EdDSA", kid: key.kid });
    expect(decodeJwt(seen[0]!)).toMatchObject({ iss: site.id, sub: ownerId, name: "Riley Chen", email: "riley@example.com", aud: `${BASE}/oauth/token` });

    expect((await get(outsiderId)).status).toBe(404);
    expect(seen).toHaveLength(1);

    refuse = true;
    const down = await get(ownerId);
    expect(down.status).toBe(502);
    expect(down.body.error).toBe("token_unavailable");
  });

  it("refuses widget tokens (portal only)", async () => {
    const r = await call("GET", "/api/self/widget-token", { token: await widgetTok("any") });
    expect(r.status).toBe(403);
  });
});

describe("the widget on Annotatie's own pages (same-origin GETs carry no Origin)", () => {
  it("accepts a same-origin GET without Origin when the site allows the portal's origin, and nothing else", async () => {
    const ownerP = { kind: "person" as const, userId: ownerId, name: "Riley Chen", via: { kind: "portal" as const } };
    const own = await svc.createSite(ownerP, { name: "Annotatie itself", origins: [BASE] });
    const shop = await svc.createSite(ownerP, { name: "Shop only", origins: [SHOP] });
    const ownTok = await widgetTok(own.id);
    expect((await call("GET", "/api/w/items", { token: ownTok, fetchSite: "same-origin", query: { mine: "1" } })).status).toBe(200);
    // no Origin and no same-origin marker (a script elsewhere, or a cross-site page): refused
    expect((await call("GET", "/api/w/items", { token: ownTok, query: { mine: "1" } })).status).toBe(403);
    expect((await call("GET", "/api/w/items", { token: ownTok, fetchSite: "cross-site", query: { mine: "1" } })).status).toBe(403);
    // a site that doesn't allow the portal's origin gains nothing from the marker
    expect((await call("GET", "/api/w/items", { token: await widgetTok(shop.id), fetchSite: "same-origin" })).status).toBe(403);
  });
});
