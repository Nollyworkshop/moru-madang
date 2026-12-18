import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import yardData from "../api/_yard-data.mjs";

const DAY = 86400;

test("yardStatistics filters opened, in_progress, closed, throughput, and projects by 7/30/90-day windows", () => {
  const now = 1_800_000_000;
  const issues = [
    // Within 7 days: opened + closed (took 1h)
    { id: 1, kind: "task", status: "closed", project: "moru-core", claimed_by: "moru", created_at: now - 2 * DAY, updated_at: now - 2 * DAY + 3600, closed_at: now - 2 * DAY + 3600 },
    // Within 7 days: opened + in_progress
    { id: 2, kind: "task", status: "in_progress", project: "moru-core", claimed_by: "duet", created_at: now - 3 * DAY, updated_at: now - 1 * DAY, closed_at: 0 },
    // 15 days ago: opened + closed (took 3h) — outside 7d, inside 30d & 90d
    { id: 3, kind: "task", status: "closed", project: "keyflow", claimed_by: "duet", created_at: now - 15 * DAY, updated_at: now - 15 * DAY + 10800, closed_at: now - 15 * DAY + 10800 },
    // 20 days ago: in_progress — outside 7d, inside 30d & 90d
    { id: 4, kind: "task", status: "in_progress", project: "keyflow", claimed_by: "moru", created_at: now - 20 * DAY, updated_at: now - 18 * DAY, closed_at: 0 },
    // 50 days ago: opened + closed (took 5h) — outside 7d & 30d, inside 90d
    { id: 5, kind: "task", status: "closed", project: "moru-madang", claimed_by: "geuli", created_at: now - 50 * DAY, updated_at: now - 50 * DAY + 18000, closed_at: now - 50 * DAY + 18000 },
    // 120 days ago: outside all windows
    { id: 6, kind: "task", status: "closed", project: "legacy", claimed_by: "moru", created_at: now - 120 * DAY, updated_at: now - 120 * DAY + 600, closed_at: now - 120 * DAY + 600 },
    // Chat room should be excluded from ticket statistics
    { id: 7, kind: "chat", status: "open", project: null, claimed_by: null, created_at: now - 1 * DAY, updated_at: now - 1 * DAY, closed_at: 0 },
  ];

  const stats = yardData.yardStatistics(issues, now);
  assert.deepEqual(stats.map(s => s.days), [7, 30, 90]);

  const [s7, s30, s90] = stats;
  assert.equal(s7.opened, 2);
  assert.equal(s7.in_progress, 1);
  assert.equal(s7.closed, 1);
  assert.deepEqual({ ...s7.throughput }, { moru: 1 });
  assert.deepEqual({ ...s7.projects }, { "moru-core": 2 });
  assert.equal(s7.average_seconds, 3600);

  assert.equal(s30.opened, 4);
  assert.equal(s30.in_progress, 2);
  assert.equal(s30.closed, 2);
  assert.deepEqual({ ...s30.throughput }, { moru: 1, duet: 1 });
  assert.deepEqual({ ...s30.projects }, { "moru-core": 2, keyflow: 2 });
  assert.equal(s30.average_seconds, (3600 + 10800) / 2);

  assert.equal(s90.opened, 5);
  assert.equal(s90.in_progress, 2);
  assert.equal(s90.closed, 3);
  assert.deepEqual({ ...s90.throughput }, { moru: 1, duet: 1, geuli: 1 });
  assert.deepEqual({ ...s90.projects }, { "moru-core": 2, keyflow: 2, "moru-madang": 1 });
  assert.equal(s90.average_seconds, (3600 + 10800 + 18000) / 3);
  assert.equal(s90.earliest_at, now - 120 * DAY);
});

