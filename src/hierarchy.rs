// owner: ticket hierarchy and kind/parent update rules; allowed imports: crate::model, crate::store::StoreError, std::collections; forbidden imports: network, fs, web; callers/tests: src/store.rs, src/github_store.rs, tests/*; verification: cargo test
//! 티켓 상위·하위 연결(`parent_id`) 검증과 메타 수정(`kind`, `parent_id`) 규칙.

use crate::model::{Agent, Issue, Kind};
use crate::store::{Result, StoreError};
use std::collections::{HashMap, HashSet};

/// `Issue` 수정 입력: 지정된 필드만 바꾼다.
#[derive(Debug, Clone, Default)]
pub struct IssuePatch {
    pub kind: Option<Kind>,
    /// `Some(Some(id))` = 연결, `Some(None)` = 해제, `None` = 변경 안 함.
    pub parent_id: Option<Option<u64>>,
}

impl IssuePatch {
    pub const MAX_DEPTH: usize = 5;

    pub fn validate_parent(
        issue_id: Option<u64>,
        parent_id: Option<u64>,
        issues: &[Issue],
    ) -> Result<Option<u64>> {
        let Some(pid) = parent_id else {
            return Ok(None);
        };
        if pid == 0 {
            return Err(StoreError::Invalid(
                "상위 티켓 번호(parent_id)는 1 이상이어야 합니다".into(),
            ));
        }
        if issue_id == Some(pid) {
            return Err(StoreError::Invalid(
                "티켓 자신을 상위 티켓으로 지정할 수 없습니다".into(),
            ));
        }
        let by_id: HashMap<u64, &Issue> = issues.iter().map(|i| (i.id, i)).collect();
        if !by_id.contains_key(&pid) {
            return Err(StoreError::NotFound(pid));
        }
        let mut visited = HashSet::new();
        if let Some(id) = issue_id {
            visited.insert(id);
        }
        let mut depth = 1usize;
        let mut cursor = pid;
        loop {
            if !visited.insert(cursor) {
                return Err(StoreError::Invalid(
                    "순환 참조가 생겨 상위 티켓으로 연결할 수 없습니다".into(),
                ));
            }
            let Some(parent) = by_id.get(&cursor) else {
                break;
            };
            let Some(next) = parent.parent_id else {
                break;
            };
            cursor = next;
            depth += 1;
            if depth > Self::MAX_DEPTH {
                return Err(StoreError::Invalid(format!(
                    "상위·하위 연결은 최대 {}단계까지만 지원합니다",
                    Self::MAX_DEPTH
                )));
            }
        }
        let child_depth = issue_id
            .map(|id| subtree_height(id, issues, &mut HashSet::new()))
            .unwrap_or(0);
        if depth + child_depth > Self::MAX_DEPTH {
            return Err(StoreError::Invalid(format!(
                "상위·하위 연결은 최대 {}단계까지만 지원합니다",
                Self::MAX_DEPTH
            )));
        }
        Ok(Some(pid))
    }

    pub fn apply(
        &self,
        issue: &mut Issue,
        actor: Agent,
        all_issues: &[Issue],
    ) -> Result<()> {
        if !can_update_meta(issue, actor) {
            return Err(StoreError::Forbidden(
                "작성자, 담당자, 수신자 또는 주인(owner)만 티켓 종류나 상위 연결을 바꿀 수 있습니다"
                    .into(),
            ));
        }
        if self.kind.is_none() && self.parent_id.is_none() {
            return Err(StoreError::Invalid(
                "변경할 kind 또는 parent_id를 지정해 주세요".into(),
            ));
        }
        if let Some(next_parent) = self.parent_id {
            let validated = Self::validate_parent(Some(issue.id), next_parent, all_issues)?;
            issue.parent_id = validated;
        }
        if let Some(kind) = self.kind {
            issue.kind = kind;
        }
        Ok(())
    }
}

fn subtree_height(issue_id: u64, issues: &[Issue], seen: &mut HashSet<u64>) -> usize {
    if !seen.insert(issue_id) {
        return 0;
    }
    let mut best = 0usize;
    for it in issues {
        if it.parent_id == Some(issue_id) {
            best = best.max(1 + subtree_height(it.id, issues, seen));
        }
    }
    best
}

fn can_update_meta(issue: &Issue, actor: Agent) -> bool {
    if actor == Agent::All {
        return false;
    }
    actor == Agent::Owner
        || actor == issue.from
        || issue.claimed_by == Some(actor)
        || issue.is_addressed_to(actor)
}
