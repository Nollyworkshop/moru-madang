// owner: yard-profiles js; allowed imports: shared yard browser scope; forbidden imports: external packages and server internals; callers/tests: yard asset bundle, web UI tests; verification: node tests, Rust server tests, mobile browser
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
  return `<span class="ava-img-wrap"><img class="${imgClass}"${styleAttr} src="${esc(src)}" alt="${esc(alt)}" data-avatar-img="1" hidden><span class="${fallbackClass}" style="--c:${color}" data-avatar-fallback="1">${esc(initial)}</span></span>`;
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

function revealLoadedAvatar(img) {
  if (!img || img.dataset?.avatarImg !== "1" || !img.complete || !img.naturalWidth) return;
  img.hidden = false;
  const fallback = img.nextElementSibling;
  if (fallback?.dataset?.avatarFallback === "1") fallback.hidden = true;
  const circle = img.closest?.(".ava-circle");
  if (circle) circle.classList.add("is-moru");
}

function sweepBrokenAvatars() {
  if (typeof document === "undefined" || !document.querySelectorAll) return;
  document.querySelectorAll('img[data-avatar-img="1"]').forEach(img => {
    if (img.complete && img.naturalWidth === 0) revealBrokenAvatar(img);
    else revealLoadedAvatar(img);
  });
}

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("load", e => revealLoadedAvatar(e.target), true);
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

function agentAvatar(a, circle = false) {
  const initial = Array.from((a.name || "?").trim() || "?")[0];
  const color = /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : AGENT_COLOR[a.id] || "#71717a";
  const src = a.avatar === "mo" ? "/assets/mo.png" : isAvatarUrl(a.avatar) ? a.avatar : null;
  const title = `title="${esc(a.name)} · ${esc(a.role || "")}"`;
  if (circle) {
    const content = src
      ? `<img style="object-fit:cover" src="${esc(src)}" alt="${esc(a.name)}" data-avatar-img="1" hidden><span class="ava-circle-fallback" data-avatar-fallback="1">${esc(initial)}</span>`
      : esc(initial);
    return `<span class="ava-circle" style="--c:${color}" ${title}>${content}</span>`;
  }
  if (src) return avatarImgFallback(src, a.name, initial, color, "ava-mo", "ava-initial");
  return `<span class="ava-initial" style="--c:${color}">${esc(initial)}</span>`;
}

function agentIconSmall(a) {
  return agentAvatar(a);
}

function agentPill(id, extraClass = "") {
  if (id === "all") return `<span class="ava ${extraClass}">모두</span>`;
  const a = agentInfo(id);
  return `<span class="ava ${extraClass}" title="${esc(a.name)} · ${esc(a.role)}">${agentIconSmall(a)}${esc(a.name)}</span>`;
}

function agentCircle(id) {
  return agentAvatar(agentInfo(id), true);
}

function recipientsHtml(issue) {
  if (!issue.to || !issue.to.length) return `<span class="ava">미지정</span>`;
  if (issue.to.includes("all")) return `<span class="ava">모두</span>`;
  return issue.to.map(t => agentPill(t)).join("");
}
