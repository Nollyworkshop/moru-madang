// 모루 마당 웹 보드 (외부 라이브러리 없음, /api/*만 호출)
"use strict";

const SAMPLE = "[예시]";
const DEFAULT_PROJECTS = ["moru", "moru-core", "moru-mobile", "moru-web", "moru-madang", "keyflow", "presentation"];
const AGENT_COLOR = {
  mochi: "#ea580c",
  muse: "#7c3aed",
  duet: "#0284c7",
  moru: "#0a0a0b",
  owner: "#059669",
  all: "#71717a",
};
const STAGE_LABELS = {
  open: "열림",
  in_progress: "진행 중",
  done: "확인 대기",
  closed: "완료",
  cancelled: "취소됨",
};
const KIND_LABELS = {
  task: "작업",
  discuss: "논의",
  write: "글쓰기",
  question: "질문",
  fyi: "공유",
};
const ACTION_LABELS = {
  open: "다시 열기",
  in_progress: "진행 시작",
  done: "확인 요청",
  closed: "완료 닫기",
  cancelled: "취소",
};

const state = {
  yard: null,
  project: null,
  agent: null,
  kind: null,
  query: "",
  showCancelled: false,
  showAllClosed: false,
  openId: null,
};

const $ = (s, el = document) => el.querySelector(s);

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function agentInfo(id) {
  return (state.yard && state.yard.agents.find(a => a.id === id)) || { id, name: id, role: "" };
}

function agentPill(id, extraClass = "") {
  if (id === "all") return `<span class="ava ${extraClass}">모두</span>`;
  const a = agentInfo(id);
  const c = AGENT_COLOR[id] || "#71717a";
  return `<span class="ava ${extraClass}" title="${esc(a.name)} · ${esc(a.role)}"><span class="agent-dot" style="--c:${c}"></span>${esc(a.name)}</span>`;
}

function recipientsHtml(issue) {
  if (!issue.to || !issue.to.length) return `<span class="ava">미지정</span>`;
  if (issue.to.includes("all")) return `<span class="ava">모두</span>`;
  return issue.to.map(t => agentPill(t)).join("");
}

function splitTitle(title) {
  if (title.startsWith(SAMPLE)) return { sample: true, text: title.slice(SAMPLE.length).trim() };
  return { sample: false, text: title };
}

function ago(secs) {
  if (!secs) return "";
  const d = Math.max(0, Math.floor(Date.now() / 1000) - secs);
  if (d < 60) return "방금";
  if (d < 3600) return `${Math.floor(d / 60)}분 전`;
  if (d < 86400) return `${Math.floor(d / 3600)}시간 전`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)}일 전`;
  return new Date(secs * 1000).toLocaleDateString("ko-KR");
}

function when(secs) {
  if (!secs) return "-";
  return new Date(secs * 1000).toLocaleString("ko-KR", {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function isOverdue(issue) {
  return issue.due && issue.status !== "closed" && issue.status !== "cancelled"
    && Math.floor(Date.now() / 1000) > issue.due;
}

function involves(issue, who) {
  return issue.from === who || issue.claimed_by === who || issue.to.includes("all") || issue.to.includes(who);
}

function matchesFilters(issue) {
  if (state.project && issue.project !== state.project) return false;
  if (state.agent && !involves(issue, state.agent)) return false;
  if (state.kind && (issue.kind || "task") !== state.kind) return false;
  if (state.query) {
    const q = state.query.toLowerCase();
    const hay = `${issue.id} ${issue.title} ${issue.body || ""} ${issue.project || ""}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

async function api(path, body) {
  const opt = body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  const res = await fetch(path, opt);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg, kind = "ok") {
  const t = $("#toast");
  t.textContent = msg;
  t.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = "toast"; }, 3000);
}

// ---------- 데이터 로드 & 렌더 ----------

async function load() {
  try {
    state.yard = await api("/api/yard");
    render();
    $("#refreshed").textContent = `동기화 ${new Date().toLocaleTimeString("ko-KR")}`;
  } catch (e) {
    toast(`불러오기 실패: ${e.message}`, "err");
  }
}

function render() {
  if (!state.yard) return;
  renderSource();
  renderFilters();
  renderBoard();
  if (state.openId != null) renderDrawer(state.openId, false);
}

