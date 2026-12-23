//! 마당을 웹으로 보여 주는 작은 HTTP 서버 (axum).
//!
//! - `GET /`                       마당 화면 (한 장짜리 HTML + CSS + JS)
//! - `GET /api/yard`               참여자, 단계, 모든 일감
//! - `GET /api/issues?status=blocked` 상태별 일감 목록
//! - `GET /api/issues/{id}`        일감 하나와 쪽지
//! - `POST /api/issues`            일감 맡기기 `{title, body, from, to: [], kind?, priority?, due?}`
//! - `POST /api/issues/{id}/notes` 쪽지 붙이기 `{author, body}`
//! - `POST /api/issues/{id}/status` 상태 바꾸기 `{status, actor?, resume?, result?}` (전이 규칙은 `Status::can_transition_to`)
//! - `POST /api/issues/{id}/claim` 담당 넘기기/내려놓기 `{claimed_by: 참여자|null, actor?}` (지금 담당자·owner)
//! - `POST /api/issues/{id}/seen`  읽음 표시 `{agent}`
//! - `POST /api/issues/{id}/result` 결과 남기기 `{result}`
//!
//! 인증은 없다. 기본으로 127.0.0.1에만 열고, 밖으로 공개하지 않는다.
//! 거두기/취소는 맡긴 쪽 또는 `owner`만 할 수 있어서, 상태 바꾸기 요청에는
//! `actor`를 함께 보낸다.

pub mod auth;

use crate::area::Area;
use crate::hierarchy::IssuePatch;
use crate::model::{Agent, Issue, Kind, NewIssue, Priority, Status};
use crate::store::{ListFilter, Store, StoreError};
use auth::{AuthConfig, AuthManager};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};

const INDEX_HTML: &str = include_str!("assets/index.html");
const YARD_CSS: &str = concat!(
    include_str!("assets/yard.css"),
    include_str!("assets/yard-board.css"),
    include_str!("assets/yard-card.css"),
    include_str!("assets/yard-drawer.css"),
    include_str!("assets/yard-actions.css"),
    include_str!("assets/yard-modal.css"),
    include_str!("assets/yard-community.css"),
    include_str!("assets/yard-lounge-tail.css"),
    include_str!("assets/yard-responsive.css"),
    include_str!("assets/yard-shell.css"),
    include_str!("assets/yard-sidebar.css"),
    include_str!("assets/yard-list.css"),
    include_str!("assets/yard-hierarchy.css"),
    include_str!("assets/yard-statistics.css"),
    include_str!("assets/yard-mobile.css")
);
const YARD_JS: &str = concat!(
    include_str!("assets/yard.js"),
    include_str!("assets/yard-rich-text.js"),
    include_str!("assets/yard-profiles.js"),
    include_str!("assets/yard-data.js"),
    include_str!("assets/yard-hierarchy.js"),
    include_str!("assets/yard-navigation.js"),
    include_str!("assets/yard-statistics.js"),
    include_str!("assets/yard-board.js"),
    include_str!("assets/yard-community.js"),
    include_str!("assets/yard-dialogs.js"),
    include_str!("assets/yard-issue-events.js"),
    include_str!("assets/yard-submit.js"),
    include_str!("assets/yard-profile-editor.js"),
    include_str!("assets/yard-profile-events.js"),
    include_str!("assets/yard-lifecycle.js")
);
const MO_PNG: &[u8] = include_bytes!("assets/mo.png");
/// 모루(모루대) 모양 미니멀 아이콘
const FAVICON_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0a0a0b"/><path d="M6 12h20c0 3-3 5-8 5h-1v3h4v3H11v-3h4v-3h-2c-4 0-7-2-7-5z" fill="#ffffff"/></svg>"##;

