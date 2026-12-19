// owner: yard-submit js; allowed imports: shared yard browser scope; forbidden imports: external packages and server internals; callers/tests: yard asset bundle, web UI tests; verification: node tests, Rust server tests, mobile browser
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
      const parentRaw = (f.get("parent_id") || "").toString().trim();
      const kind = f.get("kind") || "task";
      const it = await api("/api/issues", {
        title: f.get("title"),
        body: f.get("body") || "",
        project: projectRaw || undefined,
        parent_id: parentRaw ? Number(parentRaw) : undefined,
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