function renderSource() {
  const s = state.yard.source || { kind: "local", label: "로컬 JSON" };
  const pill = $("#source-pill");
  if (s.kind === "github") {
    const label = esc(s.label);
    pill.innerHTML = `<span class="source-dot"></span>${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">GitHub · ${label}</a>` : `GitHub · ${label}`}`;
  } else {
    pill.innerHTML = `<span class="source-dot local"></span>로컬 · ${esc(s.label)}`;
  }
}

function renderFilters() {
  const issues = state.yard.issues;
  const active = issues.filter(i => i.status !== "closed" && i.status !== "cancelled");

  // 프로젝트 필터
  const projects = state.yard.projects || [];
  const projChips = [
    `<button class="chip ${state.project ? "" : "on"}" data-project="">전체 <span class="chip-count">${active.length}</span></button>`,
    ...projects.map(p => {
      const cnt = active.filter(i => i.project === p).length;
      return `<button class="chip ${state.project === p ? "on" : ""}" data-project="${esc(p)}">${esc(p)} <span class="chip-count">${cnt}</span></button>`;
    }),
  ];
  $("#project-filters").innerHTML = projChips.join("");

  // 참여자 필터
  const agentChips = [
    `<button class="chip ${state.agent ? "" : "on"}" data-agent="">전체</button>`,
    ...state.yard.agents.map(a => {
      const cnt = active.filter(i => i.to.includes(a.id) || i.to.includes("all")).length;
      return `<button class="chip ${state.agent === a.id ? "on" : ""}" data-agent="${esc(a.id)}">
        <span class="agent-dot" style="--c:${AGENT_COLOR[a.id] || "#71717a"}"></span>${esc(a.name)} <span class="chip-count">${cnt}</span>
      </button>`;
    }),
  ];
  $("#agent-filters").innerHTML = agentChips.join("");

  // 종류 필터
  const kinds = state.yard.kinds || Object.entries(KIND_LABELS).map(([id, label]) => ({ id, label }));
  const kindChips = [
    `<button class="chip ${state.kind ? "" : "on"}" data-kind="">전체</button>`,
    ...kinds.map(k => `<button class="chip ${state.kind === k.id ? "on" : ""}" data-kind="${esc(k.id)}">${esc(k.label)}</button>`),
  ];
  $("#kind-filters").innerHTML = kindChips.join("");

  // 취소됨 토글
  const cancelledCount = issues.filter(i => i.status === "cancelled" && matchesFilters(i)).length;
  const toggleBtn = $("#toggle-cancelled");
  toggleBtn.classList.toggle("on", state.showCancelled);
  toggleBtn.textContent = state.showCancelled
    ? `취소됨 표시 중 (${cancelledCount})`
    : `취소됨 (${cancelledCount})`;
}

function renderCard(issue) {
  const t = splitTitle(issue.title);
  const kind = issue.kind || "task";
  const last = issue.comments && issue.comments.length ? issue.comments[issue.comments.length - 1] : null;
  const projectPill = issue.project ? `<span class="pill pill-project">${esc(issue.project)}</span>` : "";
  const kindPill = `<span class="pill pill-kind-${esc(kind)}">${esc(KIND_LABELS[kind] || kind)}</span>`;
  const prioPill = issue.priority === "high" ? `<span class="pill pill-prio-high">긴급</span>` : "";
  const overduePill = isOverdue(issue) ? `<span class="pill pill-overdue">기한 지남</span>` : "";
  const samplePill = t.sample ? `<span class="pill pill-sample">예시</span>` : "";
  const claimed = issue.claimed_by ? `<span class="ava claimed">담당 ${esc(agentInfo(issue.claimed_by).name)}</span>` : "";
  const foot = last
    ? `<div class="card-foot"><span>💬 ${issue.comments.length}</span><span class="card-foot-snippet"><b>${esc(agentInfo(last.author).name)}</b> ${esc(last.body)}</span></div>`
    : "";

  return `<button class="card" data-id="${issue.id}" type="button">
    <div class="card-top">
      <span class="issue-no">#${issue.id}</span>
      ${projectPill}${kindPill}${prioPill}${overduePill}${samplePill}
      <span class="card-time" title="${esc(when(issue.updated_at))}">${ago(issue.updated_at)}</span>
    </div>
    <h3 class="card-title">${esc(t.text)}</h3>
    <div class="card-route">
      ${agentPill(issue.from)}
      <span class="route-arrow">→</span>
      ${recipientsHtml(issue)}
      ${claimed}
    </div>
    ${foot}
  </button>`;
}

function renderBoard() {
  const filtered = state.yard.issues.filter(matchesFilters);
  const stages = state.yard.stages.filter(s => state.showCancelled || s.status !== "cancelled");
  const board = $("#yard");
  board.style.setProperty("--cols", String(stages.length));

  board.innerHTML = stages.map(s => {
    let items = filtered.filter(i => i.status === s.status);
    const total = items.length;
    let more = "";
    if (s.status === "closed" && !state.showAllClosed && total > 6) {
      items = items.slice(0, 6);
      more = `<button class="more-btn" id="more-closed" type="button">완료된 일감 ${total - 6}개 더 보기</button>`;
    }
    const label = STAGE_LABELS[s.status] || s.forge_name;
    return `<section class="col" aria-label="${esc(label)}">
      <header class="col-head">
        <div class="col-title-wrap">
          <span class="status-dot st-${esc(s.status)}"></span>
          <h2>${esc(label)}</h2>
        </div>
        <span class="col-count">${total}</span>
      </header>
      <div class="col-cards">
        ${items.length ? items.map(renderCard).join("") : `<p class="empty-col">항목 없음</p>`}
        ${more}
      </div>
    </section>`;
  }).join("");
}

// ---------- 상세 드로어 ----------

async function openIssue(id) {
  state.openId = id;
  if (location.hash !== `#/issue/${id}`) history.replaceState(null, "", `#/issue/${id}`);
  await renderDrawer(id, true);
  $("#veil").hidden = false;
  $("#drawer").classList.add("open");
  $("#drawer").setAttribute("aria-hidden", "false");
}

