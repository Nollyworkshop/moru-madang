const countBy = (rows, key) => {
  const counts = Object.create(null);
  for (const row of rows) {
    const value = key(row) || "__none__";
    counts[value] = (counts[value] || 0) + 1;
  }
  return counts;
};

function compactRow(i) {
  const { id, title, project, parent_id, status, kind, priority, due, from, to, claimed_by,
    updated_at, created_at, comment_count, labels, version } = i;
  return { id, title, project, parent_id: parent_id ?? null, status, kind, priority, due, from, to, claimed_by,
    updated_at, created_at, comment_count, labels, version };
}

function yardSummary(issues) {
  return {
    projects: countBy(issues, i => i.project),
    assignees: countBy(issues, i => i.claimed_by),
    statuses: countBy(issues, i => i.status),
    rooms: issues.filter(i => i.kind === "chat" && i.status !== "cancelled").map(compactRow),
  };
}

function listPage(issues, query) {
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(query.get("per_page")) || 25)));
  const page = Math.max(1, Math.floor(Number(query.get("page")) || 1));
  const rows = issues.filter(i => i.area === "board" &&
    (!query.get("status") || i.status === query.get("status")) &&
    (!query.get("assignee") || (i.claimed_by || "__none__") === query.get("assignee")) &&
    (!query.get("label") || i.labels.includes(query.get("label"))));
  const sort = query.get("sort") === "created" ? "created_at" : "updated_at";
  const direction = query.get("direction") === "asc" ? 1 : -1;
  rows.sort((a, b) => direction * (a[sort] - b[sort] || a.id - b.id));
  return { total: rows.length, page, per_page: pageSize,
    issues: rows.slice((page - 1) * pageSize, page * pageSize).map(compactRow) };
}

function toUnixSeconds(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
  }
  if (typeof value === "string" && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num)) return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return 0;
}

function utcDayKey(secs) {
  return new Date(secs * 1000).toISOString().slice(0, 10);
}

function buildDailySeries(nowSec, days, opened, closed) {
  const keys = [];
  const buckets = Object.create(null);
  const endDayStart = Math.floor(nowSec / 86400) * 86400;
  for (let i = days - 1; i >= 0; i--) {
    const key = utcDayKey(endDayStart - i * 86400);
    keys.push(key);
    buckets[key] = { date: key, created: 0, closed: 0 };
  }
  for (const item of opened) {
    const key = utcDayKey(toUnixSeconds(item.created_at));
    if (buckets[key]) buckets[key].created += 1;
  }
  for (const item of closed) {
    const ts = toUnixSeconds(item.closed_at) || toUnixSeconds(item.updated_at);
    const key = utcDayKey(ts);
    if (buckets[key]) buckets[key].closed += 1;
  }
  return keys.map(key => buckets[key]);
}

function yardStatistics(issues, now = Math.floor(Date.now() / 1000)) {
  const nowSec = toUnixSeconds(now) || Math.floor(Date.now() / 1000);
  const tickets = issues.filter(i => i.kind !== "chat");
  let earliestAt = 0;
  for (const t of tickets) {
    const c = toUnixSeconds(t.created_at);
    if (c > 0 && (!earliestAt || c < earliestAt)) earliestAt = c;
  }
  return [7, 30, 90].map(days => {
    const start = nowSec - days * 86400;
    const opened = tickets.filter(i => {
      const c = toUnixSeconds(i.created_at);
      return c >= start && c <= nowSec;
    });
    const inProgress = tickets.filter(i => {
      if (i.status !== "in_progress") return false;
      const t = toUnixSeconds(i.updated_at) || toUnixSeconds(i.created_at);
      return t >= start && t <= nowSec;
    });
    const closed = tickets.filter(i => {
      if (i.status !== "closed") return false;
      const cl = toUnixSeconds(i.closed_at) || toUnixSeconds(i.updated_at);
      return cl >= start && cl <= nowSec;
    });
    const durations = closed
      .map(i => ({ created: toUnixSeconds(i.created_at), closed: toUnixSeconds(i.closed_at) || toUnixSeconds(i.updated_at) }))
      .filter(d => d.created > 0 && d.closed >= d.created);
    return {
      days,
      opened: opened.length,
      in_progress: inProgress.length,
      closed: closed.length,
      earliest_at: earliestAt || null,
      daily: buildDailySeries(nowSec, days, opened, closed),
      throughput: countBy(closed, i => i.claimed_by),
      projects: countBy(opened, i => i.project),
      average_seconds: durations.length
        ? durations.reduce((sum, d) => sum + d.closed - d.created, 0) / durations.length
        : null,
    };
  });
}

export default { yardSummary, listPage, yardStatistics };
