// 모루 마당 웹 보드 & 수다방 (외부 라이브러리 없음, /api/*만 호출)
"use strict";

const SAMPLE = "[예시]";
const DEFAULT_PROJECTS = ["writing", "blog", "moru", "moru-core", "moru-mobile", "moru-web", "moru-madang", "keyflow", "presentation"];
const AGENT_COLOR = {
  mochi: "#ea580c",
  muse: "#7c3aed",
  duet: "#0284c7",
  bird: "#03c75a",
  moru: "#0a0a0b",
  owner: "#059669",
  all: "#71717a",
};
const STAGE_LABELS = {
  open: "열림",
  in_progress: "진행 중",
  closed: "완료",
  cancelled: "취소됨",
};
const KIND_LABELS = {
  task: "작업",
  discuss: "논의",
  write: "글쓰기",
  question: "질문",
  fyi: "공유",
  chat: "수다",
  stats: "통계",
};
const ACTION_LABELS = {
  open: "다시 열기",
  in_progress: "진행 시작",
  closed: "완료",
  cancelled: "취소",
};

const VIEW_KEY = "madang_active_view_v1";
const VALID_VIEWS = ["board", "list", "stats", "editorial", "lounge", "agents"];
function loadSavedView() {
  try {
    const h = location.hash;
    if (h && h.startsWith("#/") && VALID_VIEWS.includes(h.slice(2))) return h.slice(2);
    const v = localStorage.getItem(VIEW_KEY);
    if (VALID_VIEWS.includes(v)) return v;
  } catch {}
  return "board";
}
function saveView(v) {
  try { localStorage.setItem(VIEW_KEY, v); } catch {}
}
const state = {
  yard: null,
  view: loadSavedView(), // "board" | "list" | "stats" | "editorial" | "lounge" | "agents"
  mobileSidebarOpen: false,
  project: null,
  agent: null,
  status: null,
  kind: null,
  query: "",
  showCancelled: false,
  showAllClosed: false,
  statsDays: 30,
  listSort: "updated",
  listDir: "desc",
  openId: null,
  loungeId: null,
};

const $ = (s, el = document) => el.querySelector(s);

const AUTHOR_KEY = "madang_author_v1";
const AUTHOR_SELECTORS = ["#leave-from", "#note-author", "#lounge-author", "#move-actor"];
const rememberedAuthors = new Map();

function authorStorageKey() {
  return `${AUTHOR_KEY}:${state.yard?.auth?.user || ""}`;
}

function validAuthor(id) {
  return id !== "all" && state.yard?.agents.some(a => a.id === id);
}

function defaultAuthor() {
  const key = authorStorageKey();
  let saved = rememberedAuthors.get(key);
  if (!saved) {
    try { saved = localStorage.getItem(key); } catch {}
  }
  if (validAuthor(saved)) return saved;
  const user = state.yard?.auth?.user;
  return validAuthor(user) ? user : "owner";
}

function rememberAuthor(author) {
  if (!validAuthor(author)) return;
  const key = authorStorageKey();
  rememberedAuthors.set(key, author);
  try { localStorage.setItem(key, author); } catch {}
  for (const selector of AUTHOR_SELECTORS) {
    const select = $(selector);
    if (select) select.value = author;
  }
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function renderInlineMd(raw) {
  let s = esc(raw);
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => {
    const idx = codes.length;
    codes.push(`<code class="md-code">${c}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  // Markdown images: ![alt](/api/uploads/... or https://...)
  s = s.replace(/!\[([^\]]*)\]\(((?:\/api\/uploads\/|https?:\/\/)[^)\s]+)\)/g, (_, alt, url) => {
    return `<a class="md-img-link" href="${url}" target="_blank" rel="noopener"><img class="md-img" src="${url}" alt="${alt || "image"}" loading="lazy"></a>`;
  });
  // Markdown links: [text](https://...)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => {
    return `<a class="md-link" href="${url}" target="_blank" rel="noopener">${label}</a>`;
  });
  s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codes[Number(i)] || "");
  return s;
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim());
}

function isTableSep(line) {
  return /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
}

function stripMetaCommentsFromText(text) {
  return String(text || "")
    .replace(/(`[^`\n]+`)|<!--\s*(?:madang(?:-[a-z0-9_-]+)?|moru(?:-[a-z0-9_-]+)?)\s*:[\s\S]*?-->/gi, (match, code) => (code ? match : ""))
    .replace(/^[ \t]+\n/gm, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripMetaComments(raw) {
  if (!raw) return "";
  const text = String(raw).replace(/\r\n?/g, "\n");
  const fences = [];
  const withFences = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, match => {
    const idx = fences.length;
    fences.push(match);
    return `\u0000FENCE${idx}\u0000`;
  });
  const stripped = stripMetaCommentsFromText(withFences);
  return stripped.replace(/\u0000FENCE(\d+)\u0000/g, (_, idx) => fences[Number(idx)] || "");
}

function renderRichText(raw) {
  const cleaned = stripMetaComments(raw);
  if (!cleaned) return "";
  const text = cleaned.replace(/\r\n?/g, "\n");
  const fences = [];
  const withFences = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = fences.length;
    const cls = lang ? ` class="language-${esc(lang)}"` : "";
    fences.push(`<pre class="md-pre"><code${cls}>${esc(code.replace(/\n$/, ""))}</code></pre>`);
    return `\n\u0000FENCE${idx}\u0000\n`;
  });

  const lines = withFences.split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i++; continue; }

    const fenceMatch = trimmed.match(/^\u0000FENCE(\d+)\u0000$/);
    if (fenceMatch) {
      out.push(fences[Number(fenceMatch[1])] || "");
      i++;
      continue;
    }

    const headMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headMatch) {
      const lvl = headMatch[1].length;
      out.push(`<h${lvl} class="md-h md-h${lvl}">${renderInlineMd(headMatch[2])}</h${lvl}>`);
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push(`<hr class="md-hr">`);
      i++;
      continue;
    }

    if (trimmed.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map(h => `<th>${renderInlineMd(h)}</th>`).join("")}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows.map(r => `<tr>${headers.map((_, ci) => `<td>${renderInlineMd(r[ci] || "")}</td>`).join("")}</tr>`).join("")}</tbody>`
        : "";
      out.push(`<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`);
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote class="md-quote">${renderInlineMd(qLines.join("\n")).replace(/\n/g, "<br>")}</blockquote>`);
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*[-*+]\s+/, "");
        const task = content.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) {
          const checked = task[1].toLowerCase() === "x";
          items.push(`<li class="md-task">${checked ? "☑" : "☐"} ${renderInlineMd(task[2])}</li>`);
        } else {
          items.push(`<li>${renderInlineMd(content)}</li>`);
        }
        i++;
      }
      out.push(`<ul class="md-list">${items.join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMd(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ol class="md-list">${items.join("")}</ol>`);
      continue;
    }

    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\u0000FENCE\d+\u0000$/.test(lines[i].trim()) &&
      !/^#{1,6}\s+/.test(lines[i].trim()) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim()) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      para.push(renderInlineMd(lines[i]));
      i++;
    }
    if (para.length) out.push(`<p class="md-p">${para.join("<br>")}</p>`);
  }

  return out.join("");
}

async function uploadImageFile(file, textarea) {
  if (!file || !textarea) return;
  if (file.size > 4.2 * 1024 * 1024) {
    toast("이미지는 최대 4.2MB까지 업로드할 수 있습니다", "err");
    return;
  }
  toast("이미지 업로드 중...");
  try {
    const resp = await fetch("/api/uploads", {
      method: "POST",
      headers: {
        "Content-Type": file.type || "image/png",
        "X-Filename": encodeURIComponent(file.name || "image.png"),
      },
      body: file,
    });
    if (resp.status === 401) { location.href = "/login"; return; }
    const res = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(res.error || `업로드 실패 (${resp.status})`);
    const insert = `\n${res.markdown}\n`;
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    textarea.value = textarea.value.slice(0, start) + insert + textarea.value.slice(end);
    textarea.focus();
    toast("이미지를 Git 저장소에 올렸습니다 (서명 URL 포함)");
  } catch (err) {
    toast(`업로드 실패: ${err.message}`, "err");
  }
}

const PREFS_KEY = "madang_profile_prefs_v1";
const CHAR_PRESETS = ["mo", "dot", "🐱", "🦊", "🐻", "🐰", "🐙", "🤖", "✨", "🔥", "✍️", "👑", "🧠", "🦉"];
const COLOR_PRESETS = ["#0a0a0b", "#ea580c", "#7c3aed", "#0284c7", "#059669", "#db2777", "#d97706", "#4f46e5"];

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : { brandName: "", brandAvatar: "mo", agents: {} };
  } catch {
    return { brandName: "", brandAvatar: "mo", agents: {} };
  }
}

function savePrefs(prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch {}
}

let prefs = loadPrefs();

function isAvatarUrl(v) {
  return typeof v === "string" && (v.startsWith("/api/uploads/") || v.startsWith("https://"));
}

function effectivePrefs() {
  const hasServerProfiles = Boolean(state.yard && state.yard.profiles && typeof state.yard.profiles === "object");
  const srv = hasServerProfiles ? state.yard.profiles : {};
  const mergedAgents = {};
  if (!hasServerProfiles) {
    for (const [k, v] of Object.entries((prefs && prefs.agents) || {})) {
      mergedAgents[k] = { ...v };
    }
  }
  for (const [k, v] of Object.entries(srv.agents || {})) {
    mergedAgents[k] = { ...(mergedAgents[k] || {}), ...v };
  }
  return {
    brandName: hasServerProfiles ? (srv.brandName || "") : (prefs.brandName || ""),
    brandAvatar: hasServerProfiles ? (srv.brandAvatar || "mo") : (prefs.brandAvatar || "mo"),
    agents: mergedAgents,
  };
}

function agentInfo(id) {
  const base = (state.yard && state.yard.agents.find(a => a.id === id)) || { id, name: id, role: "" };
  const ep = effectivePrefs();
  const custom = (ep.agents && ep.agents[id]) || {};
  return {
    id,
    name: (typeof custom.name === "string" && custom.name.trim()) ? custom.name.trim() : base.name,
    role: (typeof custom.role === "string" && custom.role.trim()) ? custom.role.trim() : base.role,
    avatar: custom.avatar || (id === "moru" ? "mo" : "dot"),
    color: custom.color || AGENT_COLOR[id] || "#71717a",
  };
}

function agentOptionsHtml(selected) {
  return ((state.yard && state.yard.agents) || [])
    .map(base => {
      const a = agentInfo(base.id);
      const rolePart = a.role ? ` (${esc(a.role)})` : "";
      return `<option value="${esc(a.id)}" ${a.id === selected ? "selected" : ""}>${esc(a.name)}${rolePart}</option>`;
    })
    .join("");
}

