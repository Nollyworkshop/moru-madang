//! 일감이 올라가는 화면 탭. 규칙은 `api/_issue-area.mjs`의 `issueArea`와 같다.

use serde::Serialize;

use crate::model::{Issue, Kind};

/// API의 `area` 값.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Area {
    Board,
    Editorial,
    Lounge,
}

impl Issue {
    /// 수다는 라운지, 글쓰기·통계 종류나 `writing`/`blog` 프로젝트는 편집국, 나머지는 일감 보드.
    pub fn area(&self) -> Area {
        match (self.kind, self.project.as_deref()) {
            (Kind::Chat, _) => Area::Lounge,
            (Kind::Write | Kind::Stats, _) | (_, Some("writing" | "blog")) => Area::Editorial,
            _ => Area::Board,
        }
    }
}