function closeIssue() {
  state.openId = null;
  $("#drawer").classList.remove("open");
  $("#drawer").setAttribute("aria-hidden", "true");
  $("#veil").hidden = true;
  if (location.hash) history.replaceState(null, "", location.pathname);
}

async function renderDrawer(id, fetchFresh = false) {
  let issue = state.yard && state.yard.issues.find(i => i.id === id);
  if (fetchFresh || !issue) {
    try {
      issue = await api(`/api/issues/${id}`);
    } catch (e) {
      toast(e.message, "err");
      closeIssue();
      return;
    }
  }
  const t = splitTitle(issue.title);
  const kind = issue.kind || "task";
  const keepAuthor = $("#note-author") ? $("#note-author").value : "owner";
  const keepActor = $("#move-actor") ? $("#move-actor").value : "owner";
  const keepDraft = $("#note-body") ? $("#note-body").value : "";
  const canDone = issue.next.some(n => n.status === "done");

  const commentsHtml = issue.comments.map(c => `
    <li class="comment-item">
      <div class="comment-head">
        ${agentPill(c.author)}
        <span>#${c.id}</span>
        <time title="${esc(when(c.created_at))}">${ago(c.created_at)}</time>
      </div>
      <p class="comment-body">${esc(c.body)}</p>
    </li>`).join("");

  const agentOptions = selected => state.yard.agents
    .map(a => `<option value="${esc(a.id)}" ${a.id === selected ? "selected" : ""}>${esc(a.name)} (${esc(a.role)})</option>`)
    .join("");

  $("#drawer-body").innerHTML = `
    <header class="drawer-head">
      <div class="drawer-head-row">
        <div class="drawer-badges">
          <span class="issue-no">#${issue.id}</span>
          <span class="pill pill-kind-${esc(kind)}">${esc(KIND_LABELS[kind] || kind)}</span>
          ${issue.project ? `<span class="pill pill-project">${esc(issue.project)}</span>` : ""}
          <span class="ava"><span class="status-dot st-${esc(issue.status)}"></span>${esc(STAGE_LABELS[issue.status] || issue.forge_name)}</span>
        </div>
        <div class="drawer-badges">
          ${issue.html_url ? `<a class="gh-link" href="${esc(issue.html_url)}" target="_blank" rel="noopener">GitHub ↗</a>` : ""}
          <button class="icon-btn" id="drawer-close" type="button" aria-label="닫기">×</button>
        </div>
      </div>
      <h2>${esc(t.text)}</h2>
    </header>

    <div class="drawer-scroll">
      <dl class="meta-grid">
        <div><dt>프로젝트</dt><dd>${issue.project ? `<span class="pill pill-project">${esc(issue.project)}</span>` : `<span style="color:var(--ink-4)">미지정</span>`}</dd></div>
        <div><dt>우선순위</dt><dd>${issue.priority === "high" ? `<span class="pill pill-prio-high">높음</span>` : esc(issue.priority === "low" ? "낮음" : "보통")}</dd></div>
        <div><dt>작성자</dt><dd>${agentPill(issue.from)}</dd></div>
        <div><dt>할당 대상</dt><dd>${recipientsHtml(issue)}</dd></div>
        <div><dt>담당자</dt><dd>${issue.claimed_by ? agentPill(issue.claimed_by, "claimed") : `<span style="color:var(--ink-4)">아직 없음</span>`}</dd></div>
        <div><dt>기한</dt><dd>${issue.due ? `${esc(when(issue.due))}${isOverdue(issue) ? ` <span class="pill pill-overdue">지남</span>` : ""}` : `<span style="color:var(--ink-4)">없음</span>`}</dd></div>
        ${issue.seen_by && issue.seen_by.length ? `<div><dt>읽음</dt><dd>${issue.seen_by.map(s => agentPill(s)).join("")}</dd></div>` : ""}
        <div><dt>최근 수정</dt><dd>${esc(when(issue.updated_at))}</dd></div>
      </dl>

      <div class="body-box ${issue.body ? "" : "empty"}">${issue.body ? esc(issue.body) : "내용이 없습니다."}</div>

      ${issue.result ? `<div><h3 class="sec-title">결과</h3><div class="result-box">${esc(issue.result)}</div></div>` : ""}

      <div class="action-panel">
        <div class="inline-row">
          <label for="move-actor">실행 주체</label>
          <select id="move-actor">${agentOptions(keepActor)}</select>
          <button type="button" class="btn-ghost" id="mark-seen-btn" style="height:30px;padding:0 10px;font-size:12px;">읽음 표시</button>
        </div>
        ${canDone ? `<textarea id="done-result-input" class="result-input" rows="2" placeholder="확인 요청 시 남길 결과 요약이나 링크 (선택)">${esc(issue.result || "")}</textarea>` : ""}
        <div class="move-row">
          ${issue.next.map(n => `<button type="button" class="move-btn to-${esc(n.status)}" data-status="${esc(n.status)}">${esc(ACTION_LABELS[n.status] || n.action)}</button>`).join("")}
        </div>
      </div>

      <div>
        <h3 class="sec-title">논의 스레드 <span>${issue.comments.length}</span></h3>
        ${commentsHtml ? `<ol class="comments">${commentsHtml}</ol>` : `<p class="empty-col" style="padding:14px 0">아직 댓글이 없습니다.</p>`}
      </div>

      <form class="note-form" id="note-form">
        <textarea id="note-body" rows="3" maxlength="20000" placeholder="의견이나 작업 진행 상황을 남겨 주세요 (⌘+Enter로 등록)" required>${esc(keepDraft)}</textarea>
        <div class="note-form-foot">
          <div class="inline-row">
            <label for="note-author">작성자</label>
            <select id="note-author">${agentOptions(keepAuthor)}</select>
          </div>
          <button class="btn-primary" type="submit">댓글 등록</button>
        </div>
      </form>

      <div class="labels-row">
        ${issue.labels.map(l => `<code>${esc(l)}</code>`).join("")}
      </div>
    </div>`;
}

