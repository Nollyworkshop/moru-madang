// owner: ticket hierarchy and metadata update rules; allowed imports: none; forbidden imports: network, fs, auth; callers/tests: api/index.mjs, tests/vercel_api.test.mjs; verification: npm run test:vercel

const MAX_HIERARCHY_DEPTH = 5;

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}

function normalizeParentInput(raw) {
  if (raw === undefined) return { provided: false, value: null };
  if (raw === null || raw === "") return { provided: true, value: null };
  const n = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
  if (!Number.isSafeInteger(n) || n <= 0) {
    fail(400, "상위 티켓 번호(parent_id)는 1 이상의 정수 또는 null이어야 합니다");
  }
  return { provided: true, value: n };
}

function readParentInput(args = {}) {
  if ("parent_id" in args) return normalizeParentInput(args.parent_id);
  if ("parent" in args) return normalizeParentInput(args.parent);
  return { provided: false, value: null };
}

function buildParentMap(issues) {
  const byId = new Map();
  for (const it of issues || []) byId.set(it.id, it);
  return byId;
}

function subtreeHeight(issueId, issues, seen = new Set()) {
  if (seen.has(issueId)) return 0;
  seen.add(issueId);
  let best = 0;
  for (const it of issues) {
    if (it.parent_id === issueId) best = Math.max(best, 1 + subtreeHeight(it.id, issues, seen));
  }
  return best;
}

function validateParentLink({ issueId = null, parentId, issues }) {
  if (parentId == null) return null;
  if (issueId != null && parentId === issueId) fail(400, "티켓 자신을 상위 티켓으로 지정할 수 없습니다");
  const byId = buildParentMap(issues);
  if (!byId.has(parentId)) fail(404, `상위 티켓 #${parentId}를 찾을 수 없습니다`);
  const visited = new Set(issueId != null ? [issueId] : []);
  let depth = 1;
  let cursor = parentId;
  while (cursor != null) {
    if (visited.has(cursor)) fail(400, "순환 참조가 생겨 상위 티켓으로 연결할 수 없습니다");
    visited.add(cursor);
    const parent = byId.get(cursor);
    if (!parent || parent.parent_id == null) break;
    cursor = parent.parent_id;
    depth += 1;
    if (depth > MAX_HIERARCHY_DEPTH) fail(400, `상위·하위 연결은 최대 ${MAX_HIERARCHY_DEPTH}단계까지만 지원합니다`);
  }
  const childDepth = issueId != null ? subtreeHeight(issueId, issues) : 0;
  if (depth + childDepth > MAX_HIERARCHY_DEPTH) {
    fail(400, `상위·하위 연결은 최대 ${MAX_HIERARCHY_DEPTH}단계까지만 지원합니다`);
  }
  return parentId;
}

function canUpdateIssueMeta(issue, actor) {
  if (!actor || actor === "all") return false;
  if (actor === "owner" || actor === issue.from || actor === issue.claimed_by) return true;
  return Array.isArray(issue.to) && (issue.to.includes(actor) || issue.to.includes("all"));
}

function applyMetaUpdate({ issue, actor, args, validKinds, issues }) {
  if (!canUpdateIssueMeta(issue, actor)) {
    fail(403, "작성자, 담당자, 수신자 또는 주인(owner)만 티켓 종류나 상위 연결을 바꿀 수 있습니다");
  }
  const parentInput = readParentInput(args);
  const hasKind = "kind" in (args || {}) && args.kind !== undefined;
  if (!parentInput.provided && !hasKind) fail(400, "변경할 kind 또는 parent_id를 지정해 주세요");
  if (hasKind) {
    const nextKind = String(args.kind || "").trim().toLowerCase();
    if (!validKinds.has(nextKind)) fail(400, `알 수 없는 종류(kind)입니다: ${args.kind}`);
    issue.kind = nextKind;
  }
  if (parentInput.provided) {
    issue.parent_id = validateParentLink({ issueId: issue.id, parentId: parentInput.value, issues });
  }
  return issue;
}

function computeAncestors(issue, byId) {
  const out = [];
  const seen = new Set([issue.id]);
  let cur = issue.parent_id;
  while (cur != null && !seen.has(cur) && out.length < MAX_HIERARCHY_DEPTH + 1) {
    seen.add(cur);
    const parent = byId.get(cur);
    if (!parent) break;
    out.unshift({ id: parent.id, title: parent.title, status: parent.status, kind: parent.kind });
    cur = parent.parent_id;
  }
  return out;
}

function computeChildren(issueId, issues) {
  return (issues || [])
    .filter(it => it.parent_id === issueId)
    .sort((a, b) => a.id - b.id)
    .map(it => ({
      id: it.id, title: it.title, status: it.status, kind: it.kind,
      claimed_by: it.claimed_by || null, parent_id: it.parent_id,
    }));
}

function childCountsByParent(issues) {
  const counts = new Map();
  for (const it of issues || []) {
    if (it.parent_id == null) continue;
    const entry = counts.get(it.parent_id) || { total: 0, done: 0 };
    entry.total += 1;
    if (it.status === "closed") entry.done += 1;
    counts.set(it.parent_id, entry);
  }
  return counts;
}

export default {
  applyMetaUpdate, buildParentMap, childCountsByParent,
  computeAncestors, computeChildren, readParentInput, validateParentLink,
};
