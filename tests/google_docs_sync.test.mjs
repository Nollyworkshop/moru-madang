import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import handler, { decodeIssueBody, encodeIssueBody, getAuthConfig, signSession } from "../api/index.mjs";

async function request(path, method, token, body, session) {
  const headers = {};
  const res = {
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    end(text) { this.body = JSON.parse(text); },
  };
  const auth = token ? { authorization: `Bearer ${token}` } : {};
  if (session) auth.cookie = `madang_session=${session}`;
  await handler({ url: path, method, headers: auth, body }, res);
  return { status: res.statusCode, body: res.body, headers };
}

function fixture(number, to, state = "open", title = `Issue ${number}`) {
  return { number, state, title, body: encodeIssueBody("요약\n두 번째 줄", { to, kind: "task" }), labels: [] };
}

test("Docs endpoint scopes reads and writes and reconciles retries against GitHub", async t => {
  const env = { MADANG_TOKEN_SECRET:"docs-test",
    MADANG_DOCS_TOKENS: "bird:docs-bird,geuli:docs-geuli,owner:docs-owner,newcomer:docs-newcomer",
    MADANG_GITHUB_REPO: "test/docs",
    MADANG_GITHUB_TOKEN: "fake-github",
    MADANG_PASSCODE: "test-lock",
    MADANG_LEGACY_TOKENS: "0",
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const issues = [fixture(1, ["bird"]), fixture(2, ["geuli"]), fixture(3, ["all"]), fixture(4, ["bird"], "closed")];
  issues.push(...Array.from({ length: 98 }, (_, i) => fixture(10 + i, ["geuli"])), { ...fixture(108, ["all"]), pull_request: {} });
  const fullBody = "첫 줄\n" + "가".repeat(500) + "\n마지막 줄";
  issues[0].body = encodeIssueBody(fullBody, { to: ["bird"], kind: "task" });
  const priorComments = Array.from({ length: 101 }, (_, i) => ({ body: `댓글 ${i}\n두 번째 줄` }));
  const comments = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace("/repos/test/docs", "");
    const data = options.body && JSON.parse(options.body);
    if (path.startsWith("/contents/.madang/")) return Response.json(options.method==="PUT" ? {content:{sha:"lease"}} : {content:"MA==",sha:"free"});
    if (path === "/contents/madang-auth.json") {
      const state = { roster: { newcomer: { name: "Newcomer" } } };
      const content = Buffer.from(JSON.stringify(state)).toString("base64");
      return Response.json({ content, sha: "fixture-roster" });
    }
    if (options.method === "POST" && path === "/labels") return Response.json({});
    if (options.method === "POST" && path === "/issues") {
      const created = { ...fixture(200, ["all"]), ...data, labels: data.labels.map(name => ({ name })) };
      issues.push(created);
      return Response.json(created);
    }
    if (options.method === "POST" && path === "/issues/1/comments") {
      comments.push(data);
      return Response.json(data);
    }
    if (path === "/issues/1/comments") return Response.json(comments);
    if (path === "/issues/3/comments") {
      const page = Number(searchParams.get("page"));
      return Response.json(priorComments.slice((page - 1) * 100, page * 100));
    }
    if (/^\/issues\/\d+\/comments$/.test(path)) return Response.json([]);
    if (path === "/issues/200/comments") return Response.json([]);
    if (path === "/issues") {
      const page = Number(searchParams.get("page"));
      const rows = issues.filter(row => searchParams.get("state") !== "open" || row.state === "open");
      return Response.json(rows.slice((page - 1) * 100, page * 100));
    }
    const issue = issues.find(row => path === `/issues/${row.number}`);
    assert.ok(issue, `Unexpected API request ${path}`);
    if (options.method === "PATCH") Object.assign(issue, data);
    return Response.json(issue);
  });

  const path = "/api/docs-sync";
  const newcomer = await request(path, "GET", "docs-newcomer");
  assert.equal(newcomer.status, 200);
  assert.deepEqual(newcomer.body.inbox.map(issue => issue.id), [3]);
  assert.equal((await request(path + "?token=docs-bird", "GET")).status, 401);
  assert.equal((await request(path, "GET", "docs-owner")).status, 401);
  assert.equal((await request("/api/yard", "GET", "docs-bird")).status, 401);
  const bird = await request(path, "GET", "docs-bird");
  assert.equal(bird.headers["cache-control"], "no-store");
  assert.deepEqual(bird.body.inbox.map(issue => issue.id), [1, 3]);
  assert.equal(bird.body.inbox[0].body, fullBody);
  assert.equal(bird.body.inbox[1].comments.length, 101);
  assert.deepEqual(bird.body.inbox[1].comments.at(-1), { author: "owner", body: "댓글 100\n두 번째 줄" });
  const geuli = await request(path, "GET", "docs-geuli");
  assert.deepEqual(geuli.body.inbox.map(issue => issue.id).slice(0, 2), [2, 3]);
  assert.ok(geuli.body.inbox.some(issue => issue.id === 107));

  const comment = { key: randomUUID(), createdAt: Date.now(), id: 1, body: "한 줄\n두 줄 😀", from: "owner" };
  assert.equal((await request(path, "POST", "docs-geuli", comment)).status, 404);
  assert.equal((await request(path, "POST", "docs-bird", { ...comment, id: 108 })).status, 404);
  assert.equal((await request(path, "POST", "docs-bird", { ...comment, body: "" })).status, 400);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual((await request(path, "POST", "docs-bird", comment)).body, { ok: true, issue: 1 });
  }
  assert.equal(comments.length, 1);
  assert.equal((await request(path, "POST", "docs-bird", { ...comment, body: "edited" })).status, 409);
  const start = {...comment,key:randomUUID(),body:"시작"};
  const finish = {...comment,key:randomUUID(),body:"완료: 확인"};
  assert.equal((await request(path,"POST","docs-geuli",start)).status,409);
  for (const entry of [start,finish,finish,start]) assert.equal((await request(path,"POST","docs-bird",entry)).status,200);
  assert.equal(decodeIssueBody(issues[0].body).meta.result.summary,"확인");
  const session = signSession("owner", getAuthConfig().secret);
  const issueView = await request("/api/issues/1", "GET", undefined, undefined, session);
  assert.deepEqual(issueView.body.comments.map(({ author, body }) => ({ author, body })), [
    { author: "bird", body: comment.body },
  ]);

  const post = { key: randomUUID(), createdAt: Date.now(), title: "새 글", body: "본문", kind: "task", to: ["owner"] };
  assert.equal((await request(path, "POST", "docs-bird", post)).body.issue, 200);
  const created = issues.at(-1);
  const meta = decodeIssueBody(created.body).meta;
  assert.deepEqual([meta.from, meta.kind, meta.to], ["bird", "discuss", ["all"]]);
  const seen = await request("/api/issues/200/seen", "POST", undefined, { agent: "geuli" }, session);
  assert.equal(seen.status, 200);
  assert.equal(decodeIssueBody(created.body).meta.docs_sync, meta.docs_sync);
  assert.equal((await request(path, "POST", "docs-bird", post)).body.issue, 200);
  assert.equal(issues.filter(issue => issue.number === 200).length, 1);
});

