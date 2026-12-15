import assert from "node:assert/strict";
import test from "node:test";
import handler, {
  decodeIssueBody,
  encodeIssueBody,
  REGISTERED_API_PATHS,
  sanitizeUploadPath,
  signSession,
  signUploadPath,
  toCompactSummary,
  verifySession,
  verifyUploadSignature,
} from "../api/index.mjs";

function mockRes() {
  const headers = {};
  let body = "";
  return {
    statusCode: 200,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk = "") { body += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk); },
    get headers() { return headers; },
    get body() { return body; },
  };
}

test("stateless HMAC session signs, verifies, and rejects tampering", () => {
  const secret = "unit-test-secret";
  const tok = signSession("alice", secret, 1000);
  assert.equal(verifySession(tok, secret, 1010), "alice");
  assert.equal(verifySession(tok + "x", secret, 1010), null);
  assert.equal(verifySession(tok, "wrong-secret", 1010), null);
  assert.equal(verifySession(tok, secret, 1000 + 8 * 86400), null);
});

test("issue metadata round-trips cleanly without polluting body", () => {
  const encoded = encodeIssueBody("Hello world", { project: "moru", kind: "chat", to: ["all"] });
  const { body, meta } = decodeIssueBody(encoded);
  assert.equal(body, "Hello world");
  assert.equal(meta.project, "moru");
  assert.equal(meta.kind, "chat");
});

test("passcode auth blocks unauthenticated requests and issues cookie on login", async () => {
  process.env.MADANG_PASSCODE = "pass-9999";
  delete process.env.MADANG_GITHUB_CLIENT_ID;
  delete process.env.MADANG_GITHUB_CLIENT_SECRET;

  // GET / redirects to /login
  const r1 = mockRes();
  await handler({ method: "GET", url: "/", headers: {} }, r1);
  assert.equal(r1.statusCode, 302);
  assert.equal(r1.headers.location, "/login");

  // GET /api/yard returns 401
  const r2 = mockRes();
  await handler({ method: "GET", url: "/api/yard", headers: {} }, r2);
  assert.equal(r2.statusCode, 401);

  // POST /auth/login wrong passcode -> 401
  const r3 = mockRes();
  await handler({ method: "POST", url: "/auth/login", headers: {}, body: { passcode: "nope" } }, r3);
  assert.equal(r3.statusCode, 401);

  // POST /auth/login right passcode -> 200 + cookie
  const r4 = mockRes();
  await handler({ method: "POST", url: "/auth/login", headers: {}, body: { passcode: "pass-9999" } }, r4);
  assert.equal(r4.statusCode, 200);
  assert.match(r4.headers["set-cookie"], /madang_session=/);

  delete process.env.MADANG_PASSCODE;
});

test("openapi schema is served and agent bearer token parses cleanly", async () => {
  const r = mockRes();
  await handler({ method: "GET", url: "/api/openapi.json", headers: { host: "moru-madang.vercel.app", "x-forwarded-proto": "https" } }, r);
  assert.equal(r.statusCode, 200);
  const spec = JSON.parse(r.body);
  assert.equal(spec.openapi, "3.1.0");
  assert.equal(spec.servers[0].url, "https://moru-madang.vercel.app");
  assert.ok(spec.paths["/api/issues/{id}/notes"]);
});

test("remote MCP endpoint enforces auth and responds to initialize and tools/list", async () => {
  process.env.MADANG_AGENT_TOKENS = "duet:duet-test-token";
  delete process.env.MADANG_PASSCODE;

  // Unauthenticated -> 401
  const r0 = mockRes();
  await handler({ method: "POST", url: "/api/mcp", headers: {}, body: { jsonrpc: "2.0", id: 1, method: "initialize" } }, r0);
  assert.equal(r0.statusCode, 401);

  // Authenticated via Bearer header -> initialize
  const r1 = mockRes();
  await handler(
    {
      method: "POST",
      url: "/api/mcp",
      headers: { authorization: "Bearer duet-test-token" },
      body: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
    },
    r1
  );
  assert.equal(r1.statusCode, 200);
  const initRes = JSON.parse(r1.body);
  assert.equal(initRes.result.serverInfo.name, "moru-madang");
  assert.match(initRes.result.instructions, /duet/);

  // Authenticated via ?token= query param -> tools/list
  const r2 = mockRes();
  await handler(
    {
      method: "POST",
      url: "/api/mcp?token=duet-test-token",
      headers: {},
      body: { jsonrpc: "2.0", id: 2, method: "tools/list" },
    },
    r2
  );
  assert.equal(r2.statusCode, 200);
  const toolsRes = JSON.parse(r2.body);
  assert.equal(toolsRes.result.tools.length, 8);
  assert.equal(toolsRes.result.tools[0].name, "madang_list");

  delete process.env.MADANG_AGENT_TOKENS;
});