/// 서버가 연결된 저장소 정보 (화면에 표시용).
#[derive(Debug, Clone, Serialize)]
pub struct SourceInfo {
    pub kind: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

impl Default for SourceInfo {
    fn default() -> Self {
        Self {
            kind: "local".into(),
            label: "로컬 JSON".into(),
            url: None,
        }
    }
}

/// 서버가 함께 쓰는 저장소. 한 프로세스 안의 쓰기는 이 잠금으로 줄을 세운다.
pub type SharedStore = Arc<Mutex<Box<dyn Store + Send>>>;

#[derive(Clone)]
struct AppState {
    store: SharedStore,
    source: SourceInfo,
    auth: AuthManager,
    local_dev: bool,
}

pub fn shared(store: impl Store + Send + 'static) -> SharedStore {
    Arc::new(Mutex::new(Box::new(store)))
}

/// 마당 화면과 API를 담은 라우터 (기본 로컬 소스 표시, API 인증 필요).
pub fn router(store: SharedStore) -> Router {
    router_with_options(store, SourceInfo::default(), AuthConfig::default())
}

/// 저장소 출처 정보를 함께 표시하는 라우터 (API 인증 필요).
pub fn router_with_source(store: SharedStore, source: SourceInfo) -> Router {
    router_with_options(store, source, AuthConfig::default())
}

/// 저장소 출처 + 외부 접속 잠금(GitHub OAuth / 패스코드) 설정을 함께 받는 라우터.
pub fn router_with_options(store: SharedStore, source: SourceInfo, auth: AuthConfig) -> Router {
    let state = AppState {
        store,
        source,
        local_dev: auth.local_dev,
        auth: AuthManager::new(auth),
    };
    Router::new()
        .route("/", get(index))
        .route("/login", get(login_page))
        .route("/auth/login", post(auth_login))
        .route("/auth/logout", post(auth_logout))
        .route("/auth/github", get(auth_github))
        .route("/auth/github/callback", get(auth_github_callback))
        .route("/assets/yard.css", get(css))
        .route("/assets/yard.js", get(js))
        .route("/assets/mo.png", get(mo_png))
        .route("/favicon.svg", get(favicon))
        .route("/api/yard", get(yard))
        .route("/api/issues", get(list_by_status).post(create_issue))
        .route("/api/issues/{id}", get(get_issue).patch(update_issue))
        .route("/api/issues/{id}/notes", post(add_note))
        .route("/api/issues/{id}/status", post(set_status))
        .route("/api/issues/{id}/claim", post(set_claim))
        .route("/api/issues/{id}/seen", post(mark_seen))
        .route("/api/issues/{id}/result", post(set_result))
        .with_state(state)
}

// ---------- 화면에 보낼 모양 ----------

#[derive(Serialize)]
pub struct AgentView {
    pub id: &'static str,
    pub name: String,
    pub role: String,
}

pub fn agent_view(a: Agent) -> AgentView {
    let (name, role) = a.display();
    AgentView { id: a.as_str(), name, role }
}

#[derive(Serialize)]
pub struct StageView {
    pub status: &'static str,
    pub forge_name: &'static str,
    pub place: &'static str,
    pub desc: &'static str,
}

pub fn stage_view(s: Status) -> StageView {
    let (place, desc) = match s {
        Status::Open => ("마당 선반", "놓여 있고 아직 아무도 집지 않은 일감"),
        Status::Blocked => ("보류", "재개할 때까지 대기 중"),
        Status::InProgress => ("화덕", "받는 쪽이 불에 올려 두드리는 중"),
        Status::Closed => ("거둔 자리", "끝나서 거둬 간 일감"),
        Status::Cancelled => ("버린 자리", "그만두기로 해서 치운 일감"),
    };
    StageView { status: s.as_str(), forge_name: s.forge_name(), place, desc }
}

#[derive(Serialize)]
pub struct NextStep {
    pub status: &'static str,
    pub forge_name: &'static str,
    /// 버튼에 쓰는 마당 말
    pub action: &'static str,
}

fn action_name(from: Status, to: Status) -> &'static str {
    match to {
        Status::Blocked => "보류하기",
        Status::InProgress if from == Status::Blocked => "재개하기",
        Status::InProgress => "화덕에 올리기",
        Status::Closed => "거두기",
        Status::Cancelled => "치우기",
        Status::Open if from == Status::Closed || from == Status::Cancelled => "다시 마당에 놓기",
        Status::Open => "선반에 도로 놓기",
    }
}