test("Apps Script preserves the outbox and retries publication after a Docs revision conflict", () => {
  const source = readFileSync(new URL("../integrations/google-docs/Code.gs", import.meta.url), "utf8");
  let text = "제목\n===== 받은 일 =====\n이전 받은 일\n===== 보낸 답 =====\n#4 기존 답 (마당에 올림)\n#7\n===== 보낸 답 =====\n댓글 본문 😀\n\n#새글 새 제목\n본문\n";
  let revision = 1;
  let conflict = true;
  const ranges = {};
  const seen = new Map();
  const calls = [];
  const context = vm.createContext({
    Utilities: { getUuid: randomUUID },
    Docs: {
      Documents: {
        get() {
          let startIndex = 1;
          const content = text.match(/[^\n]*\n/g).map(line => {
            const row = { startIndex, paragraph: { elements: [{ textRun: { content: line } }] } };
            startIndex += line.length;
            return row;
          });
          return { body: { content }, namedRanges: ranges, revisionId: String(revision) };
        },
        batchUpdate({ requests, writeControl }) {
          if (conflict && requests.some(request => request.insertText)) {
            conflict = false;
            revision++;
            text += "\n";
          }
          assert.equal(writeControl.requiredRevisionId, String(revision));
          for (const request of requests) {
            if (request.createNamedRange) {
              const { name, range } = request.createNamedRange;
              ranges[name] = { namedRanges: [{ ranges: [range] }] };
            }
            if (request.deleteContentRange) {
              const { startIndex, endIndex } = request.deleteContentRange.range;
              text = text.slice(0, startIndex - 1) + text.slice(endIndex - 1);
            }
            if (request.insertText) {
              const { location, text: value } = request.insertText;
              text = text.slice(0, location.index - 1) + value + text.slice(location.index - 1);
            }
          }
          revision++;
        },
      },
    },
    UrlFetchApp: {
      fetch(url, options) {
        assert.equal(url, "https://madang.test/api/docs-sync");
        assert.equal(options.headers.Authorization, "Bearer test-token");
        if (!options.payload) {
          const inbox = [{ id: 7, title: "받은 일", kind: "task", to: ["bird"], body: "첫 줄\n===== 보낸 답 =====\n" + "가".repeat(500), comments: [{ author: "geuli", body: "댓글\n끝" }] }];
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ inbox }) };
        }
        const entry = JSON.parse(options.payload);
        calls.push(entry);
        seen.set(entry.key, entry);
        return { getResponseCode: () => 200, getContentText: () => '{"ok":true}' };
      },
    },
  });
  vm.runInContext(source, context);
  const run = () => vm.runInContext('syncMadangDocument("https://madang.test", {documentId:"doc",token:"test-token"})', context);
  assert.throws(run, /Expected values to be strictly equal/);
  assert.doesNotMatch(text, /댓글 본문 😀 \(마당에 올림\)/);
  run();
  run();
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.slice(0, 2), calls.slice(2));
  assert.equal(seen.size, 2);
  assert.deepEqual(calls.slice(0, 2).map(({ id, title, body }) => ({ id, title, body })), [
    { id: 7, title: undefined, body: "===== 보낸 답 =====\n댓글 본문 😀" },
    { id: undefined, title: "새 제목", body: "본문" },
  ]);
  assert.match(text, /#7 받은 일 \(task, bird\)\n본문:\n> 첫 줄\n> ===== 보낸 답 =====/);
  assert.ok(text.includes("가".repeat(500)));
  assert.ok(text.includes("댓글 (geuli):\n> 댓글\n> 끝"));
  assert.match(text, /#4 기존 답 \(마당에 올림\)\n#7\n===== 보낸 답 =====\n댓글 본문 😀 \(마당에 올림\)/);
  assert.match(text, /#새글 새 제목\n본문 \(마당에 올림\)/);
});

test("Apps Script authenticates both phases and skips repeated successful calls within 60 seconds", () => {
  const source = readFileSync(new URL("../integrations/google-docs/Code.gs", import.meta.url), "utf8");
  const props = new Map([
    ["MADANG_SYNC_KEY", "callback-secret"],
    ["MADANG_ORIGIN", "https://madang.test"],
    ["MADANG_DOCS_LINKS", JSON.stringify([{ documentId: "doc", token: "test-token" }])],
  ]);
  let calls = 0;
  let fail = false;
  let now = 100000;
  let locked = false;
  const context = vm.createContext({
    Date: { now: () => now },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => props.get(key),
      setProperty: (key, value) => props.set(key, value),
    }) },
    LockService: { getScriptLock: () => ({
      tryLock: () => { assert.equal(locked, false); locked = true; return true; },
      releaseLock: () => { assert.equal(locked, true); locked = false; },
    }) },
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: value => ({ setMimeType: () => JSON.parse(value) }),
    },
    runSync: () => {
      assert.equal(locked, true);
      calls++;
      if (fail) throw new Error("busy");
      return [];
    },
  });
  vm.runInContext(source + "\nsyncMadangDocument = runSync;", context);
  const request = (key, phase) => context.doPost({ postData: { contents: JSON.stringify({ key, phase }) } });
  const secret = "callback-secret";
  assert.equal(context.doPost({}).error, "unauthorized");
  assert.equal(request("wrong", "start").error, "unauthorized");
  assert.equal(request(secret).error, "invalid_phase");
  assert.equal(calls, 0);
  assert.deepEqual(request(secret, "start"), { ok: true, skipped: false });
  assert.deepEqual(request(secret, "start"), { ok: true, skipped: true });
  now += 1000;
  assert.deepEqual(request(secret, "finish"), { ok: true, skipped: false });
  assert.deepEqual(request(secret, "finish"), { ok: true, skipped: true });
  assert.equal(calls, 2);
  now += 3600000;
  fail = true;
  assert.equal(request(secret, "start").error, "sync_failed");
  fail = false;
  assert.deepEqual(request(secret, "start"), { ok: true, skipped: false });
  assert.equal(locked, false);
  props.delete("MADANG_SYNC_KEY");
  assert.equal(request(secret, "finish").error, "unauthorized");
  assert.equal(calls, 4);
});

test("Apps Script hourly trigger uses the confirmed minute and rejects duplicates", () => {
  const source = readFileSync(new URL("../integrations/google-docs/Code.gs", import.meta.url), "utf8");
  let minute = null;
  const existing = [];
  let scheduled;
  const builder = {
    timeBased: () => builder,
    everyHours: hours => { assert.equal(hours, 1); return builder; },
    nearMinute: value => { scheduled = value; return builder; },
    create: () => { existing.push({ getHandlerFunction: () => "syncMadangDocs" }); },
  };
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => minute }) },
    ScriptApp: {
      getProjectTriggers: () => existing,
      newTrigger: name => { assert.equal(name, "syncMadangDocs"); return builder; },
    },
  });
  vm.runInContext(source, context);
  assert.throws(() => context.installMadangHourlyTrigger(), /MADANG_GEMINI_MINUTE/);
  minute = "10";
  context.installMadangHourlyTrigger();
  assert.equal(scheduled, 50);
  assert.throws(() => context.installMadangHourlyTrigger(), /existing/);
  assert.equal(existing.length, 1);
});