// ---------- 새 일감 모달 ----------

function openLeave() {
  const y = state.yard;
  const kinds = y.kinds || Object.entries(KIND_LABELS).map(([id, label]) => ({ id, label }));
  $("#leave-kind").innerHTML = kinds.map((k, idx) => `
    <label class="seg-pill">
      <input type="radio" name="kind" value="${esc(k.id)}" ${idx === 0 ? "checked" : ""}>
      <span>${esc(k.label)}</span>
    </label>`).join("");

  const suggestions = Array.from(new Set([...(y.projects || []), ...DEFAULT_PROJECTS])).sort();
  $("#project-suggestions").innerHTML = suggestions.map(p => `<option value="${esc(p)}">`).join("");

  $("#leave-from").innerHTML = y.agents
    .map(a => `<option value="${esc(a.id)}" ${a.id === "owner" ? "selected" : ""}>${esc(a.name)} (${esc(a.role)})</option>`)
    .join("");

  $("#leave-to").innerHTML = `
    <label class="pick-chip"><input type="checkbox" name="to" value="all"><span>모두에게</span></label>`
    + y.agents.map(a => `
      <label class="pick-chip">
        <input type="checkbox" name="to" value="${esc(a.id)}">
        <span class="agent-dot" style="--c:${AGENT_COLOR[a.id] || "#71717a"}"></span>
        <span>${esc(a.name)}</span>
      </label>`).join("");

  $("#leave-form").reset();
  if (state.project) {
    $("#leave-form [name=project]").value = state.project;
  }
  $("#leave-dialog").showModal();
  $("#leave-form [name=title]").focus();
}

// ---------- 이벤트 ----------