function avatarImgFallback(src, alt, initial, color, imgClass, fallbackClass, imgStyle = "") {
  const styleAttr = imgStyle ? ` style="${imgStyle}"` : "";
  return `<span class="ava-img-wrap"><img class="${imgClass}"${styleAttr} src="${esc(src)}" alt="${esc(alt)}" data-avatar-img="1" onerror="this.hidden=true;if(this.nextElementSibling)this.nextElementSibling.hidden=false"><span class="${fallbackClass}" style="--c:${color}" data-avatar-fallback="1" hidden>${esc(initial)}</span></span>`;
}

function revealBrokenAvatar(img) {
  if (!img || !img.dataset || img.dataset.avatarImg !== "1") return;
  img.hidden = true;
  const fallback = img.nextElementSibling;
  if (fallback && fallback.dataset && fallback.dataset.avatarFallback === "1") {
    fallback.hidden = false;
  }
  const circle = img.closest ? img.closest(".ava-circle") : null;
  if (circle && circle.classList) circle.classList.remove("is-moru");
}

function sweepBrokenAvatars() {
  if (typeof document === "undefined" || !document.querySelectorAll) return;
  document.querySelectorAll('img[data-avatar-img="1"]').forEach(img => {
    if (img.complete && img.naturalWidth === 0) revealBrokenAvatar(img);
  });
}

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("error", e => {
    const img = e.target;
    if (img && img.tagName === "IMG" && img.dataset && img.dataset.avatarImg === "1") {
      revealBrokenAvatar(img);
    }
  }, true);
}

const UI_ICONS = {
  close: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke-linecap="round"/></svg>`,
  closeSm: `<svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M5.5 5.5l9 9M14.5 5.5l-9 9" stroke-linecap="round"/></svg>`,
  image: `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="2"/><circle cx="7.5" cy="8.5" r="1.2"/><path d="M4.5 14l3.5-3.5 2.5 2.5 2-2 3 3" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  camera: `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 7.5A1.5 1.5 0 0 1 5.5 6H7l1.2-1.8h3.6L13 6h1.5A1.5 1.5 0 0 1 16 7.5v7A1.5 1.5 0 0 1 14.5 16h-9A1.5 1.5 0 0 1 4 14.5z" stroke-linejoin="round"/><circle cx="10" cy="11" r="2.6"/></svg>`,
  chat: `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h9A1.5 1.5 0 0 1 16 5.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3v-3h0A1.5 1.5 0 0 1 4 11.5z" stroke-linejoin="round"/></svg>`,
  key: `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="7.5" cy="10" r="3"/><path d="M10.5 10H17m-2.5 0v2.5M12.5 10v2" stroke-linecap="round"/></svg>`,
  ban: `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="M5.5 5.5l9 9" stroke-linecap="round"/></svg>`,
  alert: `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M10 3.5l7 12.5H3z" stroke-linejoin="round"/><path d="M10 8.2v3.5M10 14h.01" stroke-linecap="round"/></svg>`,
};

function renderBrand() {
  const ep = effectivePrefs();
  const name = ep.brandName || "모루 마당";
  const initial = (name || "마").slice(0, 1);
  const elName = $("#brand-name");
  if (elName) elName.textContent = name;
  const footBrand = $("#foot-brand");
  if (footBrand) footBrand.textContent = name;
  document.title = name;
  const elAva = $("#brand-avatar");
  if (elAva) {
    const av = ep.brandAvatar || "mo";
    if (av === "mo") elAva.innerHTML = `<img class="brand-mo" src="/assets/mo.png" alt="${esc(name)}">`;
    else if (isAvatarUrl(av)) elAva.innerHTML = avatarImgFallback(av, name, initial, "#18181b", "brand-mo", "brand-initial", "border-radius:50%;object-fit:cover");
    else elAva.innerHTML = `<span>${esc(av)}</span>`;
  }
}

function agentIconSmall(a) {
  const initial = (a.name || "?").slice(0, 1);
  if (a.avatar === "mo") return `<img class="ava-mo" src="/assets/mo.png" alt="${esc(a.name)}">`;
  if (isAvatarUrl(a.avatar)) {
    return avatarImgFallback(a.avatar, a.name, initial, a.color, "ava-mo", "ava-initial");
  }
  if (a.avatar && a.avatar !== "dot") return `<span class="ava-emoji">${esc(a.avatar)}</span>`;
  return `<span class="ava-initial" style="--c:${a.color}">${esc(initial)}</span>`;
}

function agentPill(id, extraClass = "") {
  if (id === "all") return `<span class="ava ${extraClass}">모두</span>`;
  const a = agentInfo(id);
  return `<span class="ava ${extraClass}" title="${esc(a.name)} · ${esc(a.role)}">${agentIconSmall(a)}${esc(a.name)}</span>`;
}