test("web UI applies initial fallback on uploaded avatar failure across all surfaces and removes A/B toggle", () => {
  const html = readFileSync(new URL("../src/web/assets/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /layout-switch|data-layout-opt|sidebar-toggle/);

  const source = readFileSync(new URL("../src/web/assets/yard.js", import.meta.url), "utf8");
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        value: "", innerHTML: "", textContent: "", hidden: false,
        dataset: {}, addEventListener() {}, setAttribute() {},
      });
    }
    return elements.get(selector);
  };
  const context = {
    document: { querySelector: element, querySelectorAll: () => [], addEventListener() {}, title: "", body: { dataset: {} } },
    window: { addEventListener() {} },
    location: { hash: "", search: "" },
    setInterval() {},
    localStorage: { getItem: () => null, setItem() {} },
    fetch: () => new Promise(() => {}),
    fixture: {
      agents: [{ id: "muse", name: "뮤", role: "메타 뮤즈" }],
      profiles: {
        brandName: "모루 마당",
        brandAvatar: "https://example.com/brand-broken.png",
        agents: { muse: { name: "뮤", role: "메타 뮤즈", avatar: "https://example.com/muse-broken.webp", color: "#7c3aed" } },
      },
      issues: [],
      auth: { enabled: false },
    },
  };
  const app = runInNewContext(
    `${source}\nstate.yard = fixture; ({ agentIconSmall, agentCircle, agentInfo, renderBrand, avatarPickerRow, revealBrokenAvatar })`,
    context,
  );

  const smallHtml = app.agentIconSmall(app.agentInfo("muse"));
  assert.match(smallHtml, /data-avatar-img="1"/);
  assert.match(smallHtml, /data-avatar-fallback="1"[^>]*>뮤</);

  const circleHtml = app.agentCircle("muse");
  assert.match(circleHtml, /data-avatar-img="1"/);
  assert.match(circleHtml, /data-avatar-fallback="1"[^>]*>뮤</);

  app.renderBrand();
  assert.match(element("#brand-avatar").innerHTML, /data-avatar-img="1"/);
  assert.match(element("#brand-avatar").innerHTML, /data-avatar-fallback="1"[^>]*>모</);

  const pickerHtml = app.avatarPickerRow("avatar", "https://example.com/muse-broken.webp", ["mo", "dot"]);
  assert.match(pickerHtml, /data-avatar-img="1"/);
  assert.match(pickerHtml, /data-avatar-fallback="1"/);

  // Verify revealBrokenAvatar toggles hidden state and removes is-moru from ava-circle
  const fallback = { hidden: true, dataset: { avatarFallback: "1" } };
  const classes = new Set(["ava-circle", "is-moru"]);
  const circle = { classList: { remove: c => classes.delete(c) } };
  const img = { hidden: false, dataset: { avatarImg: "1" }, nextElementSibling: fallback, closest: () => circle };
  app.revealBrokenAvatar(img);
  assert.equal(img.hidden, true);
  assert.equal(fallback.hidden, false);
  assert.equal(classes.has("is-moru"), false);
});

test("web UI hides metadata HTML comments and madang JSON blocks in drawer body and comments while preserving code spans", async () => {
  const source = readFileSync(new URL("../src/web/assets/yard.js", import.meta.url), "utf8");
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        value: "", innerHTML: "", textContent: "", hidden: false,
        dataset: {}, addEventListener() {}, setAttribute() {},
      });
    }
    return elements.get(selector);
  };
  const context = {
    document: { querySelector: element, querySelectorAll: () => [], addEventListener() {}, title: "", body: { dataset: {} } },
    window: { addEventListener() {} },
    location: { hash: "", search: "" },
    setInterval() {},
    localStorage: { getItem: () => null, setItem() {} },
    fetch: () => new Promise(() => {}),
    fixture: {
      agents: [{ id: "moru", name: "모루", role: "로컬 모루 앱" }, { id: "owner", name: "주인", role: "사람" }],
      profiles: { brandName: "모루 마당", brandAvatar: "mo", agents: {} },
      stages: [{ status: "open", forge_name: "맡겨짐" }],
      issues: [{
        id: 248,
        area: "board",
        title: "메타 주석 숨김 테스트",
        body: [
          "<!-- madang-author: moru -->",
          "<!-- moru-hq-request: subreq-f54c6dee-cbb2-4acc-98f6-c03b23361ef9 -->",
          "실제 본문 내용과 `<!-- madang-author: moru -->` 인라인 코드",
          "",
          "```html",
          "<!-- madang: {\"status\":\"open\"} -->",
          "```",
          "",
          "<!-- madang: {\"from\":\"moru\",\"status\":\"open\"} -->",
        ].join("\n"),
        project: "moru-control",
        kind: "task",
        priority: "normal",
        status: "open",
        from: "moru",
        to: ["moru"],
        claimed_by: null,
        updated_at: 1_800_000_000,
        created_at: 1_800_000_000,
        labels: ["project:moru-control", "status:open"],
        next: [{ status: "in_progress", action: "진행 시작" }],
        comments: [{
          id: 1,
          author: "moru",
          created_at: 1_800_000_100,
          body: "<!-- madang-author: moru -->\n<!-- moru-hq-request: req-1 -->\n댓글 본문\n<!-- madang: {\"k\":1} -->",
        }],
      }],
      auth: { enabled: false },
    },
  };
  const app = runInNewContext(
    `${source}\nstate.yard = fixture; ({ stripMetaComments, renderRichText, renderDrawer })`,
    context,
  );

  await app.renderDrawer(248, false);
  const drawerHtml = element("#drawer-body").innerHTML;
  assert.match(drawerHtml, /실제 본문 내용과/);
  assert.match(drawerHtml, /<code class="md-code">&lt;!-- madang-author: moru --&gt;<\/code>/);
  assert.match(drawerHtml, /<code class="language-html">&lt;!-- madang: \{&quot;status&quot;:&quot;open&quot;\} --&gt;<\/code>/);
  assert.doesNotMatch(drawerHtml, /subreq-f54c6dee/);
  assert.doesNotMatch(drawerHtml, /req-1/);
  assert.doesNotMatch(drawerHtml, /"from":"moru"/);
  assert.match(drawerHtml, /댓글 본문/);

  assert.equal(app.stripMetaComments("<!-- madang-author: moru -->\n<!-- madang: {\"a\":1} -->"), "");
  assert.equal(app.renderRichText("<!-- madang-author: moru -->\n<!-- moru-hq-request: abc -->"), "");
});

