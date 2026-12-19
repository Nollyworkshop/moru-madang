// owner: yard-statistics js; allowed imports: shared yard browser scope; forbidden imports: external packages and server internals; callers/tests: yard asset bundle, web UI tests; verification: node tests, Rust server tests, mobile browser
function formatDuration(secs) {
  if (secs === null || secs === undefined || Number.isNaN(secs)) return "—";
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))}분`;
  const hours = secs / 3600;
  if (hours < 48) return `${hours.toFixed(1).replace(/\.0$/, "")}시간`;
  return `${(hours / 24).toFixed(1).replace(/\.0$/, "")}일`;
}

function _renderDailyChart(daily, days) {
  let rows = Array.isArray(daily) && daily.length ? daily : null;
  if (!rows) {
    const endDay = Math.floor(Math.floor(Date.now() / 1000) / 86400) * 86400;
    const keys = [];
    const buckets = Object.create(null);
    for (let i = days - 1; i >= 0; i--) {
      const k = new Date((endDay - i * 86400) * 1000).toISOString().slice(0, 10);
      keys.push(k);
      buckets[k] = { date: k, created: 0, closed: 0 };
    }
    for (const item of (state.yard?.issues || [])) {
      if (item.kind === "chat") continue;
      const c = item.created_at ? new Date(item.created_at * 1000).toISOString().slice(0, 10) : "";
      if (buckets[c]) buckets[c].created += 1;
      if (item.status === "closed") {
        const clTs = item.closed_at || item.updated_at;
        const cl = clTs ? new Date(clTs * 1000).toISOString().slice(0, 10) : "";
        if (buckets[cl]) buckets[cl].closed += 1;
      }
    }
    rows = keys.map(k => buckets[k]);
  }
  const maxVal = Math.max(1, ...rows.flatMap(d => [d.created || 0, d.closed || 0]));
  const totalCreated = rows.reduce((s, d) => s + (d.created || 0), 0);
  const totalClosed = rows.reduce((s, d) => s + (d.closed || 0), 0);
  const step = days <= 7 ? 1 : days <= 30 ? 5 : 15;
  const cols = rows.map((d, idx) => {
    const c = d.created || 0;
    const cl = d.closed || 0;
    const cPct = c > 0 ? Math.max(6, Math.round((c / maxVal) * 100)) : 0;
    const clPct = cl > 0 ? Math.max(6, Math.round((cl / maxVal) * 100)) : 0;
    const showLabel = idx === 0 || idx === rows.length - 1 || (idx % step === 0 && rows.length - 1 - idx >= Math.ceil(step / 2));
    const shortDate = String(d.date || "").slice(5).replace("-", ".");
    const tip = `${d.date} · 생성 ${c}건 · 완료 ${cl}건`;
    return `<div class="daily-col" title="${esc(tip)}" aria-label="${esc(tip)}"><div class="daily-bars"><span class="daily-bar fill-open" style="height:${cPct}%"></span><span class="daily-bar fill-closed" style="height:${clPct}%"></span></div><span class="daily-axis-label">${showLabel ? esc(shortDate) : ""}</span></div>`;
  }).join("");
  return `<div class="daily-chart is-days-${days}"><div class="daily-chart-meta"><span>최대 ${maxVal}건/일</span><span>기간 합계 · 생성 ${totalCreated}건 · 완료 ${totalClosed}건</span></div><div class="daily-chart-plot" style="--daily-cols:${rows.length}">${cols}</div></div>`;
}

function renderStatsThroughput(entries, maxThroughput) {
  if (!entries.length) return `<p class="sb-empty">기간 내 완료 기록이 없습니다.</p>`;
  return entries.map(([id, cnt]) => {
    const label = id === "__none__"
      ? `<span class="ava-initial ava-none">–</span><span>미지정</span>`
      : `${agentIconSmall(agentInfo(id))}<span>${esc(agentInfo(id).name)}</span>`;
    return `<div class="bar-row">
      <div class="bar-name">${label}</div>
      <div class="mini-bar-track"><div class="mini-bar-fill fill-closed" style="width:${Math.round((cnt / maxThroughput) * 100)}%"></div></div>
      <span class="mini-bar-num">${cnt}건</span>
    </div>`;
  }).join("");
}

function renderStatistics() {
  const el = $("#yard-statistics");
  if (!el) return;
  const statsList = state.yard.statistics || [];
  const summary = state.yard.summary || { projects: {}, assignees: {}, statuses: {}, rooms: [] };
  const active = statsList.find(s => s.days === state.statsDays) || statsList[0] || {
    days: 30, opened: 0, in_progress: 0, closed: 0, throughput: {}, projects: {}, average_seconds: null, earliest_at: null,
  };
  const inProgressNow = summary.statuses.in_progress || 0;
  const activeInProgress = typeof active.in_progress === "number" ? active.in_progress : inProgressNow;
  const openNow = summary.statuses.open || 0;
  const throughputEntries = Object.entries(active.throughput || {})
    .sort((a, b) => (a[0] === "__none__" ? 1 : b[0] === "__none__" ? -1 : b[1] - a[1]));
  const maxThroughput = Math.max(1, ...throughputEntries.map(([, n]) => n));
  const projectSource = active.projects && Object.keys(active.projects).length ? active.projects : (summary.projects || {});
  const projectEntries = Object.entries(projectSource)
    .sort((a, b) => (a[0] === "__none__" ? 1 : b[0] === "__none__" ? -1 : b[1] - a[1]))
    .slice(0, 8);
  const maxProject = Math.max(1, ...projectEntries.map(([, n]) => n));

  let historyNote = "";
  if (active.earliest_at) {
    const spanDays = Math.max(1, Math.ceil((Math.floor(Date.now() / 1000) - active.earliest_at) / 86400));
    if (spanDays < active.days) {
      const startDate = new Date(active.earliest_at * 1000).toISOString().slice(0, 10);
      historyNote = ` · 첫 기록 ${startDate} (${spanDays}일치 누적)`;
    }
  }

  el.innerHTML = `
    <div class="stats-head">
      <div>
        <h2 class="section-title">마당 통계</h2>
        <p class="stats-sub">최근 ${active.days}일 기준 · 스냅샷 일별 집계${esc(historyNote)}</p>
      </div>
      <div class="stats-period-tabs" role="tablist" aria-label="통계 기간">
        ${statsList.map(s => `<button class="period-tab ${s.days === active.days ? "on" : ""}" data-stats-days="${s.days}" type="button" role="tab" aria-selected="${s.days === active.days}">${s.days}일</button>`).join("")}
      </div>
    </div>
    <div class="kpi-grid">
      <article class="kpi-card"><span class="kpi-label">신규 생성 (${active.days}일)</span><strong class="kpi-value">${active.opened}</strong><span class="kpi-meta">현재 대기 ${openNow}건</span></article>
      <article class="kpi-card"><span class="kpi-label">지금 진행 중</span><strong class="kpi-value">${inProgressNow}</strong><span class="kpi-meta">최근 ${active.days}일 갱신 ${activeInProgress}건</span></article>
      <article class="kpi-card"><span class="kpi-label">완료 (${active.days}일)</span><strong class="kpi-value">${active.closed}</strong><span class="kpi-meta">누적 완료 ${summary.statuses.closed || 0}건</span></article>
      <article class="kpi-card"><span class="kpi-label">평균 처리 시간</span><strong class="kpi-value">${formatDuration(active.average_seconds)}</strong><span class="kpi-meta">생성 → 완료 평균</span></article>
    </div>
    <div class="stats-grid">
      <section class="stats-card">
        <header class="stats-card-head">
          <h3>일별 생성 · 완료 추이 (${active.days}일)</h3>
          <div class="stats-legend"><span><i class="legend-dot dot-open"></i>생성</span><span><i class="legend-dot dot-closed"></i>완료</span></div>
        </header>
        ${_renderDailyChart(active.daily, active.days)}
      </section>
      <section class="stats-card">
        <header class="stats-card-head"><h3>담당자별 처리량 (${active.days}일)</h3><span class="stats-card-meta">총 ${active.closed}건 완료</span></header>
        <div class="bar-list">${renderStatsThroughput(throughputEntries, maxThroughput)}</div>
      </section>
    </div>
    <section class="stats-card stats-card-wide">
      <header class="stats-card-head"><h3>프로젝트별 분포 (${active.days}일)</h3><span class="stats-card-meta">상위 ${projectEntries.length}개</span></header>
      <div class="bar-list bar-list-2col">
        ${projectEntries.map(([proj, cnt]) => `<div class="bar-row"><div class="bar-name"><span class="pill pill-project-subtle">${esc(proj === "__none__" ? "미지정" : proj)}</span></div><div class="mini-bar-track"><div class="mini-bar-fill fill-open" style="width:${Math.round((cnt / maxProject) * 100)}%"></div></div><span class="mini-bar-num">${cnt}건</span></div>`).join("")}
      </div>
    </section>`;
  sweepBrokenAvatars();
}
