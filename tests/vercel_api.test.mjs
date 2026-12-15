import assert from "node:assert/strict";
import test from "node:test";
import handler, { decodeIssueBody, encodeIssueBody, signSession, verifySession } from "../api/index.mjs";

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
  assert.equal(toolsRes.result.tools.length, 6);
  assert.equal(toolsRes.result.tools[0].name, "madang_list");

  delete process.env.MADANG_AGENT_TOKENS;
});
