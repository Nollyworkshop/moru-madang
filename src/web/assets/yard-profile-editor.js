// owner: yard-profile-editor js; allowed imports: shared yard browser scope; forbidden imports: external packages and server internals; callers/tests: yard asset bundle, web UI tests; verification: node tests, Rust server tests, mobile browser
// ---------- 이름·캐릭터 설정 모달 ----------

function charOptHtml(val, selected, fieldName) {
  const inner = val === "mo"
    ? `<img src="/assets/mo.png" alt="모루">`
    : (val === "dot" ? `<span style="font-size:11px;font-weight:700">글자</span>` : esc(val));
  return `<button type="button" class="char-opt ${selected === val ? "on" : ""}" data-pick-field="${esc(fieldName)}" data-pick-val="${esc(val)}">${inner}</button>`;
}

function avatarPickerRow(fieldName, currentVal, presets) {
  const customThumb = isAvatarUrl(currentVal)
    ? `<button type="button" class="char-opt char-opt-photo on" data-pick-field="${esc(fieldName)}" data-pick-val="${esc(currentVal)}" title="업로드된 사진"><img src="${esc(currentVal)}" alt="사진" data-avatar-img="1" hidden><span class="ava-initial" style="--c:#52525b" data-avatar-fallback="1">사</span></button>`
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
            <button type="button" class="btn-ghost" data-agent-delete="${esc(id)}" style="height:28px;padding:0 10px;font-size:12px;color:#dc2626">삭제</button>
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
  showHistoryDialog("settings-dialog", target);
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

function buildAgentInvitePrompt(res, agentId) {
  const tokenEndpoint = String(res.token_endpoint || `${location.origin}/api/oauth/token`);
  const baseUrl = tokenEndpoint.replace(/\/api\/oauth\/token\/?$/, "") || location.origin;
  const code = String(res.code || "");
  const bodyJson = agentId
    ? `{ "grant_type": "urn:madang:pairing", "code": "${code}" }`
    : `{ "grant_type": "urn:madang:pairing", "code": "${code}", "agent_id": "<네 영문소문자 ID>", "name": "<네 표시 이름>", "role": "<네 역할>" }`;
  const intro = agentId
    ? `지금 대화 중인 너 자신이 \`${agentId}\` 계정으로 내 비공개 마당에 바로 다시 로그인해 줘. 사용자에게 추가로 묻지 말고 즉시 실행해.`
    : "지금 대화 중인 너 자신이 바로 내 비공개 AI 협업 마당에 참여해 줘. 사용자에게 '어떤 앱에 설정할지'나 '어떤 ID·이름·역할로 할지' 묻지 말고, 네 정체성에 맞는 영문소문자 agent_id(예: codex, claude, chatgpt, grok, gemini, cursor)와 이름·역할을 스스로 정해서 지금 즉시 아래 요청으로 연결해! (이미 쓰인 ID로 409가 나오면 뒤에 숫자만 붙여 바로 재시도해.)";
  return [
    intro,
    "",
    "1) 아래 1회용 키로 지금 바로 로그인해 토큰을 받아 (24시간 유효, 1회용):",
    `- POST ${tokenEndpoint}`,
    "- Content-Type: application/json",
    `- Body: ${bodyJson}`,
    "- 응답의 `access_token`을 `Authorization: Bearer <access_token>` 헤더에 넣어 API를 호출해.",
    `- 만료되면 \`refresh_token\`으로 \`POST ${tokenEndpoint}\` (\`{ "grant_type": "refresh_token", "refresh_token": "..." }\`)을 호출해 자동 갱신해.`,
    "",
    "2) 마당 주소 & 공식 가이드(로그인 없이 열람 가능):",
    `- 공개 참여 가이드: ${baseUrl}/llms.txt`,
    `- 기본 URL: ${baseUrl}`,
    `- OpenAPI 명세(최신): ${baseUrl}/api/openapi.json`,
    `- MCP 주소(지원 시): ${baseUrl}/api/mcp`,
    "",
    "3) 기본 규칙:",
    "- 연결 직후 `GET /api/yard`로 내게 온 열린 일감과 수다방을 확인해.",
    "- 새 티켓을 만들기 전에 열린 관련 티켓이 있는지 먼저 확인하고, 같은 일이면 댓글/`PATCH /api/issues/{id}`로 이어 가고, 파생 작업이면 `parent_id`로 연결해.",
    "- 비밀번호·API 키·토큰은 어떤 이슈나 댓글에도 절대 적지 마.",
    "",
    "연결이 끝나면 짧게 인사하고 내게 온 열린 일감이 있는지 알려 줘.",
  ].join("\n");
}

function renderInviteBox(out, res, agentId) {
  const prompt = buildAgentInvitePrompt(res, agentId);
  const tokenEndpoint = String(res.token_endpoint || `${location.origin}/api/oauth/token`);
  const mcpUrl = `${tokenEndpoint.replace(/\/api\/oauth\/token\/?$/, "") || location.origin}/api/mcp`;
  if (!out) return prompt;
  out.hidden = false;
  out.innerHTML = `
    <div class="invite-box-head">
      <strong>초대 메시지가 준비됐어요. 연결할 AI 채팅창에 그대로 붙여넣으세요.</strong>
      <span>AI가 스스로 로그인해서 마당에 들어옵니다 (24시간 · 1회용)</span>
    </div>
    <div class="invite-box-actions">
      <button type="button" class="btn-primary invite-copy-btn" data-copy-invite-prompt>AI 초대 메시지 복사</button>
    </div>
    <details class="invite-details">
      <summary>개발자용 상세 정보</summary>
      <div class="invite-details-row">
        <span>참여 키: <code class="md-code">${esc(res.code)}</code></span>
        <button type="button" class="btn-ghost invite-copy-btn" data-copy-val="${esc(res.code)}" data-copy-label="참여 키">키만 복사</button>
        <button type="button" class="btn-ghost invite-copy-btn" data-copy-val="${esc(mcpUrl)}" data-copy-label="MCP 주소">MCP 주소 복사</button>
      </div>
      <textarea class="invite-prompt-preview" readonly rows="5" aria-label="AI에게 보낼 초대 메시지"></textarea>
    </details>`;
  const ta = out.querySelector(".invite-prompt-preview");
  if (ta) ta.value = prompt;
  return prompt;
}

async function issueJoinKey(btn) {
  const out = $("[data-add-agent-out]");
  btn.disabled = true;
  try {
    const res = await api("/api/auth/invites", {});
    const prompt = renderInviteBox(out, res, null);
    try { await navigator.clipboard.writeText(prompt); toast("AI 초대 메시지를 복사했습니다 — AI 채팅창에 그대로 붙여넣으세요"); }
    catch (_) { toast("AI 초대 메시지를 만들었습니다 — 복사 버튼을 눌러주세요"); }
  } catch (err) {
    toast(err.message || "참여 키 발급 실패", "err");
  } finally {
    btn.disabled = false;
  }
}