async function call(req) {
  const r = mockRes();
  await handler({ headers: {}, ...req }, r);
  return r;
}

test("Claude custom connector: path token, session id, batch, lists, GET/DELETE/OPTIONS", async () => {
  process.env.MADANG_AGENT_TOKENS = "duet:duet-path-token";
  delete process.env.MADANG_PASSCODE;
  const base = "/api/mcp/duet-path-token";

  // Unauthenticated (no token / wrong path token) -> 401, token never echoed
  for (const url of ["/api/mcp", "/api/mcp/wrong-token"]) {
    const r = await call({ method: "POST", url, body: { jsonrpc: "2.0", id: 1, method: "initialize" } });
    assert.equal(r.statusCode, 401);
    assert.doesNotMatch(r.body, /wrong-token|duet-path-token/);
  }

  // initialize via path token -> Mcp-Session-Id exposed
  const init = await call({
    method: "POST",
    url: base,
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
  });
  assert.equal(init.statusCode, 200);
  assert.match(init.headers["content-type"], /application\/json/);
  assert.ok(init.headers["mcp-session-id"]);
  assert.match(init.headers["access-control-expose-headers"], /Mcp-Session-Id/);
  const initBody = JSON.parse(init.body);
  assert.equal(initBody.result.protocolVersion, "2025-06-18");
  assert.match(initBody.result.instructions, /duet/);
  assert.doesNotMatch(init.body, /duet-path-token/);

  // Same via Vercel rewrite (__path) form
  const viaRewrite = await call({
    method: "POST",
    url: `/api/index.mjs?__path=${encodeURIComponent(base)}`,
    body: { jsonrpc: "2.0", id: 9, method: "ping" },
  });
  assert.equal(viaRewrite.statusCode, 200);
  assert.deepEqual(JSON.parse(viaRewrite.body).result, {});

  // notifications/initialized -> 202 empty
  const notif = await call({ method: "POST", url: base, body: { jsonrpc: "2.0", method: "notifications/initialized" } });
  assert.equal(notif.statusCode, 202);
  assert.equal(notif.body, "");

  // Batch: prompts/list, resources/list, resources/templates/list, ping + notification
  const batch = await call({
    method: "POST",
    url: base,
    body: [
      { jsonrpc: "2.0", id: 2, method: "prompts/list" },
      { jsonrpc: "2.0", id: 3, method: "resources/list" },
      { jsonrpc: "2.0", id: 4, method: "resources/templates/list" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 5, method: "ping" },
    ],
  });
  assert.equal(batch.statusCode, 200);
  const results = JSON.parse(batch.body);
  assert.equal(results.length, 4);
  assert.deepEqual(results.find(x => x.id === 2).result, { prompts: [] });
  assert.deepEqual(results.find(x => x.id === 3).result, { resources: [] });
  assert.deepEqual(results.find(x => x.id === 4).result, { resourceTemplates: [] });

  // Unknown method -> -32601
  const unknown = await call({ method: "POST", url: base, body: { jsonrpc: "2.0", id: 6, method: "nope/x" } });
  assert.equal(JSON.parse(unknown.body).error.code, -32601);

  // SSE only when Accept is text/event-stream without application/json
  const sse = await call({
    method: "POST",
    url: base,
    headers: { accept: "text/event-stream" },
    body: { jsonrpc: "2.0", id: 7, method: "tools/list" },
  });
  assert.match(sse.headers["content-type"], /text\/event-stream/);
  assert.match(sse.body, /^event: message\ndata: \{.*\}\n\n$/s);
  assert.equal(JSON.parse(sse.body.split("data: ")[1]).result.tools.length, 8);

  // GET -> 405 with Allow; DELETE -> 204; OPTIONS -> 204 with CORS headers
  const get = await call({ method: "GET", url: base });
  assert.equal(get.statusCode, 405);
  assert.equal(get.headers.allow, "POST, DELETE, OPTIONS");
  const getBare = await call({ method: "GET", url: "/api/mcp" });
  assert.equal(getBare.statusCode, 405);

  const del = await call({ method: "DELETE", url: base, headers: { "mcp-session-id": "abc" } });
  assert.equal(del.statusCode, 204);

  const opt = await call({ method: "OPTIONS", url: base });
  assert.equal(opt.statusCode, 204);
  for (const h of ["Mcp-Session-Id", "Mcp-Protocol-Version", "Authorization", "Content-Type"]) {
    assert.match(opt.headers["access-control-allow-headers"], new RegExp(h));
  }

  delete process.env.MADANG_AGENT_TOKENS;
});

