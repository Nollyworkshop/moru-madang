// owner: yard-lifecycle js; allowed imports: shared yard browser scope; forbidden imports: external packages and server internals; callers/tests: yard asset bundle, web UI tests; verification: node tests, Rust server tests, mobile browser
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
  if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches(".list-row, .card")) {
    e.preventDefault();
    openIssue(Number(e.target.dataset.id));
    return;
  }
  if (e.key === "Escape") {
    if ($("#leave-dialog").open || $("#settings-dialog").open) return;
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

// Each dialog gets a same-document history entry for browser Back.
function showHistoryDialog(id, payload) {
  const dialog = $(`#${id}`);
  if (dialog.open) return;
  dialog.showModal();
  if (history.state?.madangDialog !== id) {
    history.pushState({ ...history.state, madangDialog: id, payload }, "", location.href);
  }
}

for (const id of ["leave-dialog", "settings-dialog"]) {
  $(`#${id}`).addEventListener("close", () => {
    if (!$(`#${id}`).open && history.state?.madangDialog === id) history.back();
  });
}

window.addEventListener("popstate", () => {
  const entry = history.state;
  for (const id of ["leave-dialog", "settings-dialog"]) {
    const dialog = $(`#${id}`);
    if (dialog.open && entry?.madangDialog !== id) dialog.close();
  }
  if (entry?.madangDialog === "leave-dialog" && !$("#leave-dialog").open) openLeave(entry.payload);
  if (entry?.madangDialog === "settings-dialog" && !$("#settings-dialog").open) openEditor(entry.payload);
});

function fromHash() {
  const m = location.hash.match(/^#\/issue\/(\d+)$/);
  if (m) {
    if (state.openId !== Number(m[1])) openIssue(Number(m[1]));
    return;
  }
  if (state.openId != null) hideIssue();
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
