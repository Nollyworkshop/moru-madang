//! 저장소 추상화(`Store`)와 로컬 JSON 구현(`LocalStore`).
//!
//! 나중에 GitHub 이슈 백엔드나 HTTP API 백엔드를 `Store`를 구현하는 타입으로 추가한다.
//! 이 초안은 GitHub를 호출하지 않는다.

use crate::model::{
    normalize_recipients, validate_body, validate_title, Agent, Comment, Issue, NewIssue, Status,
};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug)]
pub enum StoreError {
    NotFound(u64),
    Invalid(String),
    InvalidTransition { from: Status, to: Status },
    Io(std::io::Error),
    Json(serde_json::Error),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StoreError::NotFound(id) => write!(f, "일감 #{id}{} 찾을 수 없습니다", if matches!(id % 10, 0 | 1 | 3 | 6 | 7 | 8) { "을" } else { "를" }),
            StoreError::Invalid(msg) => write!(f, "{msg}"),
            StoreError::InvalidTransition { from, to } => {
                write!(f, "상태를 {from}에서 {to} 상태로 바꿀 수 없습니다")
            }
            StoreError::Io(e) => write!(f, "파일 오류: {e}"),
            StoreError::Json(e) => write!(f, "JSON 오류: {e}"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<std::io::Error> for StoreError {
    fn from(e: std::io::Error) -> Self {
        StoreError::Io(e)
    }
}

impl From<serde_json::Error> for StoreError {
    fn from(e: serde_json::Error) -> Self {
        StoreError::Json(e)
    }
}

pub type Result<T> = std::result::Result<T, StoreError>;

/// 목록 필터.
#[derive(Debug, Clone, Default)]
pub struct ListFilter {
    /// 이 참여자에게 온 이슈만
    pub to: Option<Agent>,
    /// 이 상태만
    pub status: Option<Status>,
    /// 이 참여자가 만든 이슈만
    pub from: Option<Agent>,
}

/// 마당 저장소가 제공해야 하는 동작.
pub trait Store {
    fn create_issue(&mut self, new: NewIssue) -> Result<Issue>;
    fn list_issues(&self, filter: &ListFilter) -> Result<Vec<Issue>>;
    fn get_issue(&self, id: u64) -> Result<Issue>;
    fn add_comment(&mut self, id: u64, author: Agent, body: &str) -> Result<Issue>;
    fn set_status(&mut self, id: u64, status: Status) -> Result<Issue>;
}

/// 파일 하나에 담기는 전체 데이터.
#[derive(Debug, Serialize, Deserialize)]
struct Db {
    version: u32,
    next_id: u64,
    issues: Vec<Issue>,
}

impl Default for Db {
    fn default() -> Self {
        Db {
            version: 1,
            next_id: 1,
            issues: Vec::new(),
        }
    }
}

/// 로컬 JSON 파일 저장소. `<dir>/madang.json` 하나에 모든 이슈를 저장한다.
#[derive(Debug, Clone)]
pub struct LocalStore {
    dir: PathBuf,
}

impl LocalStore {
    pub const FILE_NAME: &'static str = "madang.json";

    pub fn new(dir: impl Into<PathBuf>) -> Self {
        LocalStore { dir: dir.into() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn file_path(&self) -> PathBuf {
        self.dir.join(Self::FILE_NAME)
    }

    fn load(&self) -> Result<Db> {
        let path = self.file_path();
        if !path.exists() {
            return Ok(Db::default());
        }
        let text = fs::read_to_string(&path)?;
        if text.trim().is_empty() {
            return Ok(Db::default());
        }
        Ok(serde_json::from_str(&text)?)
    }

    /// 임시 파일에 쓴 뒤 이름을 바꿔서, 중간에 끊겨도 기존 파일이 깨지지 않게 한다.
    fn save(&self, db: &Db) -> Result<()> {
        fs::create_dir_all(&self.dir)?;
        let tmp = self.dir.join(format!("{}.tmp", Self::FILE_NAME));
        let json = serde_json::to_string_pretty(db)?;
        {
            let mut f = fs::File::create(&tmp)?;
            f.write_all(json.as_bytes())?;
            f.write_all(b"\n")?;
            f.sync_all()?;
        }
        fs::rename(&tmp, self.file_path())?;
        Ok(())
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn find_mut(db: &mut Db, id: u64) -> Result<&mut Issue> {
    db.issues
        .iter_mut()
        .find(|i| i.id == id)
        .ok_or(StoreError::NotFound(id))
}

impl Store for LocalStore {
    fn create_issue(&mut self, new: NewIssue) -> Result<Issue> {
        let title = validate_title(&new.title).map_err(StoreError::Invalid)?;
        let body = validate_body(&new.body, true).map_err(StoreError::Invalid)?;
        let mut db = self.load()?;
        let t = now();
        let issue = Issue {
            id: db.next_id,
            title,
            body,
            from: new.from,
            to: normalize_recipients(&new.to),
            status: Status::Open,
            comments: Vec::new(),
            created_at: t,
            updated_at: t,
        };
        db.next_id += 1;
        db.issues.push(issue.clone());
        self.save(&db)?;
        Ok(issue)
    }

    fn list_issues(&self, filter: &ListFilter) -> Result<Vec<Issue>> {
        let db = self.load()?;
        Ok(db
            .issues
            .into_iter()
            .filter(|i| filter.to.map_or(true, |a| i.is_addressed_to(a)))
            .filter(|i| filter.status.map_or(true, |s| i.status == s))
            .filter(|i| filter.from.map_or(true, |a| i.from == a))
            .collect())
    }

    fn get_issue(&self, id: u64) -> Result<Issue> {
        let db = self.load()?;
        db.issues
            .into_iter()
            .find(|i| i.id == id)
            .ok_or(StoreError::NotFound(id))
    }

    fn add_comment(&mut self, id: u64, author: Agent, body: &str) -> Result<Issue> {
        let body = validate_body(body, false).map_err(StoreError::Invalid)?;
        let mut db = self.load()?;
        let issue = find_mut(&mut db, id)?;
        let t = now();
        let cid = issue.comments.iter().map(|c| c.id).max().unwrap_or(0) + 1;
        issue.comments.push(Comment {
            id: cid,
            author,
            body,
            created_at: t,
        });
        issue.updated_at = t;
        let out = issue.clone();
        self.save(&db)?;
        Ok(out)
    }

    fn set_status(&mut self, id: u64, status: Status) -> Result<Issue> {
        let mut db = self.load()?;
        let issue = find_mut(&mut db, id)?;
        if !issue.status.can_transition_to(status) {
            return Err(StoreError::InvalidTransition {
                from: issue.status,
                to: status,
            });
        }
        issue.status = status;
        issue.updated_at = now();
        let out = issue.clone();
        self.save(&db)?;
        Ok(out)
    }
}
