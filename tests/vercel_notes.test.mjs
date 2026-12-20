import assert from "node:assert/strict";
import test from "node:test";
import handler, { signSession } from "../api/index.mjs";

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

test("repository note feed pages through pull requests and includes closed ticket comments", async t => {
  const config = {
    MADANG_GITHUB_REPO: "test/yard",
    GITHUB_TOKEN: "unit-test",
    MADANG_PASSCODE: "unit-test-passcode",
    MADANG_TOKEN_SECRET: "unit-test-only",
  };
  const previous = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
  Object.assign(process.env, config);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const rep = "https://api.github.com/repos/test/yard";
  const requests = [];
  t.mock.method(globalThis, "fetch", async (input, opts) => {
    assert.equal(opts?.method ?? "GET", "GET");
    const url = new URL(input);
    requests.push(url.pathname);
    if (url.pathname.endsWith("/issues/comments")) {
      assert.equal(url.searchParams.get("since"), "2026-12-19T23:59:59.000Z");
      const index = Number(url.searchParams.get("page"));
      if (index === 3) return Response.json([]);
      return Response.json([{ id: index + 10, body: "Follow up", issue_url: `${rep}/issues/${index}`,
        created_at: "2026-12-20T00:00:00Z" }]);
    }
    if (url.pathname.endsWith("/issues/1")) return Response.json({ pull_request: {} });
    if (url.pathname.endsWith("/issues/2")) {
      return Response.json({ number: 2, state: "closed", title: "Closed ticket",
        labels: [{ name: "to:moru" }], html_url: "https://example.test/issues/2" });
    }
    return new Response(null, { status: 404 });
  });
  const spec = mockRes();
  await handler({ method: "GET", url: "/api/openapi.json", headers: {} }, spec);
  assert.ok(JSON.parse(spec.body).paths["/api/notes"]);
  const path = "/api/notes?updated_since=2026-12-20T00:00:00Z&per_page=1";
  const read = async (url, cookie) => {
    const res = mockRes();
    await handler({ method: "GET", url, headers: cookie ? { cookie } : {} }, res);
    return res;
  };
  assert.equal((await read(path)).statusCode, 401);
  const cookie = `madang_session=${signSession("owner", process.env.MADANG_TOKEN_SECRET)}`;
  const first = await read(path, cookie);
  assert.equal(first.statusCode, 200);
  assert.deepEqual(JSON.parse(first.body), { ok: true, comments: [], has_more: true });
  const second = JSON.parse((await read(path + "&page=2", cookie)).body);
  assert.equal(second.comments[0].comment.id, 12);
  assert.equal(second.comments[0].issue.status, "closed");
  assert.deepEqual(second.comments[0].issue.to, ["moru"]);
  assert.equal(second.has_more, true);
  assert.deepEqual(JSON.parse((await read(path + "&page=3", cookie)).body), { ok: true, comments: [], has_more: false });
  assert.equal((await read("/api/notes", cookie)).statusCode, 400);
  assert.equal(requests.filter(path => path.endsWith("/issues/comments")).length, 3);
});