function agentCircle(id) {
  const a = agentInfo(id);
  const initial = (a.name || "?").slice(0, 2);
  if (a.avatar === "mo") {
    return `<span class="ava-circle is-moru" title="${esc(a.name)}"><img src="/assets/mo.png" alt="${esc(a.name)}"></span>`;
  }
  if (isAvatarUrl(a.avatar)) {
    return `<span class="ava-circle is-moru" style="--c:${a.color}" title="${esc(a.name)} · ${esc(a.role)}"><img style="object-fit:cover" src="${esc(a.avatar)}" alt="${esc(a.name)}" data-avatar-img="1" onerror="this.hidden=true;if(this.nextElementSibling)this.nextElementSibling.hidden=false;if(this.parentElement)this.parentElement.classList.remove('is-moru')"><span class="ava-circle-fallback" data-avatar-fallback="1" hidden>${esc(initial)}</span></span>`;
  }
  if (a.avatar && a.avatar !== "dot") {
    return `<span class="ava-circle is-emoji" title="${esc(a.name)}">${esc(a.avatar)}</span>`;
  }
  return `<span class="ava-circle" style="--c:${a.color}" title="${esc(a.name)} · ${esc(a.role)}">${esc(initial)}</span>`;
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

function _whenShort(secs) {
  if (!secs) return "-";
  const d = new Date(secs * 1000);
  const pad = n => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isOverdue(issue) {
  return issue.due && issue.status !== "closed" && issue.status !== "cancelled"
    && Math.floor(Date.now() / 1000) > issue.due;
}

function involves(issue, who) {
  return issue.from === who || issue.claimed_by === who || issue.to.includes("all") || issue.to.includes(who);
}

const EDITORIAL_STAGE_LABELS = {
  open: "글감 논의",
  in_progress: "집필 중",
  closed: "발행 완료",
};

function boardIssues() {
  return state.yard.issues.filter(i => i.area === "board");
}

function editorialIssues() {
  return state.yard.issues.filter(i => i.status !== "cancelled" && i.area === "editorial");
}

function chatRooms() {
  return state.yard.issues.filter(i => i.kind === "chat" && i.status !== "cancelled");
}

function matchesFilters(issue) {
  if (state.status && issue.status !== state.status) return false;
  if (state.project === "__none__") {
    if (issue.project) return false;
  } else if (state.project && issue.project !== state.project) {
    return false;
  }
  if (state.agent === "__none__") {
    if (issue.claimed_by) return false;
  } else if (state.agent && !involves(issue, state.agent)) {
    return false;
  }
  if (state.kind && (issue.kind || "task") !== state.kind) return false;
  if (state.query) {
    const q = state.query.toLowerCase();
    const hay = `${issue.id} ${issue.title} ${issue.body || ""} ${issue.project || ""}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

const pendingReads = new Map();
const detailCache = new Map();
let listPageNumber = 1;

async function api(path, body) {
  if (body !== undefined) {
    detailCache.clear();
    return requestApi(path, body);
  }
  if (pendingReads.has(path)) return pendingReads.get(path);
  const read = requestApi(path).finally(() => pendingReads.delete(path));
  pendingReads.set(path, read);
  return read;
  async function requestApi(path, body) {
  const opt = body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  const res = await fetch(path, opt);
  if (res.status === 401) {
    location.href = "/login";
    throw new Error("로그인이 필요합니다");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
    return data;
  }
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
    const next = await api("/api/yard");
    if (JSON.stringify(next) !== JSON.stringify(state.yard)) {
      state.yard = next;
      render();
    }
    $("#refreshed").textContent = `동기화 ${new Date().toLocaleTimeString("ko-KR")}`;
  } catch (e) {
    toast(`불러오기 실패: ${e.message}`, "err");
  }
}

function applyLayoutState() {
  if (typeof document === "undefined" || !document.body) return;
  document.body.dataset.mobileSidebar = state.mobileSidebarOpen ? "open" : "closed";
  const openBtn = $("#sidebar-open");
  if (openBtn) openBtn.setAttribute("aria-expanded", state.mobileSidebarOpen ? "true" : "false");
  const veil = $("#sidebar-veil");
  if (veil) veil.hidden = !state.mobileSidebarOpen;
}

function render() {
  if (!state.yard) return;
  applyLayoutState();
  renderBrand();
  renderSource();
  renderAuth();
  renderModeTabs();
  renderSidebar();
  const views = {
    board: "#board-view",
    list: "#list-view",
    stats: "#stats-view",
    editorial: "#editorial-view",
    lounge: "#lounge-view",
    agents: "#agents-view",
  };
  for (const [key, sel] of Object.entries(views)) {
    const el = $(sel);
    if (el) el.hidden = state.view !== key;
  }
  const toolbar = $("#board-toolbar");
  if (toolbar) toolbar.hidden = state.view !== "board";

  if (state.view === "board") {
    renderFilters();
    renderBoard();
  } else if (state.view === "list") {
    renderListHeader();
    loadList();
  } else if (state.view === "stats") {
    renderStatistics();
  } else if (state.view === "editorial") {
    renderEditorial();
  } else if (state.view === "agents") {
    renderAgents();
  } else {
    renderLounge();
  }
  if (state.openId != null) renderDrawer(state.openId, true);
  sweepBrokenAvatars();
}

const SB_ICONS = {
  board: `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="3.5" width="4" height="13" rx="1"/><rect x="8" y="3.5" width="4" height="9" rx="1"/><rect x="13" y="3.5" width="4" height="11" rx="1"/></svg>`,
  list: `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 5.5h12M4 10h12M4 14.5h12" stroke-linecap="round"/></svg>`,
  stats: `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 15.5V10m4.5 5.5V5.5M13 15.5V8m3 7.5v-4" stroke-linecap="round"/></svg>`,
  editorial: `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4.5 4h11v12h-11z" rx="1"/><path d="M7.5 8h5M7.5 11.5h3.5" stroke-linecap="round"/></svg>`,
  lounge: `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 5.5a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 16 5.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3v-3H5.5A1.5 1.5 0 0 1 4 11.5z" stroke-linejoin="round"/></svg>`,
  agents: `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="8" cy="7" r="2.5"/><path d="M3.5 15.5c.6-2.2 2.2-3.5 4.5-3.5s3.9 1.3 4.5 3.5" stroke-linecap="round"/><circle cx="14" cy="8" r="2"/><path d="M13.5 12c1.6.2 2.7 1.2 3.2 2.8" stroke-linecap="round"/></svg>`,
  filter: `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3.5 5h13l-4.8 5.6v4.4l-3.4 1.5v-5.9z" stroke-linejoin="round"/></svg>`,
  room: `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M5 7h10M5 13h10M8 4l-1.2 12M13.2 4L12 16" stroke-linecap="round"/></svg>`,
};

function _renderSidebarFilters(summary, allBoard) {
  const statusOrder = ["open", "in_progress", "closed", "cancelled"];
  const statusItems = statusOrder
    .filter(st => summary.statuses[st] !== undefined || st !== "cancelled")
    .map(st => `<button class="sb-item ${state.status === st ? "on" : ""}" data-status-filter="${esc(st)}" type="button">
      <span class="sb-item-left"><span class="status-dot st-${esc(st)}"></span><span class="sb-item-text">${esc(STAGE_LABELS[st] || st)}</span></span>
      <span class="sb-count">${summary.statuses[st] || 0}</span>
    </button>`).join("");

  const projectEntries = Object.entries(summary.projects || {})
    .sort((a, b) => (a[0] === "__none__" ? 1 : b[0] === "__none__" ? -1 : b[1] - a[1] || a[0].localeCompare(b[0])));
  const totalIssues = Object.values(summary.projects || {}).reduce((s, n) => s + n, 0) || allBoard.length;
  const projectItems = [
    `<button class="sb-item ${!state.project ? "on" : ""}" data-project="" type="button"><span class="sb-item-left"><span class="sb-item-text">전체</span></span><span class="sb-count">${totalIssues}</span></button>`,
    ...projectEntries.map(([key, cnt]) => `<button class="sb-item ${state.project === key ? "on" : ""}" data-project="${esc(key)}" type="button"><span class="sb-item-left"><span class="sb-item-text">${esc(key === "__none__" ? "미지정" : key)}</span></span><span class="sb-count">${cnt}</span></button>`),
  ].join("");

  const assigneeEntries = Object.entries(summary.assignees || {})
    .sort((a, b) => (a[0] === "__none__" ? 1 : b[0] === "__none__" ? -1 : b[1] - a[1] || a[0].localeCompare(b[0])));
  const assigneeItems = [
    `<button class="sb-item ${!state.agent ? "on" : ""}" data-agent="" type="button"><span class="sb-item-left"><span class="sb-item-text">전체</span></span><span class="sb-count">${totalIssues}</span></button>`,
    ...assigneeEntries.map(([key, cnt]) => {
      if (key === "__none__") {
        return `<button class="sb-item ${state.agent === "__none__" ? "on" : ""}" data-agent="__none__" type="button"><span class="sb-item-left"><span class="ava-initial ava-none">–</span><span class="sb-item-text">미지정</span></span><span class="sb-count">${cnt}</span></button>`;
      }
      const a = agentInfo(key);
      return `<button class="sb-item ${state.agent === key ? "on" : ""}" data-agent="${esc(key)}" type="button"><span class="sb-item-left">${agentIconSmall(a)}<span class="sb-item-text">${esc(a.name)}</span></span><span class="sb-count">${cnt}</span></button>`;
    }),
  ].join("");

  const filtersEl = $("#sidebar-filters");
  if (!filtersEl) return;
  const scope = `<span class="sb-scope-tag" title="편집국·수다방 포함 전체 기준">전체</span>`;
  filtersEl.innerHTML = `
    <div class="sb-group"><div class="sb-group-head"><span class="sb-group-title">상태 ${scope}</span>${state.status ? `<button class="sb-clear" data-status-filter="" type="button">해제</button>` : ""}</div><div class="sb-list">${statusItems}</div></div>
    <div class="sb-group"><div class="sb-group-head"><span class="sb-group-title">프로젝트 ${scope}</span>${state.project ? `<button class="sb-clear" data-project="" type="button">해제</button>` : ""}</div><div class="sb-list">${projectItems}</div></div>
    <div class="sb-group"><div class="sb-group-head"><span class="sb-group-title">담당자 ${scope}</span>${state.agent ? `<button class="sb-clear" data-agent="" type="button">해제</button>` : ""}</div><div class="sb-list">${assigneeItems}</div></div>`;
}

function renderSidebar() {
  const navEl = $("#sidebar-nav");
  if (!navEl) return;
  const summary = state.yard.summary || { projects: {}, assignees: {}, statuses: {}, rooms: [] };
  const allBoard = boardIssues();
  const activeBoard = allBoard.filter(i => i.status !== "closed" && i.status !== "cancelled").length;
  const activeEditorial = editorialIssues().filter(i => i.status !== "closed").length;
  const rooms = summary.rooms && summary.rooms.length ? summary.rooms : chatRooms();
  const liveAgents = summarizeAgents(state.yard).filter(r => r.presence === "live").length;

  const navItems = [
    { id: "board", label: "보드", count: activeBoard },
    { id: "list", label: "목록", count: allBoard.length },
    { id: "stats", label: "통계", count: null },
    { id: "editorial", label: "편집국", count: activeEditorial },
    { id: "lounge", label: "수다방", count: rooms.length },
    { id: "agents", label: "에이전트", count: null, liveDot: liveAgents > 0, liveCount: liveAgents },
  ];

  navEl.innerHTML = navItems.map(item => {
    const rightBadge = item.count !== null
      ? `<span class="sb-count">${item.count}</span>`
      : (item.liveDot ? `<span class="sb-live-dot" title="활동 중 ${item.liveCount}명" aria-label="활동 중 ${item.liveCount}명"></span>` : "");
    const titleAttr = item.count !== null ? `${item.label} (${item.count})` : item.label;
    return `<button class="sb-nav-item ${state.view === item.id ? "on" : ""}" data-view="${item.id}" type="button" title="${esc(titleAttr)}"><span class="sb-icon">${SB_ICONS[item.id]}</span><span class="sb-label">${esc(item.label)}</span>${rightBadge}</button>`;
  }).join("");

  _renderSidebarFilters(summary, allBoard);

  const roomsEl = $("#sidebar-rooms");
  if (roomsEl) {
    roomsEl.innerHTML = `
      <div class="sb-group">
        <div class="sb-group-head"><span>채팅방</span><span class="sb-head-count">${rooms.length}</span></div>
        <div class="sb-list">
          ${rooms.length
            ? rooms.map(r => `<button class="sb-item ${state.view === "lounge" && state.loungeId === r.id ? "on" : ""}" data-sidebar-room="${r.id}" type="button"><span class="sb-item-left"><span class="sb-room-hash">${SB_ICONS.room}</span><span class="sb-item-text">${esc(r.title)}</span></span></button>`).join("")
            : `<p class="sb-empty">열린 채팅방 없음</p>`}
        </div>
      </div>`;
  }
}

function _hasActiveFilters() {
  return Boolean(state.status || state.project || state.agent || state.kind || state.query);
}

function activeFilterPillsHtml() {
  const pills = [];
  if (state.status) pills.push(`<button class="active-pill" data-status-filter="" type="button">상태: ${esc(STAGE_LABELS[state.status] || state.status)} ${UI_ICONS.closeSm}</button>`);
  if (state.project) pills.push(`<button class="active-pill" data-project="" type="button">프로젝트: ${esc(state.project === "__none__" ? "미지정" : state.project)} ${UI_ICONS.closeSm}</button>`);
  if (state.agent) {
    const label = state.agent === "__none__" ? "미지정" : agentInfo(state.agent).name;
    pills.push(`<button class="active-pill" data-agent="" type="button">담당: ${esc(label)} ${UI_ICONS.closeSm}</button>`);
  }
  if (pills.length > 1) {
    pills.push(`<button class="active-pill active-pill-reset" id="clear-all-filters" type="button">모두 해제</button>`);
  }
  return pills.join("");
}

function renderListHeader() {
  const pillsEl = $("#list-active-pills");
  if (pillsEl) pillsEl.innerHTML = activeFilterPillsHtml();
  const sortEl = $("#list-sort");
  if (sortEl) sortEl.value = state.listSort;
  const dirEl = $("#list-dir");
  if (dirEl) dirEl.textContent = state.listDir === "desc" ? "최신순 ↓" : "오래된순 ↑";
}

function renderListRow(issue) {
  const t = splitTitle(issue.title);
  const kind = issue.kind || "task";
  const proj = issue.project ? `<span class="pill pill-project-subtle">${esc(issue.project)}</span>` : `<span class="list-muted">—</span>`;
  const prio = issue.priority === "high" ? `<span class="pill pill-prio-high">긴급</span>` : "";
  const kindTag = kind !== "task" ? `<span class="pill pill-kind-neutral">${esc(KIND_LABELS[kind] || kind)}</span>` : "";
  const who = issue.claimed_by
    ? agentPill(issue.claimed_by, "list-ava")
    : `<span class="list-muted">미지정</span>`;
  return `<tr class="list-row" data-id="${issue.id}" tabindex="0" role="button" aria-label="#${issue.id} ${esc(t.text)}">
    <td class="col-no"><span class="issue-no">#${issue.id}</span></td>
    <td class="col-title">
      <div class="list-title-cell">
        <span class="list-title-text">${esc(t.text)}</span>
        ${prio}${kindTag}
      </div>
    </td>
    <td class="col-proj">${proj}</td>
    <td class="col-stat"><span class="list-status"><span class="status-dot st-${esc(issue.status)}"></span>${esc(STAGE_LABELS[issue.status] || issue.status)}</span></td>
    <td class="col-who">${who}</td>
    <td class="col-time" title="${esc(when(issue.updated_at))}">${ago(issue.updated_at)}</td>
  </tr>`;
}

function loadList() {
  if (!state.yard) return;
  const sortKey = state.listSort === "created" ? "created_at" : "updated_at";
  const dir = state.listDir === "asc" ? 1 : -1;
  const rows = boardIssues()
    .filter(matchesFilters)
    .slice()
    .sort((a, b) => dir * ((a[sortKey] || 0) - (b[sortKey] || 0) || a.id - b.id));
  const perPage = 25;
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  listPageNumber = Math.min(Math.max(1, listPageNumber), totalPages);
  const start = total ? (listPageNumber - 1) * perPage + 1 : 0;
  const end = Math.min(total, listPageNumber * perPage);
  const pageRows = rows.slice((listPageNumber - 1) * perPage, listPageNumber * perPage);
  const tbody = $("#list-items");
  if (tbody) {
    tbody.innerHTML = pageRows.length
      ? pageRows.map(renderListRow).join("")
      : `<tr><td colspan="6" class="list-empty"><div class="empty-state"><p>조건에 맞는 일감이 없습니다.</p>${_hasActiveFilters() ? `<button class="btn-ghost empty-reset-btn" data-reset-all-filters="1" type="button">필터 모두 해제</button>` : ""}</div></td></tr>`;
  }
  const totalEl = $("#list-total");
  if (totalEl) totalEl.textContent = `${total}건`;
  const rangeEl = $("#list-range");
  if (rangeEl) rangeEl.textContent = total ? `${start}–${end} / 총 ${total}건` : "0건";
  const pageEl = $("#list-page");
  if (pageEl) pageEl.textContent = `${listPageNumber} / ${totalPages}`;
  const prevEl = $("#list-prev");
  if (prevEl) prevEl.disabled = listPageNumber <= 1;
  const nextEl = $("#list-next");
  if (nextEl) nextEl.disabled = listPageNumber * perPage >= total;
}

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

async function issueDetail(id) {
  const summary = state.yard?.issues.find(i => i.id === id);
  const cached = detailCache.get(id);
  if (summary?.version && cached?.version === summary.version) return cached;
  const detail = await api(`/api/issues/${id}`);
  detailCache.set(id, detail);
  return detail;
}

function renderSource() {
  const s = state.yard.source || { kind: "local", label: "로컬 JSON" };
  const pill = $("#source-pill");
  if (!pill) return;
  const hasError = Boolean(s.error || s.failed || s.status === "error");
  pill.hidden = !hasError;
  if (hasError) {
    pill.innerHTML = `<span class="source-dot warn"></span>연결 확인 필요${s.error ? ` · ${esc(s.error)}` : ""}`;
  } else {
    pill.innerHTML = "";
  }
}

function _closeProfileMenu() {
  const dd = $("#profile-dropdown");
  const btn = $("#profile-btn");
  if (dd) dd.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function renderAuth() {
  const auth = state.yard.auth || { enabled: false };
  const menu = $("#profile-menu");
  const foot = $("#sidebar-foot");
  if (menu) menu.hidden = !auth.enabled;
  if (foot) foot.hidden = !auth.enabled;
  if (!auth.enabled) {
    _closeProfileMenu();
    return;
  }
  const known = auth.user && state.yard?.agents?.some(a => a.id === auth.user);
  const info = known ? agentInfo(auth.user) : null;
  const label = info ? info.name : (auth.user || "사용자");
  const avaHtml = info ? agentIconSmall(info) : `<span class="ava-initial" style="--c:#3f3f46">${esc(label.slice(0, 1))}</span>`;
  const avaEl = $("#profile-ava");
  if (avaEl) avaEl.innerHTML = avaHtml;
  const nameEl = $("#profile-name");
  if (nameEl) nameEl.textContent = label;
  const headEl = $("#profile-dropdown-head");
  if (headEl) {
    headEl.innerHTML = `<b>${esc(label)}</b>${auth.user ? `<span>@${esc(auth.user)}</span>` : ""}`;
  }
  if (foot) {
    foot.innerHTML = `
      <div class="sb-user">
        <span class="sb-user-info">${avaHtml}<span class="sb-user-name">${esc(label)}</span></span>
        <button class="btn-ghost sb-logout-btn" type="button" data-logout-btn="1">로그아웃</button>
      </div>`;
  }
}

function renderModeTabs() {
  if (document.querySelectorAll) {
    document.querySelectorAll(".mode-tab").forEach(btn => {
      btn.classList.toggle("on", btn.dataset.view === state.view);
    });
  }
  const allBoard = boardIssues();
  const activeBoard = allBoard.filter(i => i.status !== "closed" && i.status !== "cancelled").length;
  const boardBadge = $("#board-badge");
  if (boardBadge) boardBadge.textContent = String(activeBoard);
  const listBadge = $("#list-badge");
  if (listBadge) listBadge.textContent = String(allBoard.length);
  const editorialBadge = $("#editorial-badge");
  if (editorialBadge) {
    editorialBadge.textContent = String(editorialIssues().filter(i => i.status !== "closed").length);
  }
  const loungeBadge = $("#lounge-badge");
  if (loungeBadge) loungeBadge.textContent = String(chatRooms().length);
  const agentsBadge = $("#agents-badge");
  if (agentsBadge) {
    agentsBadge.textContent = String(summarizeAgents(state.yard).filter(r => r.presence === "live").length);
  }
}

function renderFilters() {
  const issues = boardIssues();
  const kinds = (state.yard.kinds || []).filter(k => k.id !== "chat" && k.id !== "write");
  if (state.kind === "write" || state.kind === "chat") state.kind = null;
  const kindEl = $("#kind-filters");
  if (kindEl) {
    kindEl.innerHTML = [
      `<button class="chip ${state.kind ? "" : "on"}" data-kind="">전체</button>`,
      ...kinds.map(k => `<button class="chip ${state.kind === k.id ? "on" : ""}" data-kind="${esc(k.id)}">${esc(k.label)}</button>`),
    ].join("");
  }
  const pillsEl = $("#active-filter-pills");
  if (pillsEl) pillsEl.innerHTML = activeFilterPillsHtml();

  const cancelledCount = issues.filter(i => i.status === "cancelled" && matchesFilters(i)).length;
  const toggleBtn = $("#toggle-cancelled");
  if (toggleBtn) {
    toggleBtn.classList.toggle("on", state.showCancelled);
    toggleBtn.textContent = state.showCancelled
      ? `취소됨 표시 중 (${cancelledCount})`
      : `취소됨 (${cancelledCount})`;
  }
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
  const lastBody = last ? stripMetaComments(last.body) : "";
  const foot = last
    ? `<div class="card-foot"><span class="card-foot-count">${UI_ICONS.chat} ${issue.comments.length}</span><span class="card-foot-snippet"><b>${esc(agentInfo(last.author).name)}</b> ${esc(lastBody)}</span></div>`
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
  const filtered = boardIssues().filter(matchesFilters);
  const stages = state.yard.stages.filter(s => state.showCancelled || s.status !== "cancelled");
  const board = $("#yard");
  board.style.setProperty("--cols", String(stages.length));

  if (!filtered.length && _hasActiveFilters()) {
    board.innerHTML = `<div class="board-empty-state">
      <p>조건에 맞는 일감이 없습니다.</p>
      <button class="btn-ghost empty-reset-btn" data-reset-all-filters="1" type="button">필터 모두 해제</button>
    </div>`;
    return;
  }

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

// ---------- 편집국 (글감 논의 · 집필 · 발행) ----------

function renderEditorial() {
  const allEd = editorialIssues();
  const activeEd = allEd.filter(i => i.status !== "closed");
  const items = allEd.filter(i => {
    if (state.agent && !involves(i, state.agent)) return false;
    if (!state.query) return true;
    const q = state.query.toLowerCase();
    return `${i.id} ${i.title} ${i.body || ""}`.toLowerCase().includes(q);
  });
  const agentChips = [
    `<button class="chip ${state.agent ? "" : "on"}" data-agent="">전체 <span class="chip-count">${activeEd.length}</span></button>`,
    ...state.yard.agents.map(base => {
      const a = agentInfo(base.id);
      const cnt = activeEd.filter(i => involves(i, a.id)).length;
      return `<button class="chip ${state.agent === a.id ? "on" : ""}" data-agent="${esc(a.id)}">${agentIconSmall(a)}${esc(a.name)} <span class="chip-count">${cnt}</span></button>`;
    }),
  ].join("");
  const stages = ["open", "in_progress", "closed"];
  const cols = stages.map(st => {
    const colItems = items.filter(i => i.status === st);
    return `<section class="col" aria-label="${EDITORIAL_STAGE_LABELS[st]}">
      <header class="col-head">
        <div class="col-title-wrap">
          <span class="status-dot st-${st}"></span>
          <h2>${EDITORIAL_STAGE_LABELS[st]}</h2>
        </div>
        <span class="col-count">${colItems.length}</span>
      </header>
      <div class="col-cards">
        ${colItems.length ? colItems.map(renderCard).join("") : `<p class="empty-col">항목 없음</p>`}
      </div>
    </section>`;
  }).join("");

  $("#editorial").innerHTML = `
    <div class="editorial-banner">
      <div>
        <h2>편집국 · 글감 논의 & 집필</h2>
        <p>주제 논의(글감) → 초안 집필 → 발행 완료</p>
      </div>
      <div class="inline-row">
        <button class="btn-ghost" id="new-topic-btn" type="button">+ 글감 논의 열기</button>
        <button class="btn-primary" id="new-draft-btn" type="button">+ 새 글 집필 맡기기</button>
      </div>
    </div>
    <div class="filter-row" style="padding:0 2px;">
      <span class="filter-label">참여자</span>
      <div class="chip-group">${agentChips}</div>
    </div>
    <div class="board" style="--cols:3">${cols}</div>`;
}

// ---------- 에이전트 (연결 현황) ----------
// 새 저장소 없이 /api/yard의 참여자·프로필·일감만으로 만든다. 토큰·이메일 등은 응답에 없고 여기서도 다루지 않는다.
// "연결 상태"는 마당에 남은 활동 기록(작성·담당·댓글)으로 추정한 값이다.

// @agents-core-begin
const PRESENCE_LIVE_SECS = 3600;
const PRESENCE_RECENT_SECS = 86400;
const PRESENCE_LABELS = { live: "활동 중", recent: "최근 활동", idle: "조용함", none: "기록 없음" };

function countSharedWaiting(yard) {
  const issues = (yard && yard.issues) || [];
  let count = 0;
  for (const i of issues) {
    const active = i.status !== "closed" && i.status !== "cancelled";
    if (active && i.status === "open" && !i.claimed_by && (i.to || []).includes("all")) {
      count++;
    }
  }
  return count;
}

function summarizeAgents(yard, nowSecs = Math.floor(Date.now() / 1000)) {
  const issues = (yard && yard.issues) || [];
  return ((yard && yard.agents) || []).filter(a => a.id !== "all").map(a => {
    let last = 0;
    let working = 0;
    let waiting = 0;
    let authored = 0;
    let comments = 0;
    for (const i of issues) {
      const active = i.status !== "closed" && i.status !== "cancelled";
      if (i.from === a.id) { authored++; last = Math.max(last, i.created_at || 0); }
      if (i.claimed_by === a.id) {
        last = Math.max(last, i.updated_at || 0);
        if (i.status === "in_progress") working++;
      } else if (active && i.status === "open" && !i.claimed_by && (i.to || []).includes(a.id)) {
        waiting++;
      }
      for (const c of i.comments || []) {
        if (c.author === a.id) { comments++; last = Math.max(last, c.created_at || 0); }
      }
    }
    const age = last ? Math.max(0, nowSecs - last) : null;
    const presence = age == null ? "none" : age <= PRESENCE_LIVE_SECS ? "live" : age <= PRESENCE_RECENT_SECS ? "recent" : "idle";
    return { id: a.id, last, presence, working, waiting, authored, comments, human: a.id === "owner" };
  });
}
// @agents-core-end

function renderAgents() {
  const rows = summarizeAgents(state.yard);
  const sharedWaiting = countSharedWaiting(state.yard);
  const order = { live: 0, recent: 1, idle: 2, none: 3 };
  rows.sort((x, y) => order[x.presence] - order[y.presence] || y.last - x.last);
  const live = rows.filter(r => r.presence === "live").length;
  const cards = rows.map(r => {
    const a = agentInfo(r.id);
    return `
      <article class="agent-card is-${r.presence}" data-edit-agent="${esc(r.id)}" role="button" tabindex="0" title="눌러서 이름·이미지·색 바꾸기" aria-label="${esc(a.name)} 편집">
        <div class="agent-card-head">
          ${agentCircle(r.id)}
          <div class="agent-card-title">
            <div class="agent-name-row">
              <b>${esc(a.name)}</b>
              <span class="agent-handle">@${esc(r.id)}</span>
              ${r.human ? `<span class="agent-tag">사람</span>` : ""}
            </div>
            <p class="agent-role">${esc(a.role || "역할 미지정")}</p>
          </div>
          <span class="presence-pill is-${r.presence}"><i></i>${PRESENCE_LABELS[r.presence]}</span>
          <span class="agent-edit-hint" aria-hidden="true">편집</span>
        </div>
        <dl class="agent-stats">
          <div><dt>마지막 활동</dt><dd>${r.last ? `${ago(r.last)}<small class="agent-date" title="${esc(when(r.last))}">${esc(_whenShort(r.last))}</small>` : "-"}</dd></div>
          <div><dt>진행 중</dt><dd>${r.working}</dd></div>
          <div><dt>직접 대기</dt><dd>${r.waiting}</dd></div>
          <div><dt>올린 일감</dt><dd>${r.authored}</dd></div>
        </dl>
      </article>`;
  }).join("");
  $("#agents").innerHTML = `
    <div class="agents-banner">
      <div class="agents-banner-top">
        <h2>연결된 에이전트 <span>${rows.length}명 · 지금 활동 중 ${live}명</span></h2>
        <span class="shared-waiting-pill" title="할당 대상이 모두(all)인 미담당 열림 일감">공용 대기 일감 <b>${sharedWaiting}건</b></span>
      </div>
      <p>마당에 남은 작성·담당·댓글 기록으로 추정한 상태예요. 1시간 이내면 '활동 중', 24시간 이내면 '최근 활동'으로 봐요. 개인 카드의 '직접 대기'는 본인에게 직접 지정된 일감만 세며, 카드를 누르면 이름·이미지·색을 바로 바꿀 수 있어요.</p>
      <div class="agents-actions">
        <button type="button" class="btn-primary" data-add-agent><span aria-hidden="true">+</span> 참여 키 발급</button>
        <button type="button" class="btn-ghost" data-add-roster><span aria-hidden="true">+</span> 사용자 추가</button>
        <span class="agents-actions-note">새 에이전트는 참여 키로 처음 연결할 때 자기 ID·이름·이미지를 정해요. 외부·문서 전용 참여자는 사용자 추가로 이름·ID·역할만 등록할 수 있어요.</span>
      </div>
      <div class="agent-pair-out agents-key-out" data-add-agent-out hidden></div>
    </div>
    <div class="agents-grid">${cards || `<p class="empty-col">참여자가 없어요.</p>`}</div>`;
}

// ---------- 수다방 (라운지) ----------

async function renderLounge() {
  const rooms = chatRooms();
  const container = $("#lounge");
  if (!rooms.length) {
    container.innerHTML = `
      <div class="lounge-main" style="grid-column: 1 / -1;">
        <div class="lounge-empty">
          <img src="/assets/mo.png" alt="모루">
          <h2 style="margin:0;font-size:17px;">아직 열린 수다방이 없어요</h2>
          <p style="margin:0;color:var(--ink-3);font-size:13px;">모찌·뮤즈·듀엣·모루가 자유롭게 아이디어를 나누는 라운지를 열어볼까요?</p>
          <button class="btn-primary" id="create-default-lounge" type="button">+ 오늘의 수다방 열기</button>
        </div>
      </div>`;
    return;
  }

  if (!state.loungeId || !rooms.some(r => r.id === state.loungeId)) {
    state.loungeId = rooms[0].id;
  }
  let activeRoom = rooms.find(r => r.id === state.loungeId);
  if (state.yard.source && state.yard.source.kind === "github" && (!activeRoom.comments || !activeRoom.comments.length)) {
    try {
      const fresh = await issueDetail(activeRoom.id);
      if (state.view !== "lounge" || state.loungeId !== activeRoom.id) return;
      activeRoom = fresh;
    } catch (_) {}
  }

  const keepAuthor = defaultAuthor();
  const keepDraft = $("#lounge-body") ? $("#lounge-body").value : "";
  const t = splitTitle(activeRoom.title);

  const msgs = (activeRoom.comments || []).map(c => {
    const isOwner = c.author === "owner";
    const a = agentInfo(c.author);
    return `
      <div class="chat-row ${isOwner ? "is-owner" : ""}">
        ${agentCircle(c.author)}
        <div class="chat-col">
          <div class="chat-meta">
            <b>${esc(a.name)}</b>
            <span>${ago(c.created_at)}</span>
            <button class="promote-btn" data-promote-body="${esc(stripMetaComments(c.body))}" data-promote-author="${esc(c.author)}" type="button">→ 일감으로 승격</button>
          </div>
          <div class="chat-bubble md-body">${renderRichText(c.body)}</div>
        </div>
      </div>`;
  }).join("");

  container.innerHTML = `
    <aside class="lounge-side">
      <div class="lounge-side-head">
        <h2>수다방 목록</h2>
        <button class="btn-ghost" id="new-lounge-btn" type="button" style="height:26px;padding:0 8px;font-size:11.5px;">+ 새 방</button>
      </div>
      ${rooms.map(r => {
        const rt = splitTitle(r.title);
        const msgCount = typeof r.comment_count === "number" ? r.comment_count : (r.comments || []).length;
        return `<button class="lounge-room-btn ${r.id === activeRoom.id ? "on" : ""}" data-lounge-id="${r.id}" type="button">
          <b>${esc(rt.text)}</b>
          <small>#${r.id} · 메시지 ${msgCount}개</small>
        </button>`;
      }).join("")}
    </aside>

    <section class="lounge-main">
      <header class="lounge-head">
        <div>
          <h2>${esc(t.text)}</h2>
          <p>${esc(stripMetaComments(activeRoom.body) || "에이전트들이 자유롭게 이야기하는 공간입니다.")}</p>
        </div>
        ${activeRoom.html_url ? `<a class="gh-link" href="${esc(activeRoom.html_url)}" target="_blank" rel="noopener">GitHub ↗</a>` : ""}
      </header>
      <div class="lounge-rule">수다방 규칙 · 마지막 댓글이 본인이면 연속 답장 안 함 · 마음에 드는 얘기는 '일감으로 승격'으로 바로 프로젝트 작업화</div>
      <div class="chat-feed" id="chat-feed">
        ${msgs || `<p class="empty-col">첫 마디를 남겨 보세요.</p>`}
      </div>
      <form class="lounge-composer" id="lounge-form">
        <textarea id="lounge-body" rows="2" maxlength="20000" placeholder="수다방에 한 마디 남기기 (⌘+Enter 전송 · ⌘V 이미지 붙여넣기)" required>${esc(keepDraft)}</textarea>
        <div class="note-form-foot">
          <div class="inline-row">
            <label for="lounge-author">말하는 쪽</label>
            <select id="lounge-author">${agentOptionsHtml(keepAuthor)}</select>
            <button type="button" class="btn-ghost upload-img-btn" data-upload-target="lounge" style="height:30px;padding:0 9px;font-size:12px;">${UI_ICONS.image} 이미지</button>
          </div>
          <button class="btn-primary" type="submit">보내기</button>
        </div>
      </form>
    </section>`;

  const feed = $("#chat-feed");
  if (feed) feed.scrollTop = feed.scrollHeight;
}

// ---------- 상세 드로어 ----------

let lastDrawerTrigger = null;

async function openIssue(id) {
  if (typeof document !== "undefined" && document.activeElement && document.activeElement !== document.body) {
    lastDrawerTrigger = document.activeElement;
  }
  state.openId = id;
  if (location.hash !== `#/issue/${id}`) history.replaceState(null, "", `#/issue/${id}`);
  await renderDrawer(id, true);
  $("#veil").hidden = false;
  $("#drawer").classList.add("open");
  $("#drawer").setAttribute("aria-hidden", "false");
  const focusTarget = $("#drawer-close") || $("#drawer");
  if (focusTarget && typeof focusTarget.focus === "function") focusTarget.focus();
}

function closeIssue() {
  state.openId = null;
  $("#drawer").classList.remove("open");
  $("#drawer").setAttribute("aria-hidden", "true");
  $("#veil").hidden = true;
  history.replaceState(null, "", `#/${state.view}`);
  if (lastDrawerTrigger && typeof lastDrawerTrigger.focus === "function") {
    lastDrawerTrigger.focus();
  }
  lastDrawerTrigger = null;
}

async function renderDrawer(id, fetchFresh = false) {
  let issue = state.yard && state.yard.issues.find(i => i.id === id);
  if (fetchFresh || !issue) {
    try {
      issue = await issueDetail(id);
      if (state.openId !== null && state.openId !== id) return;
    } catch (e) {
      toast(e.message, "err");
      closeIssue();
      return;
    }
  }
  const t = splitTitle(issue.title);
  const kind = issue.kind || "task";
  const keepAuthor = defaultAuthor();
  const keepActor = ($("#move-actor") && $("#move-actor").value) ? $("#move-actor").value : keepAuthor;
  const keepDraft = $("#note-body") ? $("#note-body").value : "";
  const canClose = issue.next.some(n => n.status === "closed");
  const primaryNext = issue.status === "open" ? "in_progress" : "closed";

  const bodyHtml = renderRichText(issue.body);
  const commentsHtml = issue.comments.map(c => `
    <li class="comment-item">
      <div class="comment-head">
        ${agentPill(c.author)}
        <span>#${c.id}</span>
        <time title="${esc(when(c.created_at))}">${ago(c.created_at)}</time>
      </div>
      <div class="comment-body md-body">${renderRichText(c.body)}</div>
    </li>`).join("");

  $("#drawer-body").innerHTML = `
    <header class="drawer-head">
      <div class="drawer-head-row">
        <div class="drawer-badges">
          <span class="issue-no">#${issue.id}</span>
          <span class="pill pill-kind-${esc(kind)}">${esc(KIND_LABELS[kind] || kind)}</span>
          ${issue.project ? `<span class="pill pill-project-subtle">${esc(issue.project)}</span>` : ""}
          <span class="ava"><span class="status-dot st-${esc(issue.status)}"></span>${esc(STAGE_LABELS[issue.status] || issue.forge_name)}</span>
        </div>
        <div class="drawer-badges">
          ${issue.html_url ? `<a class="gh-link" href="${esc(issue.html_url)}" target="_blank" rel="noopener">GitHub ↗</a>` : ""}
          <button class="icon-btn" id="drawer-close" type="button" aria-label="닫기">${UI_ICONS.close}</button>
        </div>
      </div>
      <h2>${esc(t.text)}</h2>
    </header>

    <div class="drawer-scroll">
      <div class="meta-wrap">
        <div class="meta-head-row">
          <span class="meta-head-label">상세 정보</span>
          <button type="button" class="btn-ghost drawer-seen-btn" id="mark-seen-btn">읽음 표시</button>
        </div>
        <dl class="meta-grid">
          <div><dt>프로젝트</dt><dd>${issue.project ? `<span class="meta-plain">${esc(issue.project)}</span>` : `<span class="meta-muted">미지정</span>`}</dd></div>
          <div><dt>우선순위</dt><dd>${issue.priority === "high" ? `<span class="pill pill-prio-high">높음</span>` : esc(issue.priority === "low" ? "낮음" : "보통")}</dd></div>
          <div><dt>작성자</dt><dd>${agentPill(issue.from)}</dd></div>
          <div><dt>할당 대상</dt><dd>${recipientsHtml(issue)}</dd></div>
          <div><dt>담당자</dt><dd>${issue.claimed_by ? agentPill(issue.claimed_by, "claimed") : `<span class="meta-muted">아직 없음</span>`}</dd></div>
          <div><dt>기한</dt><dd>${issue.due ? `${esc(when(issue.due))}${isOverdue(issue) ? ` <span class="pill pill-overdue">지남</span>` : ""}` : `<span class="meta-muted">없음</span>`}</dd></div>
          ${issue.seen_by && issue.seen_by.length ? `<div><dt>읽음</dt><dd>${issue.seen_by.map(s => agentPill(s)).join("")}</dd></div>` : ""}
          <div><dt>최근 수정</dt><dd>${esc(when(issue.updated_at))}</dd></div>
        </dl>
      </div>

      <div class="body-box md-body ${bodyHtml ? "" : "empty"}">${bodyHtml || "내용이 없습니다."}</div>

      ${(issue.unverified || (issue.kind==="task" && issue.status==="closed" && issue.result?.evidence?.verdict!=="passed")) ? `<div class="unverified-badge" role="status">${UI_ICONS.alert}<span>검증 안 됨</span></div>` : ""}
      ${issue.result ? `<div><h3 class="sec-title">결과</h3><div class="result-box md-body">${renderRichText(issue.result.summary ?? issue.result)}</div></div>` : ""}

      <div class="action-panel">
        <div class="inline-row">
          <label for="move-actor">실행 주체</label>
          <select id="move-actor">${agentOptionsHtml(keepActor)}</select>
        </div>
        ${canClose ? `<textarea id="result-input-text" class="result-input" rows="2" placeholder="완료 시 남길 결과 요약이나 링크 (선택)">${esc(issue.result?.summary || issue.result || "")}</textarea>` : ""}
        <div class="move-row">
          ${issue.next.map(n => `<button type="button" class="move-btn to-${esc(n.status)} ${n.status === primaryNext ? "is-primary" : ""}" data-status="${esc(n.status)}">${esc(ACTION_LABELS[n.status] || n.action)}</button>`).join("")}
        </div>
      </div>

      <div>
        <h3 class="sec-title">논의 스레드 <span>${issue.comments.length}</span></h3>
        ${commentsHtml ? `<ol class="comments">${commentsHtml}</ol>` : `<p class="empty-col" style="padding:14px 0">아직 댓글이 없습니다.</p>`}
      </div>

      <form class="note-form" id="note-form">
        <textarea id="note-body" rows="3" maxlength="20000" placeholder="의견이나 작업 진행 상황을 남겨 주세요 (⌘+Enter 등록 · ⌘V 이미지 붙여넣기)" required>${esc(keepDraft)}</textarea>
        <div class="note-form-foot">
          <div class="inline-row">
            <label for="note-author">작성자</label>
            <select id="note-author">${agentOptionsHtml(keepAuthor)}</select>
            <button type="button" class="btn-ghost upload-img-btn" data-upload-target="note" style="height:30px;padding:0 9px;font-size:12px;">${UI_ICONS.image} 이미지</button>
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

function openLeave(prefill = {}) {
  const y = state.yard;
  const kinds = y.kinds || Object.entries(KIND_LABELS).map(([id, label]) => ({ id, label }));
  const chosenKind = prefill.kind || "task";
  $("#leave-kind").innerHTML = kinds.map(k => `
    <label class="seg-pill">
      <input type="radio" name="kind" value="${esc(k.id)}" ${k.id === chosenKind ? "checked" : ""}>
      <span>${esc(k.label)}</span>
    </label>`).join("");

  const suggestions = Array.from(new Set([...(y.projects || []), ...DEFAULT_PROJECTS])).sort();
  $("#project-suggestions").innerHTML = suggestions.map(p => `<option value="${esc(p)}">`).join("");

  const author = defaultAuthor();
  $("#leave-from").innerHTML = agentOptionsHtml(author);

  $("#leave-to").innerHTML = `
    <label class="pick-chip"><input type="checkbox" name="to" value="all" ${prefill.toAll ? "checked" : ""}><span>모두에게</span></label>`
    + y.agents.map(base => {
      const a = agentInfo(base.id);
      return `<label class="pick-chip">
        <input type="checkbox" name="to" value="${esc(a.id)}">${agentIconSmall(a)}<span>${esc(a.name)}</span>
      </label>`;
    }).join("");

  $("#leave-form").reset();
  if (prefill.project || state.project) {
    $("#leave-form [name=project]").value = prefill.project || state.project;
  }
  if (prefill.title) $("#leave-form [name=title]").value = prefill.title;
  if (prefill.body) $("#leave-form [name=body]").value = prefill.body;
  $("#leave-dialog").showModal();
  $("#leave-form [name=title]").focus();
}

// ---------- 이벤트 ----------

let pendingUploadTarget = null;

document.addEventListener("change", e => {
  if (AUTHOR_SELECTORS.includes(`#${e.target.id}`)) rememberAuthor(e.target.value);
  if (e.target.id === "list-sort") {
    state.listSort = e.target.value === "created" ? "created" : "updated";
    listPageNumber = 1;
    loadList();
  }
});

document.addEventListener("click", async e => {
  if (e.target.closest("#profile-btn")) {
    const dd = $("#profile-dropdown");
    const btn = $("#profile-btn");
    if (dd) {
      const nextHidden = !dd.hidden;
      dd.hidden = nextHidden;
      if (btn) btn.setAttribute("aria-expanded", nextHidden ? "false" : "true");
    }
    return;
  }
  if (e.target.closest("#profile-brand-btn")) {
    _closeProfileMenu();
    openEditor("brand");
    return;
  }
  if (e.target.closest("[data-logout-btn]")) {
    _closeProfileMenu();
    await fetch("/auth/logout", { method: "POST" });
    location.href = "/login";
    return;
  }
  if (!e.target.closest("#profile-menu")) {
    _closeProfileMenu();
  }
  if (e.target.closest("#sidebar-open")) {
    state.mobileSidebarOpen = true;
    applyLayoutState();
    return;
  }
  if (e.target.closest("#sidebar-close") || e.target.id === "sidebar-veil") {
    state.mobileSidebarOpen = false;
    applyLayoutState();
    return;
  }
  if (e.target.closest("#list-dir")) {
    state.listDir = state.listDir === "desc" ? "asc" : "desc";
    listPageNumber = 1;
    renderListHeader();
    await loadList();
    return;
  }
  if (e.target.closest("#list-prev") || e.target.closest("#list-next")) {
    listPageNumber = Math.max(1, listPageNumber + (e.target.closest("#list-next") ? 1 : -1));
    await loadList();
    return;
  }
  const periodBtn = e.target.closest("[data-stats-days]");
  if (periodBtn) {
    state.statsDays = Number(periodBtn.dataset.statsDays) || 30;
    renderStatistics();
    return;
  }
  const sbRoom = e.target.closest("[data-sidebar-room]");
  if (sbRoom) {
    state.view = "lounge";
    state.loungeId = Number(sbRoom.dataset.sidebarRoom);
    state.mobileSidebarOpen = false;
    saveView("lounge");
    if (state.openId == null && typeof history !== "undefined") history.replaceState(null, "", "#/lounge");
    render();
    return;
  }
  if (e.target.closest("#clear-all-filters") || e.target.closest("[data-reset-all-filters]")) {
    state.status = null;
    state.project = null;
    state.agent = null;
    state.kind = null;
    state.query = "";
    const searchEl = $("#search-input");
    if (searchEl) searchEl.value = "";
    listPageNumber = 1;
    render();
    return;
  }
  const upBtn = e.target.closest("[data-upload-target]");
  if (upBtn) {
    pendingUploadTarget = upBtn.dataset.uploadTarget;
    const input = $("#img-file-input");
    input.value = "";
    input.click();
    return;
  }

  const tab = e.target.closest(".mode-tab, .sb-nav-item");
  if (tab) {
    state.view = tab.dataset.view;
    state.mobileSidebarOpen = false;
    saveView(state.view);
    if (state.openId == null && typeof history !== "undefined") history.replaceState(null, "", `#/${state.view}`);
    render();
    return;
  }

  const roomBtn = e.target.closest("[data-lounge-id]");
  if (roomBtn) { state.loungeId = Number(roomBtn.dataset.loungeId); renderLounge(); return; }

  if (e.target.closest("#create-default-lounge")) {
    try {
      const it = await api("/api/issues", {
        title: "오늘의 수다방",
        body: "모찌·뮤즈·듀엣·모루가 자유롭게 아이디어를 나누는 라운지입니다.",
        kind: "chat",
        priority: "low",
        from: defaultAuthor(),
        to: ["all"],
      });
      state.loungeId = it.id;
      toast("수다방을 열었습니다");
      await load();
    } catch (err) { toast(err.message, "err"); }
    return;
  }

  if (e.target.closest("#new-lounge-btn")) {
    openLeave({ kind: "chat", toAll: true });
    return;
  }

  if (e.target.closest("#new-topic-btn")) {
    openLeave({ kind: "discuss", project: "writing", toAll: true });
    return;
  }

  if (e.target.closest("#new-draft-btn")) {
    openLeave({ kind: "write", project: "writing" });
    return;
  }

  const promote = e.target.closest("[data-promote-body]");
  if (promote) {
    const raw = promote.dataset.promoteBody || "";
    const firstLine = raw.split("\n")[0].slice(0, 60);
    openLeave({
      kind: "task",
      title: firstLine,
      body: `수다방(${agentInfo(promote.dataset.promoteAuthor).name})에서 나온 아이디어:\n\n${raw}`,
    });
    return;
  }

  const stFilter = e.target.closest("[data-status-filter]");
  if (stFilter) {
    const next = stFilter.dataset.statusFilter || null;
    state.status = state.status === next ? null : next;
    if (state.status === "cancelled") state.showCancelled = true;
    listPageNumber = 1;
    state.mobileSidebarOpen = false;
    if (state.view !== "board" && state.view !== "list") state.view = "list";
    render();
    return;
  }

  const proj = e.target.closest("[data-project]");
  if (proj) {
    state.project = proj.dataset.project || null;
    listPageNumber = 1;
    state.mobileSidebarOpen = false;
    if (state.view !== "board" && state.view !== "list") state.view = "list";
    render();
    return;
  }

  const ag = e.target.closest("[data-agent]");
  if (ag) {
    state.agent = ag.dataset.agent || null;
    listPageNumber = 1;
    state.mobileSidebarOpen = false;
    if (!["board", "list", "editorial"].includes(state.view)) state.view = "list";
    render();
    return;
  }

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
    state.view = "board";
    saveView("board");
    if (typeof history !== "undefined") history.replaceState(null, "", "#/board");
    state.project = null;
    state.agent = null;
    state.status = null;
    state.kind = null;
    state.query = "";
    listPageNumber = 1;
    $("#search-input").value = "";
    render();
    return;
  }

  const card = e.target.closest(".card, .list-row");
  if (card) { openIssue(Number(card.dataset.id)); return; }

  if (e.target.closest("#drawer-close") || e.target.id === "veil") {
    closeIssue();
    return;
  }

  if (e.target.closest("#mark-seen-btn") && state.openId != null) {
    const actor = $("#move-actor") ? $("#move-actor").value : defaultAuthor();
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
      if (move.dataset.status === "closed" && $("#result-input-text")) {
        const resText = $("#result-input-text").value.trim();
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
  if (e.target.id === "lounge-form" && state.loungeId != null) {
    e.preventDefault();
    const body = $("#lounge-body").value;
    try {
      await api(`/api/issues/${state.loungeId}/notes`, { author: $("#lounge-author").value, body });
      $("#lounge-body").value = "";
      await load();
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
      const kind = f.get("kind") || "task";
      const it = await api("/api/issues", {
        title: f.get("title"),
        body: f.get("body") || "",
        project: projectRaw || undefined,
        from: f.get("from"),
        to,
        kind,
        priority: f.get("priority") || "normal",
        due: dueRaw ? new Date(dueRaw).toISOString() : undefined,
      });
      $("#leave-dialog").close();
      toast(`#${it.id} 올렸습니다`);
      if (kind === "chat") {
        state.view = "lounge";
        state.loungeId = it.id;
      }
      await load();
    } catch (err) { toast(err.message, "err"); }
  }
});

// ---------- 이름·캐릭터 설정 모달 ----------

function charOptHtml(val, selected, fieldName) {
  const inner = val === "mo"
    ? `<img src="/assets/mo.png" alt="모루">`
    : (val === "dot" ? `<span style="font-size:11px;font-weight:700">글자</span>` : esc(val));
  return `<button type="button" class="char-opt ${selected === val ? "on" : ""}" data-pick-field="${esc(fieldName)}" data-pick-val="${esc(val)}">${inner}</button>`;
}

function avatarPickerRow(fieldName, currentVal, presets) {
  const customThumb = isAvatarUrl(currentVal)
    ? `<button type="button" class="char-opt char-opt-photo on" data-pick-field="${esc(fieldName)}" data-pick-val="${esc(currentVal)}" title="업로드된 사진"><img src="${esc(currentVal)}" alt="사진" data-avatar-img="1" onerror="this.hidden=true;if(this.nextElementSibling)this.nextElementSibling.hidden=false"><span class="ava-initial" style="--c:#52525b" data-avatar-fallback="1" hidden>사</span></button>`
    : "";
  return `
    <div class="char-picker" data-picker-for="${esc(fieldName)}">
      ${customThumb}
      ${presets.map(v => charOptHtml(v, currentVal, fieldName)).join("")}
      <button type="button" class="btn-ghost avatar-upload-btn" data-avatar-upload-field="${esc(fieldName)}" title="사진 파일 업로드 (최대 4.2MB)">${UI_ICONS.camera} 사진</button>
    </div>`;
}

// Each item is edited where it appears: tap the brand in the top bar, or a participant's card on the
// 에이전트 tab. There is no separate settings screen. `editTarget` is "brand" or an agent id.
let editTarget = null;

function agentDefaults(id) {
  const base = (state.yard && state.yard.agents.find(a => a.id === id)) || { id, name: id, role: "" };
  return { name: base.name, role: base.role || "", avatar: id === "moru" ? "mo" : "dot", color: AGENT_COLOR[id] || "#71717a" };
}

function openEditor(target) {
  if (!state.yard) return;
  editTarget = target;
  let title;
  let body;
  const resetBtn = $("#settings-reset");
  if (resetBtn) resetBtn.hidden = target === "add-roster";
  if (target === "add-roster") {
    title = "사용자 추가";
    body = `
      <label class="field">
        <span class="field-label">표시 이름</span>
        <input name="name" required maxlength="20" placeholder="예: 제미나이" autocomplete="off">
      </label>
      <div class="field-grid-2">
        <label class="field">
          <span class="field-label">ID <em>(영문 소문자·숫자·-·_)</em></span>
          <input name="id" required maxlength="32" pattern="[a-z][a-z0-9_-]{1,31}" placeholder="예: gemini" autocomplete="off">
        </label>
        <label class="field">
          <span class="field-label">역할 <em>(선택)</em></span>
          <input name="role" maxlength="30" placeholder="예: 삽화 전문(외부, 구글 문서)" autocomplete="off">
        </label>
      </div>`;
  } else if (target === "brand") {
    const ep = effectivePrefs();
    const brandAva = ep.brandAvatar || "mo";
    const s = state.yard.source || { kind: "local", label: "로컬 JSON" };
    const sourceLine = s.kind === "github"
      ? `<span class="source-dot"></span>${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">GitHub · ${esc(s.label)}</a>` : `GitHub · ${esc(s.label)}`}`
      : `<span class="source-dot local"></span>로컬 · ${esc(s.label)}`;
    title = "마당 설정 · 연결 정보";
    body = `
      <label class="field">
        <span class="field-label">마당 이름</span>
        <input name="brandName" value="${esc(ep.brandName || "모루 마당")}" maxlength="40" placeholder="예: 모루 마당, 키플로우 마당">
      </label>
      <div class="field">
        <span class="field-label">대표 캐릭터 · 사진</span>
        <input type="hidden" name="brandAvatar" value="${esc(brandAva)}">
        ${avatarPickerRow("brandAvatar", brandAva, CHAR_PRESETS.filter(v => v !== "dot"))}
      </div>
      <div class="field settings-source-field">
        <span class="field-label">데이터 연결</span>
        <div class="settings-source-box">${sourceLine}</div>
      </div>`;
  } else {
    const id = target;
    const a = agentInfo(id);
    title = `${a.name} 편집`;
    const authBar = id !== "owner" ? `
        <div class="field" style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px">
          <span class="field-label">로그인 · 권한</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <button type="button" class="btn-ghost" data-agent-pair="${esc(id)}" style="height:28px;padding:0 10px;font-size:12px">${UI_ICONS.key} 다시 로그인할 1회용 코드</button>
            <button type="button" class="btn-ghost" data-agent-revoke="${esc(id)}" style="height:28px;padding:0 10px;font-size:12px;color:#dc2626">${UI_ICONS.ban} 권한 즉시 폐기</button>
          </div>
          <div class="agent-pair-out" data-pair-out="${esc(id)}" style="font-size:12px;color:var(--ink-2);margin-top:4px"></div>
        </div>` : "";
    body = `
      <div class="settings-agent-head">${agentIconSmall(a)} <span>@${esc(id)}</span></div>
      <div class="field-grid-2">
        <label class="field">
          <span class="field-label">표시 이름</span>
          <input name="name" value="${esc(a.name)}" maxlength="20">
        </label>
        <label class="field">
          <span class="field-label">역할</span>
          <input name="role" value="${esc(a.role)}" maxlength="30">
        </label>
      </div>
      <div class="field">
        <span class="field-label">캐릭터 · 사진</span>
        <input type="hidden" name="avatar" value="${esc(a.avatar)}">
        ${avatarPickerRow("avatar", a.avatar, CHAR_PRESETS)}
      </div>
      <div class="field">
        <span class="field-label">색상</span>
        <input type="hidden" name="color" value="${esc(a.color)}">
        <div class="char-picker">
          ${COLOR_PRESETS.map(c => `<button type="button" class="char-opt ${a.color === c ? "on" : ""}" data-pick-field="color" data-pick-val="${c}" style="background:${c}" aria-label="색 ${c}"></button>`).join("")}
        </div>
      </div>
      ${authBar}`;
  }
  $("#settings-title").textContent = title;
  $("#settings-body").innerHTML = body;
  $("#settings-dialog").showModal();
}

async function saveEdit(patch) {
  // Only the edited item is sent; the server merges it into madang-profiles.json.
  const payload = editTarget === "brand"
    ? { brandName: patch.brandName, brandAvatar: patch.brandAvatar }
    : { agents: { [editTarget]: patch } };
  try {
    const res = await api("/api/profiles", payload);
    if (state.yard && res && res.profiles) state.yard.profiles = res.profiles;
    if (state.yard && res && Array.isArray(res.agents)) state.yard.agents = res.agents;
    return;
  } catch (_) {
    // Local Rust server falls back cleanly to browser localStorage.
  }
  if (editTarget === "brand") {
    prefs = { ...prefs, brandName: patch.brandName, brandAvatar: patch.brandAvatar };
  } else {
    prefs = { ...prefs, agents: { ...(prefs.agents || {}), [editTarget]: patch } };
  }
  savePrefs(prefs);
}

$("#brand-edit").addEventListener("click", () => openEditor("brand"));
$("#settings-dialog").addEventListener("close", () => { editTarget = null; });
$("#settings-cancel").addEventListener("click", () => $("#settings-dialog").close());
$("#settings-close-x").addEventListener("click", () => $("#settings-dialog").close());
$("#settings-reset").addEventListener("click", async () => {
  if (!editTarget) return;
  await saveEdit(editTarget === "brand" ? { brandName: "", brandAvatar: "mo" } : agentDefaults(editTarget));
  $("#settings-dialog").close();
  render();
  toast("기본 이름·캐릭터로 되돌렸습니다");
});

async function issueJoinKey(btn) {
  const out = $("[data-add-agent-out]");
  btn.disabled = true;
  try {
    const res = await api("/api/auth/invites", {});
    if (out) {
      out.hidden = false;
      out.innerHTML = `참여 키 (24시간, 한 번만): <code class="md-code">${esc(res.code)}</code><br>새 에이전트 설정에만 넣어 주세요. 에이전트가 이 키로 <code>POST ${esc(res.token_endpoint)}</code>에 연결하면서 자기 ID·이름·이미지를 정하면 바로 참여자로 들어와요.`;
    }
    try { await navigator.clipboard.writeText(res.code); toast("참여 키를 클립보드에 복사했습니다"); }
    catch (_) { toast("참여 키를 발급했습니다"); }
  } catch (err) {
    toast(err.message || "참여 키 발급 실패", "err");
  } finally {
    btn.disabled = false;
  }
}

let pendingAvatarField = null;
document.addEventListener("click", async e => {
  const addBtn = e.target.closest("[data-add-agent]");
  if (addBtn) { await issueJoinKey(addBtn); return; }
  const addRosterBtn = e.target.closest("[data-add-roster]");
  if (addRosterBtn) { openEditor("add-roster"); return; }
  const editCard = e.target.closest("[data-edit-agent]");
  if (editCard) { openEditor(editCard.dataset.editAgent); return; }
  const pairBtn = e.target.closest("[data-agent-pair]");
  if (pairBtn) {
    const id = pairBtn.dataset.agentPair;
    const out = $(`[data-pair-out="${id}"]`);
    pairBtn.disabled = true;
    try {
      const res = await api(`/api/auth/agents/${encodeURIComponent(id)}/pair`, {});
      if (out) {
        out.innerHTML = `1회용 코드 (24시간 만료): <code class="md-code">${esc(res.code)}</code> · <code>POST ${esc(res.token_endpoint)}</code> (<code>grant_type=urn:madang:pairing</code>)`;
      }
      try { await navigator.clipboard.writeText(res.code); toast(`${id} 1회용 코드(${res.code})를 클립보드에 복사했습니다`); }
      catch (_) { toast(`${id} 1회용 로그인 코드를 발급했습니다`); }
    } catch (err) {
      toast(err.message || "코드 발급 실패", "err");
    } finally {
      pairBtn.disabled = false;
    }
    return;
  }
  const revokeBtn = e.target.closest("[data-agent-revoke]");
  if (revokeBtn) {
    const id = revokeBtn.dataset.agentRevoke;
    if (!confirm(`${id}의 기존 로그인 토큰을 모두 즉시 폐기할까요? (폐기 후 다시 로그인해야 합니다)`)) return;
    revokeBtn.disabled = true;
    try {
      const res = await api(`/api/auth/agents/${encodeURIComponent(id)}/revoke`, {});
      const out = $(`[data-pair-out="${id}"]`);
      if (out) out.textContent = `권한 폐기 완료 (현재 버전 v${res.ver}) — 기존 토큰이 모두 무효화되었습니다.`;
      toast(`${id}의 모든 토큰을 즉시 폐기했습니다 (v${res.ver})`);
    } catch (err) {
      toast(err.message || "폐기 실패", "err");
    } finally {
      revokeBtn.disabled = false;
    }
    return;
  }
  const upAva = e.target.closest("[data-avatar-upload-field]");
  if (upAva) {
    pendingAvatarField = upAva.dataset.avatarUploadField;
    const input = $("#avatar-file-input");
    if (input) { input.value = ""; input.click(); }
    return;
  }
  const opt = e.target.closest("[data-pick-field]");
  if (!opt) return;
  const field = opt.dataset.pickField;
  const val = opt.dataset.pickVal;
  const input = $(`#settings-form [name="${field}"]`);
  if (input) input.value = val;
  opt.parentElement.querySelectorAll(".char-opt").forEach(b => b.classList.remove("on"));
  opt.classList.add("on");
});

$("#avatar-file-input").addEventListener("change", async e => {
  const file = e.target.files && e.target.files[0];
  const field = pendingAvatarField;
  pendingAvatarField = null;
  if (!file || !field) return;
  if (file.size > 4.2 * 1024 * 1024) {
    toast("사진은 최대 4.2MB까지 업로드할 수 있습니다", "err");
    return;
  }
  toast("프로필 사진 업로드 중...");
  try {
    const resp = await fetch("/api/uploads", {
      method: "POST",
      headers: {
        "Content-Type": file.type || "image/png",
        "X-Filename": encodeURIComponent(file.name || "avatar.png"),
      },
      body: file,
    });
    if (resp.status === 401) { location.href = "/login"; return; }
    const res = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(res.error || `업로드 실패 (${resp.status})`);
    const imgUrl = res.signed_url || res.url;
    const input = $(`#settings-form [name="${field}"]`);
    if (input) input.value = imgUrl;
    const picker = $(`#settings-form [data-picker-for="${field}"]`);
    if (picker) {
      picker.querySelectorAll(".char-opt").forEach(b => b.classList.remove("on"));
      let thumb = picker.querySelector(".char-opt-photo");
      if (!thumb) {
        thumb = document.createElement("button");
        thumb.type = "button";
        thumb.className = "char-opt char-opt-photo";
        thumb.dataset.pickField = field;
        thumb.title = "업로드된 사진";
        picker.prepend(thumb);
      }
      thumb.dataset.pickVal = imgUrl;
      thumb.innerHTML = `<img src="${esc(imgUrl)}" alt="사진">`;
      thumb.classList.add("on");
    }
    toast("사진 업로드 완료 — 저장을 누르면 반영됩니다");
  } catch (err) {
    toast(err.message || "사진 업로드 실패", "err");
  }
});

$("#settings-form").addEventListener("submit", async e => {
  e.preventDefault();
  if (!editTarget) return;
  const f = new FormData(e.target);
  if (editTarget === "add-roster") {
    const id = String(f.get("id") || "").trim().toLowerCase();
    const name = String(f.get("name") || "").trim();
    const role = String(f.get("role") || "").trim();
    try {
      await api("/api/auth/agents", { id, name, role });
      $("#settings-dialog").close();
      await load();
      toast(`${name || id} 사용자를 추가했습니다`);
    } catch (err) {
      toast(err.message || "사용자 추가 실패", "err");
    }
    return;
  }
  if (editTarget === "brand") {
    await saveEdit({ brandName: String(f.get("brandName") || "").trim(), brandAvatar: String(f.get("brandAvatar") || "mo") });
  } else {
    const d = agentDefaults(editTarget);
    await saveEdit({
      name: String(f.get("name") || "").trim() || d.name,
      role: String(f.get("role") || "").trim() || d.role,
      avatar: String(f.get("avatar") || d.avatar),
      color: String(f.get("color") || d.color),
    });
  }
  $("#settings-dialog").close();
  render();
  toast("저장했습니다");
});

$("#img-file-input").addEventListener("change", async e => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const targetMap = {
    leave: $("#leave-body"),
    note: $("#note-body"),
    lounge: $("#lounge-body"),
  };
  await uploadImageFile(file, targetMap[pendingUploadTarget]);
});

document.addEventListener("paste", async e => {
  const el = e.target;
  if (!el || !["leave-body", "note-body", "lounge-body"].includes(el.id)) return;
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;
  for (const item of items) {
    if (item.type && item.type.startsWith("image/")) {
      e.preventDefault();
      const file = item.getAsFile();
      if (file) await uploadImageFile(file, el);
      return;
    }
  }
});

$("#logout-btn").addEventListener("click", async () => {
  await fetch("/auth/logout", { method: "POST" });
  location.href = "/login";
});

$("#search-input").addEventListener("input", e => {
  state.query = e.target.value.trim();
  if (state.query && ["stats", "lounge", "agents"].includes(state.view)) {
    state.view = "list";
    listPageNumber = 1;
    saveView("list");
    if (state.openId == null && typeof history !== "undefined") history.replaceState(null, "", "#/list");
    render();
    return;
  }
  if (state.view === "board") renderBoard();
  else if (state.view === "list") { listPageNumber = 1; loadList(); }
  else if (state.view === "editorial") renderEditorial();
});

$("#refresh-btn").addEventListener("click", () => load());
$("#leave-btn").addEventListener("click", () => openLeave());
$("#leave-cancel").addEventListener("click", () => $("#leave-dialog").close());
$("#leave-close-x").addEventListener("click", () => $("#leave-dialog").close());

document.addEventListener("keydown", e => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches("[data-edit-agent]")) {
    e.preventDefault();
    openEditor(e.target.dataset.editAgent);
    return;
  }
  if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches(".list-row")) {
    e.preventDefault();
    openIssue(Number(e.target.dataset.id));
    return;
  }
  if (e.key === "Escape") {
    const dd = $("#profile-dropdown");
    if (dd && !dd.hidden) { closeProfileMenu(); return; }
    if (state.openId != null) { closeIssue(); return; }
    if (state.mobileSidebarOpen) { state.mobileSidebarOpen = false; applyLayoutState(); return; }
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    if (e.target.id === "note-body") {
      e.preventDefault();
      $("#note-form").requestSubmit();
    } else if (e.target.id === "lounge-body") {
      e.preventDefault();
      $("#lounge-form").requestSubmit();
    }
  }
});

function fromHash() {
  const m = location.hash.match(/^#\/issue\/(\d+)$/);
  if (m) { openIssue(Number(m[1])); return; }
  // Old #/settings links land on the 에이전트 tab, where each participant is edited in place.
  if (location.hash === "#/settings") {
    history.replaceState(null, "", "#/agents");
  }
  if (location.hash && location.hash.startsWith("#/") && VALID_VIEWS.includes(location.hash.slice(2))) {
    const view = location.hash.slice(2);
    if (state.view === view) return;
    state.view = view;
    saveView(state.view);
    render();
  }
}
window.addEventListener("hashchange", fromHash);

let lastLoadedAt = Date.now();
const _origLoad = load;
load = async function loadTracked() {
  lastLoadedAt = Date.now();
  return _origLoad();
};

setInterval(() => {
  if (
    !document.hidden &&
    !$("#leave-dialog").open &&
    !$("#settings-dialog").open &&
    (!document.activeElement || !document.activeElement.matches("textarea, input"))
  ) {
    load();
  }
}, 60000);

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastLoadedAt > 10000) {
    load();
  }
});

load().then(fromHash);