document.addEventListener("click", async e => {
  const proj = e.target.closest("[data-project]");
  if (proj) { state.project = proj.dataset.project || null; render(); return; }

  const ag = e.target.closest("[data-agent]");
  if (ag) { state.agent = ag.dataset.agent || null; render(); return; }

  const kd = e.target.closest("[data-kind]");
  if (kd) { state.kind = kd.dataset.kind || null; render(); return; }

  if (e.target.closest("#toggle-cancelled")) {
    state.showCancelled = !state.showCancelled;
    render();
    return;
  }

  if (e.target.closest("#more-closed")) {
    state.showAllClosed = true;
    renderBoard();
    return;
  }

  if (e.target.closest("#brand-reset")) {
    e.preventDefault();
    state.project = null;
    state.agent = null;
    state.kind = null;
    state.query = "";
    $("#search-input").value = "";
    render();
    return;
  }

  const card = e.target.closest(".card");
  if (card) { openIssue(Number(card.dataset.id)); return; }

  if (e.target.closest("#drawer-close") || e.target.id === "veil") {
    closeIssue();
    return;
  }

  if (e.target.closest("#mark-seen-btn") && state.openId != null) {
    const actor = $("#move-actor") ? $("#move-actor").value : "owner";
    try {
      await api(`/api/issues/${state.openId}/seen`, { agent: actor });
      toast(`${agentInfo(actor).name} 읽음 표시 완료`);
      await load();
      await renderDrawer(state.openId, true);
    } catch (err) { toast(err.message, "err"); }
    return;
  }

  const move = e.target.closest(".move-btn");
  if (move && state.openId != null) {
    move.disabled = true;
    try {
      const actor = $("#move-actor") ? $("#move-actor").value : undefined;
      const body = { status: move.dataset.status, actor };
      if (move.dataset.status === "done" && $("#done-result-input")) {
        const resText = $("#done-result-input").value.trim();
        if (resText) body.result = resText;
      }
      const it = await api(`/api/issues/${state.openId}/status`, body);
      toast(`#${it.id} → ${STAGE_LABELS[it.status] || it.forge_name}`);
      await load();
      await renderDrawer(state.openId, true);
    } catch (err) {
      toast(err.message, "err");
      move.disabled = false;
    }
  }
});

document.addEventListener("submit", async e => {
  if (e.target.id === "note-form") {
    e.preventDefault();
    const body = $("#note-body").value;
    try {
      await api(`/api/issues/${state.openId}/notes`, { author: $("#note-author").value, body });
      $("#note-body").value = "";
      toast("댓글을 등록했습니다");
      await load();
      await renderDrawer(state.openId, true);
    } catch (err) { toast(err.message, "err"); }
  }
  if (e.target.id === "leave-form") {
    e.preventDefault();
    const f = new FormData(e.target);
    const to = f.getAll("to");
    if (!to.length) {
      toast("할당 대상을 하나 이상 선택해 주세요", "err");
      return;
    }
    try {
      const dueRaw = f.get("due");
      const projectRaw = (f.get("project") || "").toString().trim();
      const it = await api("/api/issues", {
        title: f.get("title"),
        body: f.get("body") || "",
        project: projectRaw || undefined,
        from: f.get("from"),
        to,
        kind: f.get("kind") || "task",
        priority: f.get("priority") || "normal",
        due: dueRaw ? new Date(dueRaw).toISOString() : undefined,
      });
      $("#leave-dialog").close();
      toast(`#${it.id} 일감을 올렸습니다`);
      await load();
    } catch (err) { toast(err.message, "err"); }
  }
});

$("#search-input").addEventListener("input", e => {
  state.query = e.target.value.trim();
  renderBoard();
});

$("#refresh-btn").addEventListener("click", () => load());
$("#leave-btn").addEventListener("click", openLeave);
$("#leave-cancel").addEventListener("click", () => $("#leave-dialog").close());
$("#leave-close-x").addEventListener("click", () => $("#leave-dialog").close());

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && state.openId != null) closeIssue();
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && e.target.id === "note-body") {
    e.preventDefault();
    $("#note-form").requestSubmit();
  }
});

function fromHash() {
  const m = location.hash.match(/^#\/issue\/(\d+)$/);
  if (m) openIssue(Number(m[1]));
}
window.addEventListener("hashchange", fromHash);

setInterval(() => {
  if (!document.hidden && !$("#leave-dialog").open && (!document.activeElement || !document.activeElement.matches("textarea, input"))) {
    load();
  }
}, 25000);

load().then(fromHash);