#[derive(Serialize)]
pub struct IssueView {
    pub version: String,
    pub unverified: bool,
    #[serde(flatten)]
    pub issue: Issue,
    /// 올라가는 화면 탭
    pub area: Area,
    pub forge_name: &'static str,
    pub labels: Vec<String>,
    /// 지금 상태에서 갈 수 있는 상태들
    pub next: Vec<NextStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ancestors: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<serde_json::Value>>,
}

pub fn issue_view(issue: Issue) -> IssueView {
    let next = Status::ALL
        .into_iter()
        .filter(|s| issue.status.can_transition_to(*s))
        .map(|s| NextStep {
            status: s.as_str(),
            forge_name: s.forge_name(),
            action: action_name(issue.status, s),
        })
        .collect();
    use std::hash::{Hash,Hasher};
    let mut h=std::collections::hash_map::DefaultHasher::new();
    serde_json::to_vec(&issue).unwrap_or_default().hash(&mut h);
    IssueView {
        version:format!("{:x}",h.finish()),
        unverified: issue.kind==Kind::Task && issue.status==Status::Closed && issue.metadata.get("structured_result").is_none_or(|v|v["evidence"]["verdict"]!="passed"),
        area: issue.area(),
        forge_name: issue.status.forge_name(),
        labels: issue.labels(),
        next,
        ancestors: None,
        children: None,
        issue,
    }
}

fn issue_view_with_hierarchy(issue: Issue, all: &[Issue]) -> IssueView {
    let by_id: std::collections::HashMap<u64, &Issue> = all.iter().map(|i| (i.id, i)).collect();
    let mut ancestors = Vec::new();
    let mut seen = std::collections::HashSet::from([issue.id]);
    let mut cur = issue.parent_id;
    while let Some(pid) = cur {
        if !seen.insert(pid) || ancestors.len() > IssuePatch::MAX_DEPTH {
            break;
        }
        let Some(p) = by_id.get(&pid) else { break };
        ancestors.push(serde_json::json!({
            "id": p.id, "title": p.title, "status": p.status, "kind": p.kind
        }));
        cur = p.parent_id;
    }
    ancestors.reverse();
    let mut child_refs: Vec<&Issue> = all.iter().filter(|i| i.parent_id == Some(issue.id)).collect();
    child_refs.sort_by_key(|c| c.id);
    let children = child_refs
        .into_iter()
        .map(|i| serde_json::json!({
            "id": i.id, "title": i.title, "status": i.status, "kind": i.kind,
            "claimed_by": i.claimed_by, "parent_id": i.parent_id
        }))
        .collect();
    let mut view = issue_view(issue);
    view.ancestors = Some(ancestors);
    view.children = Some(children);
    view
}

#[derive(Serialize)]
pub struct KindView {
    pub id: &'static str,
    pub label: &'static str,
}

pub fn kind_view(k: Kind) -> KindView {
    KindView {
        id: k.as_str(),
        label: k.label_ko(),
    }
}

#[derive(Serialize)]
pub struct AuthStatusView {
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
}

#[derive(Serialize)]
pub struct YardView {
    pub source: SourceInfo,
    pub auth: AuthStatusView,
    pub agents: Vec<AgentView>,
    pub kinds: Vec<KindView>,
    pub projects: Vec<String>,
    pub stages: Vec<StageView>,
    pub issues: Vec<IssueView>,
}

// ---------- 오류 ----------

pub struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        #[derive(Serialize)]
        struct Body {
            error: String,
        }
        (self.0, Json(Body { error: self.1 })).into_response()
    }
}

impl From<StoreError> for ApiError {
    fn from(e: StoreError) -> Self {
        let code = match &e {
            StoreError::NotFound(_) => StatusCode::NOT_FOUND,
            StoreError::Invalid(_) => StatusCode::BAD_REQUEST,
            StoreError::InvalidTransition { .. } | StoreError::Conflict(_) => StatusCode::CONFLICT,
            StoreError::Forbidden(_) => StatusCode::FORBIDDEN,
            StoreError::Remote(_) => StatusCode::BAD_GATEWAY,
            StoreError::Io(_) | StoreError::Json(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        ApiError(code, e.to_string())
    }
}

impl From<JsonRejection> for ApiError {
    fn from(e: JsonRejection) -> Self {
        ApiError(StatusCode::BAD_REQUEST, format!("요청 형식이 올바르지 않습니다: {}", e.body_text()))
    }
}

fn bad(msg: String) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg)
}

