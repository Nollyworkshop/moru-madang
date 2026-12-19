// owner: yard-hierarchy js; allowed imports: shared yard browser scope; forbidden imports: external packages and server internals; callers/tests: yard asset bundle, web UI tests; verification: node tests, Rust server tests, mobile browser
// Parent-child (a > b > c) hierarchy indexing, family grouping, and cohesive set renderers.

const collapsedFamilies = new Set();

function buildHierarchyIndex(issues) {
  const byId = new Map();
  const childrenByParent = new Map();
  for (const it of issues || []) {
    byId.set(it.id, it);
  }
  for (const it of issues || []) {
    if (it.parent_id == null) continue;
    if (!childrenByParent.has(it.parent_id)) childrenByParent.set(it.parent_id, []);
    childrenByParent.get(it.parent_id).push(it);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.id - b.id);
  }
  return { byId, childrenByParent };
}

function issueAncestors(issue, idx) {
  if (Array.isArray(issue.ancestors) && issue.ancestors.length) return issue.ancestors;
  const out = [];
  const seen = new Set([issue.id]);
  let cur = issue.parent_id;
  while (cur != null && !seen.has(cur) && out.length < 6) {
    seen.add(cur);
    const parent = idx.byId.get(cur);
    if (!parent) break;
    out.unshift({ id: parent.id, title: parent.title, status: parent.status, kind: parent.kind });
    cur = parent.parent_id;
  }
  return out;
}

function issueChildren(issue, idx) {
  const fromYard = idx.childrenByParent.get(issue.id);
  if (fromYard && fromYard.length) return fromYard;
  return Array.isArray(issue.children) ? issue.children : [];
}

function descendantIds(issueId, idx) {
  const out = new Set();
  const stack = [issueId];
  while (stack.length) {
    const cur = stack.pop();
    for (const child of idx.childrenByParent.get(cur) || []) {
      if (!out.has(child.id)) {
        out.add(child.id);
        stack.push(child.id);
      }
    }
  }
  return out;
}

