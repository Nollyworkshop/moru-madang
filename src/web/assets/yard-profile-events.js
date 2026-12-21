// owner: yard-profile-events js; allowed imports: shared yard browser scope; forbidden imports: external packages and server internals; callers/tests: yard asset bundle, web UI tests; verification: node tests, Rust server tests, mobile browser
let pendingAvatarField = null;
document.addEventListener("click", async e => {
  const addBtn = e.target.closest("[data-add-agent]");
  if (addBtn) { await issueJoinKey(addBtn); return; }
  const addRosterBtn = e.target.closest("[data-add-roster]");
  if (addRosterBtn) { openEditor("add-roster"); return; }
  const editCard = e.target.closest("[data-edit-agent]");
  if (editCard) { openEditor(editCard.dataset.editAgent); return; }
  const copyPromptBtn = e.target.closest("[data-copy-invite-prompt]");
  if (copyPromptBtn) {
    const ta = copyPromptBtn.closest(".agent-pair-out")?.querySelector(".invite-prompt-preview");
    if (ta && ta.value) {
      try { await navigator.clipboard.writeText(ta.value); toast("AI 초대 메시지를 복사했습니다 — AI 채팅창에 그대로 붙여넣으세요"); }
      catch (_) { ta.select(); toast("복사에 실패해 메시지를 선택했습니다 (Cmd/Ctrl+C)"); }
    }
    return;
  }
  const copyValBtn = e.target.closest("[data-copy-val]");
  if (copyValBtn) {
    const val = copyValBtn.dataset.copyVal || "";
    const label = copyValBtn.dataset.copyLabel || "내용";
    try { await navigator.clipboard.writeText(val); toast(`${label}를 복사했습니다`); }
    catch (_) { toast(`${label} 복사에 실패했습니다`, "err"); }
    return;
  }
  const pairBtn = e.target.closest("[data-agent-pair]");
  if (pairBtn) {
    const id = pairBtn.dataset.agentPair;
    const out = $(`[data-pair-out="${id}"]`);
    pairBtn.disabled = true;
    try {
      const res = await api(`/api/auth/agents/${encodeURIComponent(id)}/pair`, {});
      const prompt = renderInviteBox(out, res, id);
      try { await navigator.clipboard.writeText(prompt); toast(`${id} 재연결용 AI 초대 메시지를 복사했습니다`); }
      catch (_) { toast(`${id} 재연결용 초대 메시지를 만들었습니다`); }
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
  const deleteBtn = e.target.closest("[data-agent-delete]");
  if (deleteBtn) {
    const id = deleteBtn.dataset.agentDelete;
    if (!confirm(`${id} 참여자를 목록에서 삭제하고 권한도 즉시 폐기할까요? (기존에 남긴 글·댓글 기록은 유지됩니다)`)) return;
    deleteBtn.disabled = true;
    try {
      const resp = await fetch(`/api/auth/agents/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (resp.status === 401) { location.href = "/login"; return; }
      const res = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(res.error || `삭제 실패 (${resp.status})`);
      $("#settings-dialog").close();
      await load();
      toast(`${id} 참여자를 삭제했습니다`);
    } catch (err) {
      toast(err.message || "삭제 실패", "err");
    } finally {
      deleteBtn.disabled = false;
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
