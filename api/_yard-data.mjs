const countBy = (rows, key) => {
  const counts = Object.create(null);
  for (const row of rows) {
    const value = key(row) || "__none__";
    counts[value] = (counts[value] || 0) + 1;
  }
  return counts;
};

function compactRow(i) {
  const { id, title, project, status, kind, priority, due, from, to, claimed_by,
    updated_at, created_at, comment_count, labels, version } = i;
  return { id, title, project, status, kind, priority, due, from, to, claimed_by,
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

function yardStatistics(issues, now = Math.floor(Date.now() / 1000)) {
  const tickets = issues.filter(i => i.kind !== "chat");
  return [7, 30, 90].map(days => {
    const start = now - days * 86400;
    const opened = tickets.filter(i => i.created_at >= start && i.created_at <= now);
    const closed = tickets.filter(i => i.status === "closed" && i.closed_at >= start && i.closed_at <= now);
    const durations = closed.filter(i => i.created_at > 0 && i.closed_at >= i.created_at);
    return { days, opened: opened.length, closed: closed.length,
      throughput: countBy(closed, i => i.claimed_by),
      average_seconds: durations.length
        ? durations.reduce((sum, i) => sum + i.closed_at - i.created_at, 0) / durations.length : null };
  });
}

export default { yardSummary, listPage, yardStatistics };
