//! Status changes and claim ownership shared by the local and GitHub stores.

use crate::model::{Agent, Issue, Status};
use crate::store::{require_closer, Result, StoreError};

pub(crate) fn apply_status(issue: &mut Issue, status: Status, actor: Option<Agent>, resume: bool) -> Result<()> {
    let conflict = || StoreError::InvalidTransition { from: issue.status, to: status };
    if !issue.status.can_transition_to(status)
        && !(issue.status == Status::InProgress && status == Status::InProgress)
    {
        return Err(conflict());
    }
    if matches!(status, Status::Closed | Status::Cancelled) {
        require_closer(issue, actor, status)?;
    }
    if status == Status::InProgress {
        if issue.status == Status::Blocked && !resume {
            return Err(StoreError::Conflict("보류 중인 일감은 명시적으로 재개해야 합니다".into()));
        }
        let agent = actor.unwrap_or(Agent::Owner);
        if agent != Agent::Owner && (issue.claimed_by.is_some_and(|c| c != agent)
            || !(issue.to.contains(&agent) || issue.to.contains(&Agent::All))) {
            return Err(conflict());
        }
        issue.claimed_by = Some(agent);
    } else if status == Status::Open {
        issue.claimed_by = None;
    }
    if status == Status::Open {
        issue.metadata.remove("structured_result");
        issue.metadata.remove("verified_by");
        issue.result = None;
    }
    issue.status = status;
    Ok(())
}