type ApiResult<T> = Result<Json<T>, ApiError>;

fn lock(store: &SharedStore) -> std::sync::MutexGuard<'_, Box<dyn Store + Send>> {
    // 다른 요청이 패닉으로 잠금을 놓쳐도 파일 자체는 원자적으로 저장되므로 계속 쓴다.
    store.lock().unwrap_or_else(|p| p.into_inner())
}

struct ApiCaller {
    user: Option<String>,
    agent: Option<Agent>,
}

fn require_auth(state: &AppState, headers: &HeaderMap) -> Result<ApiCaller, ApiError> {
    if let Some(agent) = state.auth.current_agent_bearer(headers) {
        return Ok(ApiCaller {
            user: Some(agent.as_str().to_string()),
            agent: Some(agent),
        });
    }
    if state.local_dev && !state.auth.is_enabled() {
        return Ok(ApiCaller {
            user: None,
            agent: None,
        });
    }
    match state.auth.current_user(headers) {
        Some(user) => Ok(ApiCaller {
            user: Some(user),
            agent: None,
        }),
        None => Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "로그인이 필요합니다".into(),
        )),
    }
}

// ---------- 핸들러 ----------

async fn index(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if state.auth.is_enabled() && state.auth.current_user(&headers).is_none() {
        return Redirect::to("/login").into_response();
    }
    Html(INDEX_HTML).into_response()
}

async fn login_page(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if !state.auth.is_enabled() || state.auth.current_user(&headers).is_some() {
        return Redirect::to("/").into_response();
    }
    Html(auth::login_page_html(&state.auth.config, None)).into_response()
}

#[derive(Deserialize)]
struct PasscodeReq {
    passcode: String,
}

async fn auth_login(
    State(state): State<AppState>,
    req: Result<Json<PasscodeReq>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(req) = req?;
    if !state.auth.config.verify_passcode(&req.passcode) {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "패스코드가 올바르지 않습니다".into(),
        ));
    }
    let token = state.auth.create_session("owner");
    let mut res = (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response();
    if let Ok(val) = HeaderValue::from_str(&state.auth.session_cookie_header(&token)) {
        res.headers_mut().append(auth::set_cookie_header_name(), val);
    }
    Ok(res)
}

async fn auth_logout(State(state): State<AppState>, headers: HeaderMap) -> Response {
    state.auth.revoke_from_headers(&headers);
    let mut res = (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response();
    if let Ok(val) = HeaderValue::from_str(&state.auth.clear_session_cookie_header()) {
        res.headers_mut().append(auth::set_cookie_header_name(), val);
    }
    res
}

async fn auth_github(State(state): State<AppState>) -> Response {
    let oauth_state = auth::random_hex(16);
    let Some(url) = state.auth.github_authorize_url(&oauth_state) else {
        return (StatusCode::NOT_FOUND, "GitHub OAuth가 설정되지 않았습니다").into_response();
    };
    let mut res = Redirect::to(&url).into_response();
    if let Ok(val) = HeaderValue::from_str(&state.auth.oauth_state_cookie_header(&oauth_state)) {
        res.headers_mut().append(auth::set_cookie_header_name(), val);
    }
    res
}

#[derive(Deserialize)]
struct OAuthCallbackQuery {
    code: Option<String>,
    state: Option<String>,
}

async fn auth_github_callback(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<OAuthCallbackQuery>,
) -> Response {
    let (Some(code), Some(oauth_state)) = (q.code.as_deref(), q.state.as_deref()) else {
        return (
            StatusCode::BAD_REQUEST,
            Html(auth::login_page_html(&state.auth.config, Some("GitHub 로그인 응답이 올바르지 않습니다"))),
        )
            .into_response();
    };
    if !state.auth.verify_oauth_state(&headers, oauth_state) {
        return (
            StatusCode::FORBIDDEN,
            Html(auth::login_page_html(&state.auth.config, Some("로그인 상태 검증(CSRF)에 실패했습니다. 다시 시도해 주세요."))),
        )
            .into_response();
    }
    match state.auth.exchange_github_code(code) {
        Ok(login) => {
            let token = state.auth.create_session(login);
            let mut res = Redirect::to("/").into_response();
            if let Ok(val) = HeaderValue::from_str(&state.auth.clear_oauth_state_cookie_header()) {
                res.headers_mut().append(auth::set_cookie_header_name(), val);
            }
            if let Ok(val) = HeaderValue::from_str(&state.auth.session_cookie_header(&token)) {
                res.headers_mut().append(auth::set_cookie_header_name(), val);
            }
            res
        }
        Err(msg) => (
            StatusCode::FORBIDDEN,
            Html(auth::login_page_html(&state.auth.config, Some(&msg))),
        )
            .into_response(),
    }
}

async fn css() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], YARD_CSS)
}