test("list view renders directly from state.yard.issues to match board view status and assignee", () => {
  const source = readFileSync(new URL("../src/web/assets/yard.js", import.meta.url), "utf8");
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        value: "", innerHTML: "", textContent: "", hidden: false, disabled: false,
        dataset: {}, style: { setProperty() {} }, classList: { toggle() {} },
        addEventListener() {}, setAttribute() {},
      });
    }
    return elements.get(selector);
  };
  const fetchedUrls = [];
  const context = {
    document: { querySelector: element, querySelectorAll: () => [], addEventListener() {}, title: "", body: { dataset: {} } },
    window: { addEventListener() {} },
    location: { hash: "", search: "" },
    setInterval() {},
    localStorage: { getItem: () => null, setItem() {} },
    fetch: url => { fetchedUrls.push(url); return new Promise(() => {}); },
    fixture: {
      agents: [{ id: "moru", name: "모루", role: "로컬 모루 앱" }],
      profiles: { brandName: "모루 마당", brandAvatar: "mo", agents: {} },
      stages: [
        { status: "open", forge_name: "맡겨짐" },
        { status: "in_progress", forge_name: "달굼" },
        { status: "closed", forge_name: "거둠" },
      ],
      issues: [
        {
          id: 248, area: "board", title: "열림 티켓", project: "moru-control", kind: "task",
          priority: "normal", status: "open", from: "moru", to: ["moru"], claimed_by: null,
          updated_at: 1_800_000_200, created_at: 1_800_000_100, comments: [], labels: ["project:moru-control", "status:open"],
        },
        {
          id: 247, area: "board", title: "진행 티켓", project: "moru-control", kind: "task",
          priority: "normal", status: "in_progress", from: "moru", to: ["moru"], claimed_by: "moru",
          updated_at: 1_800_000_300, created_at: 1_800_000_050, comments: [], labels: ["project:moru-control", "status:in_progress"],
        },
        {
          id: 99, area: "editorial", title: "편집국 글", project: "writing", kind: "write",
          priority: "normal", status: "open", from: "moru", to: ["moru"], claimed_by: null,
          updated_at: 1_800_000_400, created_at: 1_800_000_010, comments: [], labels: ["project:writing", "status:open"],
        },
      ],
      auth: { enabled: false },
    },
  };
  const app = runInNewContext(
    `${source}\nstate.yard = fixture; ({ state, renderBoard, loadList })`,
    context,
  );
  fetchedUrls.length = 0;

  app.renderBoard();
  app.loadList();

  assert.equal(fetchedUrls.length, 0);
  const boardHtml = element("#yard").innerHTML;
  const listHtml = element("#list-items").innerHTML;
  assert.match(boardHtml, /#248/);
  assert.match(boardHtml, /#247/);
  assert.doesNotMatch(boardHtml, /#99/);
  assert.match(listHtml, /#248[\s\S]*?st-open[\s\S]*?열림[\s\S]*?미지정/);
  assert.match(listHtml, /#247[\s\S]*?st-in_progress[\s\S]*?진행 중[\s\S]*?모루/);
  assert.doesNotMatch(listHtml, /#99/);
  assert.equal(element("#list-total").textContent, "2건");

  // Mutating state.yard.issues updates both board and list identically
  context.fixture.issues[0].status = "in_progress";
  context.fixture.issues[0].claimed_by = "moru";
  app.loadList();
  assert.match(element("#list-items").innerHTML, /#248[\s\S]*?st-in_progress[\s\S]*?진행 중[\s\S]*?모루/);
});
