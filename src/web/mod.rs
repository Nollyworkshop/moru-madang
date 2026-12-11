//! 마당을 웹으로 보여 주는 작은 HTTP 서버 (axum).
//!
//! - `GET /`                       마당 화면 (한 장짜리 HTML + CSS + JS)
//! - `GET /api/yard`               참여자, 단계, 모든 일감
//! - `GET /api/issues/{id}`        일감 하나와 쪽지
//! - `POST /api/issues`            일감 맡기기 `{title, body, from, to: []}`
//! - `POST /api/issues/{id}/notes` 쪽지 붙이기 `{author, body}`
//! - `POST /api/issues/{id}/status` 상태 바꾸기 `{status}` (전이 규칙은 `Status::can_transition_to`)
//!
//! 인증은 없다. 기본으로 127.0.0.1에만 열고, 밖으로 공개하지 않는다.

use crate::model::{Agent, Issue, NewIssue, Status};
use crate::store::{ListFilter, Store, StoreError};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{header, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};

const INDEX_HTML: &str = include_str!("assets/index.html");
const YARD_CSS: &str = include_str!("assets/yard.css");
const YARD_JS: &str = include_str!("assets/yard.js");
/// 모루(모루대) 모양 아이콘
const FAVICON_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2a1b12"/><path d="M5 11h22c0 3-3 5-8 5h-1v4h4v4H10v-4h4v-4h-2c-4 0-7-2-7-5z" fill="#c9ced3"/><circle cx="25" cy="7" r="2" fill="#ff8a3d"/></svg>"##;

/// 서버가 함께 쓰는 저장소. 한 프로세스 안의 쓰기는 이 잠금으로 줄을 세운다.
pub type SharedStore = Arc<Mutex<Box<dyn Store + Send>>>;

pub fn shared(store: impl Store + Send + 'static) -> SharedStore {
    Arc::new(Mutex::new(Box::new(store)))
}

/// 마당 화면과 API를 담은 라우터.
pub fn router(store: SharedStore) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/assets/yard.css", get(css))
        .route("/assets/yard.js", get(js))
        .route("/favicon.svg", get(favicon))
        .route("/api/yard", get(yard))
        .route("/api/issues", post(create_issue))
        .route("/api/issues/{id}", get(get_issue))
        .route("/api/issues/{id}/notes", post(add_note))
        .route("/api/issues/{id}/status", post(set_status))
        .with_state(store)
}

// ---------- 화면에 보낼 모양 ----------

#[derive(Serialize)]
pub struct AgentView {
    pub id: &'static str,
    pub name: &'static str,
    pub role: &'static str,
}

pub fn agent_view(a: Agent) -> AgentView {
    let (name, role) = match a {
        Agent::Mochi => ("모찌", "Grok Bot"),
        Agent::Muse => ("뮤즈", "메타 뮤즈"),
        Agent::Duet => ("듀엣", "클로드 듀엣"),
        Agent::Moru => ("모루", "로컬 모루 앱"),
        Agent::Owner => ("주인", "사람"),
    };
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
        Status::InProgress => ("화덕", "받는 쪽이 불에 올려 두드리는 중"),
        Status::Done => ("물통", "다 만들어 식히는 중. 확인을 기다림"),
        Status::Closed => ("거둔 자리", "확인을 마치고 거둬 간 일감"),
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
        Status::InProgress if from == Status::Done => "다시 화덕에 올리기",
        Status::InProgress => "화덕에 올리기",
        Status::Done => "담금질하기",
        Status::Closed => "거두기",
        Status::Open if from == Status::Closed => "다시 마당에 놓기",
        Status::Open => "선반에 도로 놓기",
    }
}

#[derive(Serialize)]
pub struct IssueView {
    #[serde(flatten)]
    pub issue: Issue,
    pub forge_name: &'static str,
    pub labels: Vec<String>,
    /// 지금 상태에서 갈 수 있는 상태들
    pub next: Vec<NextStep>,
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
    IssueView {
        forge_name: issue.status.forge_name(),
        labels: issue.labels(),
        next,
        issue,
    }
}

#[derive(Serialize)]
pub struct YardView {
    pub agents: Vec<AgentView>,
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
            StoreError::InvalidTransition { .. } => StatusCode::CONFLICT,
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

// ---------- 핸들러 ----------

async fn index() -> Html<&'static str> {
    Html(INDEX_HTML)
}

async fn css() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], YARD_CSS)
}

async fn js() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], YARD_JS)
}

async fn favicon() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "image/svg+xml")], FAVICON_SVG)
}

async fn yard(State(store): State<SharedStore>) -> ApiResult<YardView> {
    let mut issues = lock(&store).list_issues(&ListFilter::default())?;
    // 최근에 손댄 일감이 위로
    issues.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(b.id.cmp(&a.id)));
    Ok(Json(YardView {
        agents: Agent::ALL.into_iter().map(agent_view).collect(),
        stages: Status::ALL.into_iter().map(stage_view).collect(),
        issues: issues.into_iter().map(issue_view).collect(),
    }))
}

async fn get_issue(State(store): State<SharedStore>, Path(id): Path<u64>) -> ApiResult<IssueView> {
    Ok(Json(issue_view(lock(&store).get_issue(id)?)))
}

#[derive(Deserialize)]
pub struct CreateReq {
    pub title: String,
    #[serde(default)]
    pub body: String,
    pub from: String,
    #[serde(default)]
    pub to: Vec<String>,
}

async fn create_issue(
    State(store): State<SharedStore>,
    req: Result<Json<CreateReq>, JsonRejection>,
) -> Result<(StatusCode, Json<IssueView>), ApiError> {
    let Json(req) = req?;
    let from: Agent = req.from.parse().map_err(bad)?;
    let to = req
        .to
        .iter()
        .map(|s| s.parse::<Agent>())
        .collect::<Result<Vec<_>, _>>()
        .map_err(bad)?;
    let issue = lock(&store).create_issue(NewIssue { title: req.title, body: req.body, from, to })?;
    Ok((StatusCode::CREATED, Json(issue_view(issue))))
}

#[derive(Deserialize)]
pub struct NoteReq {
    pub author: String,
    pub body: String,
}

async fn add_note(
    State(store): State<SharedStore>,
    Path(id): Path<u64>,
    req: Result<Json<NoteReq>, JsonRejection>,
) -> ApiResult<IssueView> {
    let Json(req) = req?;
    let author: Agent = req.author.parse().map_err(bad)?;
    Ok(Json(issue_view(lock(&store).add_comment(id, author, &req.body)?)))
}

#[derive(Deserialize)]
pub struct StatusReq {
    pub status: String,
}

async fn set_status(
    State(store): State<SharedStore>,
    Path(id): Path<u64>,
    req: Result<Json<StatusReq>, JsonRejection>,
) -> ApiResult<IssueView> {
    let Json(req) = req?;
    let status: Status = req.status.parse().map_err(bad)?;
    Ok(Json(issue_view(lock(&store).set_status(id, status)?)))
}