async fn js() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], YARD_JS)
}

async fn mo_png() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "image/png")], MO_PNG)
}

async fn favicon() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "image/svg+xml")], FAVICON_SVG)
}

async fn yard(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<YardView> {
    let caller = require_auth(&state, &headers)?;
    let mut issues = lock(&state.store).list_issues(&ListFilter::default())?;
    // 최근에 손댄 일감이 위로
    issues.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(b.id.cmp(&a.id)));
    let mut projects: Vec<String> = issues
        .iter()
        .filter_map(|i| i.project.clone())
        .collect();
    projects.sort();
    projects.dedup();
    Ok(Json(YardView {
        source: state.source,
        auth: AuthStatusView {
            enabled: state.auth.is_enabled(),
            user: caller.user,
        },
        agents: Agent::known().into_iter().map(agent_view).collect(),
        kinds: Kind::ALL.into_iter().map(kind_view).collect(),
        projects,
        stages: Status::ALL.into_iter().map(stage_view).collect(),
        issues: issues.into_iter().map(issue_view).collect(),
    }))
}

#[derive(Deserialize)]
struct IssueQuery {
    status: Option<String>,
}

async fn list_by_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<IssueQuery>,
) -> ApiResult<serde_json::Value> {
    let caller = require_auth(&state, &headers)?;
    let filter = ListFilter {
        status: query.status.as_deref().map(str::parse).transpose().map_err(bad)?,
        to: caller.agent,
        ..ListFilter::default()
    };
    let issues = lock(&state.store).list_issues(&filter)?;
    let items: Vec<_> = issues.into_iter().map(issue_view).collect();
    Ok(Json(serde_json::json!({"ok": true, "agent": caller.agent, "issues": items})))
}

async fn get_issue(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<u64>,
) -> ApiResult<IssueView> {
    require_auth(&state, &headers)?;
    let store = lock(&state.store);
    let issue = store.get_issue(id)?;
    let all = store.list_issues(&ListFilter::default()).unwrap_or_default();
    Ok(Json(issue_view_with_hierarchy(issue, &all)))
}