function shortTitle(title, max = 38) {
  const clean = splitTitle(title || "").text;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function childProgress(children) {
  const total = children.length;
  const done = children.filter(c => c.status === "closed").length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  return { total, done, pct };
}

function renderCardParentBar(issue, idx) {
  if (issue.parent_id == null) return "";
  const ancestors = issueAncestors(issue, idx);
  const parent = ancestors[ancestors.length - 1] || idx.byId.get(issue.parent_id);
  if (!parent) {
    return `<div class="card-parent-row"><button type="button" class="card-parent-bar" data-open-issue="${issue.parent_id}" title="상위 티켓 #${issue.parent_id} 열기"><span class="parent-branch-mark" aria-hidden="true">↳</span><span class="parent-chain-ids">#${issue.parent_id}</span></button></div>`;
  }
  const chainPrefix = ancestors.length > 1
    ? `${ancestors.slice(0, -1).map(a => `#${a.id}`).join(" › ")} › `
    : "";
  const parentTitle = shortTitle(parent.title, 34);
  const fullChain = ancestors.map(a => `#${a.id} ${splitTitle(a.title).text}`).join(" > ");
  return `<div class="card-parent-row">
    <button type="button" class="card-parent-bar" data-open-issue="${parent.id}" title="상위 티켓 열기: ${esc(fullChain)}">
      <span class="parent-branch-mark" aria-hidden="true">↳</span>
      <span class="status-dot st-${esc(parent.status || "open")}"></span>
      <span class="parent-chain-ids">${esc(chainPrefix)}#${parent.id}</span>
      <span class="parent-chain-title">${esc(parentTitle)}</span>
    </button>
  </div>`;
}

function renderCardChildrenTray(issue, idx) {
  const children = issueChildren(issue, idx);
  if (!children.length) return "";
  const prog = childProgress(children);
  const visible = children.slice(0, 3);
  const rest = children.length - visible.length;
  const rows = visible.map(child => {
    const who = child.claimed_by ? `<span class="child-row-who">${esc(agentInfo(child.claimed_by).name)}</span>` : "";
    return `<button type="button" class="card-child-item" data-open-issue="${child.id}" title="#${child.id} ${esc(splitTitle(child.title).text)}">
      <span class="status-dot st-${esc(child.status || "open")}"></span>
      <span class="child-row-no">#${child.id}</span>
      <span class="child-row-title">${esc(splitTitle(child.title).text)}</span>
      ${who}
    </button>`;
  }).join("");
  const more = rest > 0 ? `<div class="card-child-more">+${rest}개 더 보기</div>` : "";
  return `<div class="card-children-tray" aria-label="하위 티켓 ${prog.total}건 중 ${prog.done}건 완료">
    <div class="card-children-head">
      <span class="card-children-label">하위 티켓</span>
      <span class="card-children-meter" aria-hidden="true"><span style="width:${prog.pct}%"></span></span>
      <span class="card-children-count">${prog.done}/${prog.total} 완료</span>
    </div>
    <div class="card-children-list">${rows}${more}</div>
  </div>`;
}

function buildFamilyListRows(filteredRows, allIssues, sortKey, dir) {
  const visibleMap = new Map(filteredRows.map(r => [r.id, r]));
  const allIdx = buildHierarchyIndex(allIssues);
  const visibleChildren = new Map();
  const roots = [];

  for (const row of filteredRows) {
    if (row.parent_id != null && visibleMap.has(row.parent_id)) {
      if (!visibleChildren.has(row.parent_id)) visibleChildren.set(row.parent_id, []);
      visibleChildren.get(row.parent_id).push(row);
    } else {
      roots.push(row);
    }
  }

  const cmp = (a, b) => dir * ((a[sortKey] || 0) - (b[sortKey] || 0) || a.id - b.id);
  roots.sort(cmp);
  for (const list of visibleChildren.values()) list.sort((a, b) => a.id - b.id);

  const flattened = [];
  const walk = (issue, depth, familyRootId) => {
    const kids = visibleChildren.get(issue.id) || [];
    const allKids = issueChildren(issue, allIdx);
    const hasHiddenParent = issue.parent_id != null && !visibleMap.has(issue.parent_id);
    const parentInfo = hasHiddenParent ? allIdx.byId.get(issue.parent_id) : null;
    flattened.push({
      issue,
      depth,
      familyRootId,
      visibleChildCount: kids.length,
      allChildren: allKids,
      isFamilyMember: depth > 0 || kids.length > 0,
      collapsed: collapsedFamilies.has(issue.id),
      hiddenParent: hasHiddenParent ? (parentInfo || { id: issue.parent_id, title: `#${issue.parent_id}`, status: "open" }) : null,
    });
    if (kids.length && !collapsedFamilies.has(issue.id)) {
      for (const child of kids) walk(child, depth + 1, familyRootId);
    }
  };

  for (const root of roots) walk(root, 0, root.id);
  return flattened;
}

function renderDrawerLineage(issue, idx) {
  const ancestors = issueAncestors(issue, idx);
  if (!ancestors.length) return "";
  const items = ancestors.map(a => `
    <li>
      <button type="button" class="lineage-link" data-open-issue="${a.id}" title="#${a.id} ${esc(splitTitle(a.title).text)}">
        <span class="status-dot st-${esc(a.status || "open")}"></span>
        <span class="lineage-id">#${a.id}</span>
        <span class="lineage-text">${esc(shortTitle(a.title, 26))}</span>
      </button>
    </li>`).join("");
  return `<nav class="drawer-lineage" aria-label="상위 티켓 경로">
    <ol>
      ${items}
      <li><a class="lineage-current" href="#/issue/${issue.id}" aria-current="page">#${issue.id} 현재</a></li>
    </ol>
  </nav>`;
}

function parentOptionsHtml(excludeId, selectedParentId) {
  const issues = (state.yard?.issues || []).filter(i => i.kind !== "chat");
  const idx = buildHierarchyIndex(issues);
  const blocked = excludeId != null ? descendantIds(excludeId, idx) : new Set();
  if (excludeId != null) blocked.add(excludeId);
  const sorted = issues
    .filter(i => !blocked.has(i.id))
    .slice()
    .sort((a, b) => b.id - a.id);
  const opts = [`<option value="">없음 (독립 티켓)</option>`];
  for (const it of sorted) {
    const sel = selectedParentId === it.id ? "selected" : "";
    const statusText = STAGE_LABELS[it.status] || it.status;
    opts.push(`<option value="${it.id}" ${sel}>#${it.id} [${esc(statusText)}] ${esc(shortTitle(it.title, 44))}</option>`);
  }
  return opts.join("");
}

function renderDrawerParentMeta(issue, idx) {
  const parent = issue.parent_id != null ? (idx.byId.get(issue.parent_id) || issueAncestors(issue, idx).slice(-1)[0]) : null;
  const chip = parent
    ? `<button type="button" class="parent-jump-pill" data-open-issue="${parent.id}" title="상위 티켓 열기">
        <span class="status-dot st-${esc(parent.status || "open")}"></span>
        <span>#${parent.id} ${esc(shortTitle(parent.title, 24))}</span>
      </button>`
    : "";
  return `${chip}
    <select id="drawer-parent-select" class="claim-select" aria-label="상위 티켓 연결">
      ${parentOptionsHtml(issue.id, issue.parent_id)}
    </select>`;
}

function renderDrawerKindSelect(issue) {
  const kinds = state.yard?.kinds || Object.entries(KIND_LABELS).map(([id, label]) => ({ id, label }));
  const current = issue.kind || "task";
  return `<select id="drawer-kind-select" class="claim-select" aria-label="일감 종류 변경">
    ${kinds.map(k => `<option value="${esc(k.id)}" ${k.id === current ? "selected" : ""}>${esc(k.label)} (${esc(k.id)})</option>`).join("")}
  </select>`;
}

function renderDrawerChildrenPanel(issue, idx) {
  const children = issueChildren(issue, idx);
  const prog = childProgress(children);
  const rows = children.map(child => {
    const k = child.kind || "task";
    const who = child.claimed_by ? agentPill(child.claimed_by, "list-ava") : `<span class="meta-muted">미지정</span>`;
    return `<button type="button" class="drawer-child-row" data-open-issue="${child.id}">
      <span class="status-dot st-${esc(child.status || "open")}"></span>
      <span class="issue-no">#${child.id}</span>
      <span class="drawer-child-title">${esc(splitTitle(child.title).text)}</span>
      <span class="pill pill-kind-${esc(k)}">${esc(KIND_LABELS[k] || k)}</span>
      <span class="drawer-child-who">${who}</span>
    </button>`;
  }).join("");

  return `<section class="drawer-children-box" aria-label="하위 티켓 목록">
    <div class="drawer-children-head">
      <div class="drawer-children-head-left">
        <h3 class="sec-title" style="margin:0">하위 티켓 <span>${prog.total}</span></h3>
        ${prog.total ? `<span class="drawer-children-prog">${prog.done}/${prog.total} 완료</span>` : ""}
      </div>
      <button type="button" class="btn-ghost drawer-seen-btn" id="add-subticket-btn" data-parent-for-new="${issue.id}">+ 하위 티켓 추가</button>
    </div>
    ${prog.total ? `<div class="drawer-children-bar" aria-hidden="true"><span style="width:${prog.pct}%"></span></div>` : ""}
    ${rows ? `<div class="drawer-children-list">${rows}</div>` : `<p class="drawer-children-empty">연결된 하위 티켓이 없습니다. 파생 작업이 필요하면 위 버튼으로 묶어서 만드세요.</p>`}
  </section>`;
}