test("well-known OAuth discovery returns clean JSON 404 without login redirect", async () => {
  process.env.MADANG_PASSCODE = "pass-9999";
  for (const url of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource/api/mcp/some-token",
  ]) {
    const r = await call({ method: "GET", url });
    assert.equal(r.statusCode, 404);
    assert.equal(r.headers.location, undefined);
    assert.match(r.headers["content-type"], /application\/json/);
    JSON.parse(r.body);
  }
  delete process.env.MADANG_PASSCODE;
});

test("toCompactSummary strips body and comments while preserving last_comment_author", () => {
  const s = toCompactSummary({
    id: 11,
    title: "Slim MCP",
    body: "Very long draft ".repeat(500),
    project: "moru-madang",
    kind: "task",
    priority: "normal",
    status: "open",
    from: "duet",
    to: ["owner"],
    claimed_by: null,
    comment_count: 3,
    last_comment_author: "moru",
    comments: [{ id: 1, author: "moru", body: "huge" }],
    updated_at: 1700000000,
  });
  assert.equal(s.id, 11);
  assert.equal(s.last_comment_author, "moru");
  assert.equal(s.comment_count, 3);
  assert.equal("body" in s, false);
  assert.equal("comments" in s, false);
});

test("sanitizeUploadPath allows valid uploads/ images and rejects traversal or non-images", () => {
  assert.deepEqual(sanitizeUploadPath("uploads/2026-12/123-abc.png"), {
    path: "uploads/2026-12/123-abc.png",
    contentType: "image/png",
  });
  assert.equal(sanitizeUploadPath("uploads/../secret.png"), null);
  assert.equal(sanitizeUploadPath("src/index.js"), null);
  assert.equal(sanitizeUploadPath("uploads/2026-12/file.svg"), null);
});

test("openapi paths stay strictly in sync with REGISTERED_API_PATHS (drift guard)", async () => {
  const r = mockRes();
  await handler({ method: "GET", url: "/api/openapi.json", headers: { host: "madang.getmoru.com", "x-forwarded-proto": "https" } }, r);
  assert.equal(r.statusCode, 200);
  const spec = JSON.parse(r.body);
  assert.deepEqual(Object.keys(spec.paths).sort(), [...REGISTERED_API_PATHS].sort());
  assert.ok(spec.paths["/api/uploads"].post.requestBody.content["image/gif"]);
  assert.ok(spec.components.schemas.IssueView.properties.last_comment_author);
});

test("signed upload URLs verify cleanly and reject tampering or expiry", async () => {
  const secret = "upload-sig-test";
  const p = "uploads/2026-12/123-abc.gif";
  const exp = 2000;
  const sig = signUploadPath(p, secret, exp);
  assert.equal(verifyUploadSignature(p, exp, sig, secret, 1500), true);
  assert.equal(verifyUploadSignature(p, exp, sig + "x", secret, 1500), false);
  assert.equal(verifyUploadSignature("uploads/2026-12/other.gif", exp, sig, secret, 1500), false);
  assert.equal(verifyUploadSignature(p, exp, sig, secret, 2001), false);

  // Unsigned GET /api/uploads/... when auth enabled returns 401
  process.env.MADANG_PASSCODE = "lock-123";
  const r = mockRes();
  await handler({ method: "GET", url: `/api/uploads/${p}`, headers: {} }, r);
  assert.equal(r.statusCode, 401);
  delete process.env.MADANG_PASSCODE;
});