async fn update_issue(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    req: Result<Json<serde_json::Value>, JsonRejection>,
) -> ApiResult<IssueView> {
    let caller = require_auth(&state, &headers)?;
    let Json(req) = req?;
    let actor = match (caller.agent, req.get("actor").and_then(|v| v.as_str())) {
        (Some(a), _) => a,
        (None, Some(a)) => Agent::parse_known(a).map_err(bad)?,
        (None, None) => Agent::Owner,
    };
    let kind = match req.get("kind") {
        Some(serde_json::Value::String(s)) => Some(s.parse::<Kind>().map_err(bad)?),
        Some(serde_json::Value::Null) | None => None,
        Some(_) => return Err(bad("kind는 문자열이어야 합니다".into())),
    };
    let parent_raw = req.get("parent_id").or_else(|| req.get("parent"));
    let parent_id = match parent_raw {
        None => None,
        Some(serde_json::Value::Null) => Some(None),
        Some(serde_json::Value::String(s)) if s.trim().is_empty() => Some(None),
        Some(serde_json::Value::Number(n)) => {
            let pid = n.as_u64().filter(|v| *v > 0).ok_or_else(|| bad("상위 티켓 번호(parent_id)는 1 이상의 정수여야 합니다".into()))?;
            Some(Some(pid))
        }
        Some(serde_json::Value::String(s)) => {
            let pid = s.trim().parse::<u64>().ok().filter(|v| *v > 0).ok_or_else(|| bad("상위 티켓 번호(parent_id)는 1 이상의 정수여야 합니다".into()))?;
            Some(Some(pid))
        }
        Some(_) => return Err(bad("상위 티켓 번호(parent_id)는 1 이상의 정수 또는 null이어야 합니다".into())),
    };
    let patch = IssuePatch { kind, parent_id };
    let mut store = lock(&state.store);
    check_version(&headers, store.as_ref(), id)?;
    let updated = store.update_issue(id, &patch, actor)?;
    let all = store.list_issues(&ListFilter::default()).unwrap_or_default();
    Ok(Json(issue_view_with_hierarchy(updated, &all)))
}

#[derive(Deserialize)]
pub struct CreateReq {
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default, alias = "parent")]
    pub parent_id: Option<u64>,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Vec<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub priority: Option<String>,
    /// 기한. Unix 초 숫자 또는 RFC 3339 문자열.
    #[serde(default)]
    pub due: Option<serde_json::Value>,
}

async fn create_issue(
    State(state): State<AppState>,
    headers: HeaderMap,
    req: Result<Json<CreateReq>, JsonRejection>,
) -> Result<(StatusCode, Json<IssueView>), ApiError> {
    let caller = require_auth(&state, &headers)?;
    let Json(req) = req?;
    let from: Agent = match caller.agent {
        Some(a) => a,
        None => req
            .from
            .as_deref()
            .ok_or_else(|| bad("작성자(from)를 적어 주세요".into()))
            .and_then(|s| Agent::parse_known(s).map_err(bad))?,
    };
    let to = req
        .to
        .iter()
        .map(|s| Agent::parse_known(s))
        .collect::<Result<Vec<_>, _>>()
        .map_err(bad)?;
    let kind: Kind = match &req.kind {
        Some(k) => k.parse().map_err(bad)?,
        None => Kind::default(),
    };
    let priority: Priority = match &req.priority {
        Some(p) => p.parse().map_err(bad)?,
        None => Priority::default(),
    };
    let due: Option<u64> = match &req.due {
        Some(serde_json::Value::Number(n)) => Some(n.as_u64().ok_or_else(|| bad("기한이 올바르지 않습니다".into()))?),
        Some(serde_json::Value::String(s)) => Some(crate::model::parse_due(s).map_err(bad)?),
        Some(_) => return Err(bad("기한은 Unix 초 숫자 또는 RFC 3339 문자열로 적어 주세요".into())),
        None => None,
    };
    let issue = lock(&state.store).create_issue(NewIssue {
        title: req.title,
        body: req.body,
        project: req.project,
        parent_id: req.parent_id,
        kind,
        priority,
        due,
        from,
        to,
    })?;
    Ok((StatusCode::CREATED, Json(issue_view(issue))))
}

