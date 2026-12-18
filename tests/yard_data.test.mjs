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
