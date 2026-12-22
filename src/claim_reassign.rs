//! Claim hand-over and release shared by the local and GitHub stores.

use crate::model::{Agent, Issue, Status};
use crate::store::{Result, StoreError};

/// 담당 넘기기(`Some`) / 내려놓기(`None`). 지금 담당자나 주인만 할 수 있다.
pub(crate) fn apply_claim(issue: &mut Issue, next: Option<Agent>, actor: Agent) -> Result<()> {
    if actor != Agent::Owner && issue.claimed_by != Some(actor) {
        return Err(StoreError::Forbidden(format!(
            "일감 #{}의 담당은 지금 담당자나 주인(owner)만 넘기거나 내려놓을 수 있습니다", issue.id
        )));
    }
    if issue.status == Status::Blocked {
        return Err(StoreError::Conflict("보류 중에는 담당자를 변경할 수 없습니다".into()));
    }
    if issue.status.is_terminal() || issue.claimed_by.is_none() {
        return Err(StoreError::Conflict(format!(
            "일감 #{}에는 넘기거나 내려놓을 담당이 없습니다 (끝난 일감은 담당을 남깁니다)", issue.id
        )));
    }
    match next {
        // 담당 없는 in_progress는 없다. 선반(open)으로 돌리고 open 일감처럼 비운다.
        None => {
            if issue.status == Status::InProgress {
                issue.metadata.remove("structured_result");
                issue.metadata.remove("verified_by");
                issue.result = None;
            }
            issue.status = Status::Open;
        }
        Some(Agent::All) => return Err(StoreError::Invalid("담당자는 한 명이어야 합니다".into())),
        Some(a) => {
            if !issue.is_addressed_to(a) {
                issue.to.push(a);
            }
        }
    }
    issue.claimed_by = next;
    Ok(())
}