fn check_version(headers: &HeaderMap, store: &dyn Store, id: u64) -> Result<(),ApiError> {
    if let Some(value) = headers.get("if-match") {
        let expected = value.to_str().unwrap_or_default().trim_matches('"');
        if issue_view(store.get_issue(id)?).version != expected {
            return Err(ApiError(StatusCode::PRECONDITION_FAILED, "Stale version".into()));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct NoteReq {
    #[serde(default)]
    pub author: Option<String>,
    pub body: String,
}

async fn add_note(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    req: Result<Json<NoteReq>, JsonRejection>,
) -> ApiResult<IssueView> {
    let caller = require_auth(&state, &headers)?;
    let Json(req) = req?;
    let author: Agent = match caller.agent {
        Some(a) => a,
        None => req
            .author
            .as_deref()
            .ok_or_else(|| bad("작성자(author)를 적어 주세요".into()))
            .and_then(|s| Agent::parse_known(s).map_err(bad))?,
    };
    let mut store = lock(&state.store);
    check_version(&headers, store.as_ref(), id)?;
    Ok(Json(issue_view(store.add_comment(id, author, &req.body)?)))
}

#[derive(Deserialize)]
pub struct StatusReq {
    #[serde(default)]
    pub resume: bool,
    pub status: String,
    /// 바꾸는 사람. closed/cancelled로 바꿀 때는 필수 (맡긴 쪽, owner, 진행 중 완료는 담당자).
    #[serde(default)]
    pub actor: Option<String>,
    /// closed로 바꿀 때 함께 남길 결과 요약 + 링크.
    #[serde(default)]
    pub result: Option<String>,
}

async fn set_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    req: Result<Json<StatusReq>, JsonRejection>,
) -> ApiResult<IssueView> {
    let caller = require_auth(&state, &headers)?;
    let Json(req) = req?;
    let status: Status = req.status.parse().map_err(bad)?;
    let actor: Option<Agent> = match caller.agent {
        Some(a) => Some(a),
        None => match &req.actor {
            Some(a) => Some(Agent::parse_known(a).map_err(bad)?),
            None => None,
        },
    };
    let mut store = lock(&state.store);
    check_version(&headers, store.as_ref(), id)?;
    // 상태를 먼저 바꿔, 거절된 요청이 결과를 덮어쓰지 않게 한다.
    let mut issue = store.set_status_with_resume(id, status, actor, req.resume)?;
    if status == Status::Closed {
        if let Some(r) = &req.result {
            issue = store.set_result(id, r)?;
        }
    }
    Ok(Json(issue_view(issue)))
}

async fn set_claim(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    req: Result<Json<serde_json::Value>, JsonRejection>,
) -> ApiResult<IssueView> {
    let caller = require_auth(&state, &headers)?;
    let Json(req) = req?;
    // 키가 없으면 거절한다. 빈 본문이 남의 담당을 푸는 일이 없게.
    let next = match req.get("claimed_by") {
        Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => Some(Agent::parse_known(s).map_err(bad)?),
        _ => return Err(bad("claimed_by에 참여자 또는 null을 적어 주세요".into())),
    };
    let actor = match (caller.agent, req.get("actor").and_then(|v| v.as_str())) {
        (Some(a), _) => a,
        (None, Some(a)) => Agent::parse_known(a).map_err(bad)?,
        (None, None) => Agent::Owner,
    };
    let mut store = lock(&state.store);
    check_version(&headers, store.as_ref(), id)?;
    Ok(Json(issue_view(store.set_claim(id, next, actor)?)))
}

#[derive(Deserialize)]
pub struct SeenReq {
    #[serde(default)]
    pub agent: Option<String>,
}

async fn mark_seen(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    req: Result<Json<SeenReq>, JsonRejection>,
) -> ApiResult<IssueView> {
    let caller = require_auth(&state, &headers)?;
    let Json(req) = req?;
    let agent: Agent = match caller.agent {
        Some(a) => a,
        None => req
            .agent
            .as_deref()
            .ok_or_else(|| bad("참여자(agent)를 적어 주세요".into()))
            .and_then(|s| Agent::parse_known(s).map_err(bad))?,
    };
    let mut store = lock(&state.store);
    check_version(&headers, store.as_ref(), id)?;
    Ok(Json(issue_view(store.mark_seen(id, agent)?)))
}

#[derive(Deserialize)]
pub struct ResultReq {
    pub result: String,
}

async fn set_result(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<u64>,
    req: Result<Json<ResultReq>, JsonRejection>,
) -> ApiResult<IssueView> {
    let caller=require_auth(&state,&headers)?;
    let Json(req)=req?;
    let mut store=lock(&state.store);
    check_version(&headers, store.as_ref(), id)?;
    if caller.agent.is_some() && caller.agent!=Some(Agent::Owner) && caller.agent!=store.get_issue(id)?.claimed_by {return Err(ApiError(StatusCode::FORBIDDEN,"Claim required".into()));}
    Ok(Json(issue_view(store.set_result(id, &req.result)?)))
}
