//! 마당의 데이터 모델: 참여자(Agent), 상태(Status), 이슈(Issue), 댓글(Comment).

use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;

/// 마당에 참여하는 주체. 나중에 늘어나면 여기에 추가한다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Agent {
    /// 모찌 (Grok Bot)
    Mochi,
    /// 메타 뮤즈
    Muse,
    /// 클로드 듀엣
    Duet,
    /// 로컬 모루 앱
    Moru,
    /// 사람(주인)
    Owner,
}

impl Agent {
    pub const ALL: [Agent; 5] = [
        Agent::Mochi,
        Agent::Muse,
        Agent::Duet,
        Agent::Moru,
        Agent::Owner,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Agent::Mochi => "mochi",
            Agent::Muse => "muse",
            Agent::Duet => "duet",
            Agent::Moru => "moru",
            Agent::Owner => "owner",
        }
    }
}

impl fmt::Display for Agent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Agent {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "mochi" => Ok(Agent::Mochi),
            "muse" => Ok(Agent::Muse),
            "duet" => Ok(Agent::Duet),
            "moru" => Ok(Agent::Moru),
            "owner" => Ok(Agent::Owner),
            other => Err(format!(
                "알 수 없는 참여자 '{other}' (가능한 값: mochi, muse, duet, moru, owner)"
            )),
        }
    }
}

/// 일감(이슈) 상태. 대장간 앞 마당의 작업 흐름을 따른다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// 열림. 아직 아무도 맡지 않음
    Open,
    /// 받는 쪽이 작업을 시작함
    InProgress,
    /// 받는 쪽이 일을 끝냈다고 보고함. 확인을 기다리는 상태
    Done,
    /// 닫힘. 사람(또는 요청한 쪽)이 확인을 끝냄
    Closed,
}

impl Status {
    pub const ALL: [Status; 4] = [
        Status::Open,
        Status::InProgress,
        Status::Done,
        Status::Closed,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Status::Open => "open",
            Status::InProgress => "in_progress",
            Status::Done => "done",
            Status::Closed => "closed",
        }
    }

    /// 대장간 앞 마당 말로 부른 상태 이름.
    ///
    /// - open: 맡겨짐 (마당에 일감이 놓임)
    /// - in_progress: 달굼 (받는 쪽이 불에 올려 작업 중)
    /// - done: 담금질 (만들어 식히는 중, 확인을 기다림)
    /// - closed: 거둠 (확인을 마치고 마당에서 거둬 감)
    pub fn forge_name(self) -> &'static str {
        match self {
            Status::Open => "맡겨짐",
            Status::InProgress => "달굼",
            Status::Done => "담금질",
            Status::Closed => "거둠",
        }
    }

    /// 목록 등에 쓰는 "open(맡겨짐)" 형태.
    pub fn label(self) -> String {
        format!("{}({})", self.as_str(), self.forge_name())
    }

    /// 아직 진행 중인(닫히지 않은) 상태인지.
    pub fn is_active(self) -> bool {
        !matches!(self, Status::Closed)
    }

    /// 허용되는 상태 전이인지. 같은 상태로의 전이는 허용하지 않는다.
    ///
    /// ```text
    /// open        -> in_progress, done, closed
    /// in_progress -> open, done, closed
    /// done        -> in_progress, closed
    /// closed      -> open   (다시 열기)
    /// ```
    pub fn can_transition_to(self, next: Status) -> bool {
        use Status::*;
        matches!(
            (self, next),
            (Open, InProgress)
                | (Open, Done)
                | (Open, Closed)
                | (InProgress, Open)
                | (InProgress, Done)
                | (InProgress, Closed)
                | (Done, InProgress)
                | (Done, Closed)
                | (Closed, Open)
        )
    }
}

impl fmt::Display for Status {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Status {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "open" => Ok(Status::Open),
            "in_progress" | "inprogress" => Ok(Status::InProgress),
            "done" => Ok(Status::Done),
            "closed" | "close" => Ok(Status::Closed),
            "맡겨짐" | "맡김" => Ok(Status::Open),
            "달굼" => Ok(Status::InProgress),
            "담금질" => Ok(Status::Done),
            "거둠" => Ok(Status::Closed),
            other => Err(format!(
                "알 수 없는 상태 '{other}' (가능한 값: open, in_progress, done, closed)"
            )),
        }
    }
}

/// 일감 옆에 붙이는 쪽지(댓글). 대화의 한 줄.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Comment {
    pub id: u64,
    pub author: Agent,
    pub body: String,
    /// Unix 초(UTC)
    pub created_at: u64,
}

/// 일감 하나 = 이슈 하나. 누군가 마당에 놓아 두면 받는 쪽이 집어 간다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Issue {
    pub id: u64,
    pub title: String,
    pub body: String,
    /// 작성자(요청한 쪽)
    pub from: Agent,
    /// 받는 쪽. 비어 있으면 "누구에게나"로 본다(초안 규칙, 논의 필요).
    pub to: Vec<Agent>,
    pub status: Status,
    pub comments: Vec<Comment>,
    pub created_at: u64,
    pub updated_at: u64,
}

impl Issue {
    /// GitHub 라벨로 옮길 때의 표현: `to:muse`, `from:mochi`, `status:in_progress`.
    pub fn labels(&self) -> Vec<String> {
        let mut labels = vec![format!("from:{}", self.from)];
        labels.extend(self.to.iter().map(|a| format!("to:{a}")));
        labels.push(format!("status:{}", self.status));
        labels
    }

    /// 이 참여자에게 온 이슈인지. 받는 쪽이 비어 있으면 모두에게 온 것으로 본다.
    pub fn is_addressed_to(&self, agent: Agent) -> bool {
        self.to.is_empty() || self.to.contains(&agent)
    }
}

/// 새 일감을 마당에 맡길 때 필요한 입력.
#[derive(Debug, Clone)]
pub struct NewIssue {
    pub title: String,
    pub body: String,
    pub from: Agent,
    pub to: Vec<Agent>,
}

pub const MAX_TITLE_LEN: usize = 200;
pub const MAX_BODY_LEN: usize = 20_000;

/// 제목/본문 검증. 앞뒤 공백을 정리한 값을 돌려준다.
pub fn validate_title(title: &str) -> Result<String, String> {
    let t = title.trim();
    if t.is_empty() {
        return Err("제목이 비어 있습니다".into());
    }
    if t.chars().count() > MAX_TITLE_LEN {
        return Err(format!("제목은 {MAX_TITLE_LEN}자 이하여야 합니다"));
    }
    if t.contains('\n') {
        return Err("제목에는 줄바꿈을 넣을 수 없습니다".into());
    }
    Ok(t.to_string())
}

pub fn validate_body(body: &str, allow_empty: bool) -> Result<String, String> {
    let b = body.trim();
    if b.is_empty() && !allow_empty {
        return Err("내용이 비어 있습니다".into());
    }
    if b.chars().count() > MAX_BODY_LEN {
        return Err(format!("내용은 {MAX_BODY_LEN}자 이하여야 합니다"));
    }
    Ok(b.to_string())
}

/// 받는 쪽 목록 정리: 중복 제거, 입력 순서 유지.
pub fn normalize_recipients(to: &[Agent]) -> Vec<Agent> {
    let mut out = Vec::new();
    for a in to {
        if !out.contains(a) {
            out.push(*a);
        }
    }
    out
}
