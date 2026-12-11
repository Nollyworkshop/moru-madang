use moru_madang::model::{Status, MAX_TITLE_LEN};
use moru_madang::{Agent, ListFilter, LocalStore, NewIssue, Store, StoreError};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// 테스트마다 고유한 임시 디렉터리.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let p = std::env::temp_dir().join(format!(
            "moru-madang-test-{}-{}-{n}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        TempDir(p)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn new_issue(title: &str, from: Agent, to: &[Agent]) -> NewIssue {
    NewIssue {
        title: title.into(),
        body: "본문".into(),
        from,
        to: to.to_vec(),
    }
}

#[test]
fn create_assigns_increasing_ids_and_open_status() {
    let d = TempDir::new();
    let mut s = LocalStore::new(&d.0);
    let a = s.create_issue(new_issue("첫 일", Agent::Owner, &[Agent::Mochi])).unwrap();
    let b = s.create_issue(new_issue("둘째 일", Agent::Mochi, &[Agent::Muse])).unwrap();
    assert_eq!((a.id, b.id), (1, 2));
    assert_eq!(a.status, Status::Open);
    assert_eq!(a.labels(), vec!["from:owner", "to:mochi", "status:open"]);
}

#[test]
fn data_persists_across_store_instances() {
    let d = TempDir::new();
    {
        let mut s = LocalStore::new(&d.0);
        s.create_issue(new_issue("저장 확인", Agent::Owner, &[Agent::Duet])).unwrap();
    }
    let s = LocalStore::new(&d.0);
    let got = s.get_issue(1).unwrap();
    assert_eq!(got.title, "저장 확인");
    assert!(d.0.join("madang.json").exists());
}

#[test]
fn duplicate_recipients_are_removed() {
    let d = TempDir::new();
    let mut s = LocalStore::new(&d.0);
    let i = s
        .create_issue(new_issue("중복", Agent::Owner, &[Agent::Muse, Agent::Muse, Agent::Duet]))
        .unwrap();
    assert_eq!(i.to, vec![Agent::Muse, Agent::Duet]);
}

#[test]
fn empty_or_too_long_title_is_rejected() {
    let d = TempDir::new();
    let mut s = LocalStore::new(&d.0);
    assert!(matches!(
        s.create_issue(new_issue("   ", Agent::Owner, &[])),
        Err(StoreError::Invalid(_))
    ));
    let long = "가".repeat(MAX_TITLE_LEN + 1);
    assert!(matches!(
        s.create_issue(new_issue(&long, Agent::Owner, &[])),
        Err(StoreError::Invalid(_))
    ));
}

#[test]
fn list_filters_by_recipient_and_status() {
    let d = TempDir::new();
    let mut s = LocalStore::new(&d.0);
    s.create_issue(new_issue("뮤즈에게", Agent::Mochi, &[Agent::Muse])).unwrap();
    s.create_issue(new_issue("듀엣에게", Agent::Mochi, &[Agent::Duet])).unwrap();
    s.create_issue(new_issue("모두에게", Agent::Owner, &[])).unwrap();
    s.set_status(2, Status::InProgress).unwrap();

    let to_muse = s
        .list_issues(&ListFilter { to: Some(Agent::Muse), ..Default::default() })
        .unwrap();
    let ids: Vec<u64> = to_muse.iter().map(|i| i.id).collect();
    assert_eq!(ids, vec![1, 3], "받는 쪽이 비어 있는 이슈는 모두에게 온 것으로 본다");

    let in_progress = s
        .list_issues(&ListFilter { status: Some(Status::InProgress), ..Default::default() })
        .unwrap();
    assert_eq!(in_progress.len(), 1);
    assert_eq!(in_progress[0].id, 2);

    let from_owner = s
        .list_issues(&ListFilter { from: Some(Agent::Owner), ..Default::default() })
        .unwrap();
    assert_eq!(from_owner.len(), 1);
}

#[test]
fn comments_are_numbered_per_issue() {
    let d = TempDir::new();
    let mut s = LocalStore::new(&d.0);
    s.create_issue(new_issue("대화", Agent::Owner, &[Agent::Mochi])).unwrap();
    s.add_comment(1, Agent::Mochi, "시작할게요").unwrap();
    let i = s.add_comment(1, Agent::Owner, "좋아요").unwrap();
    assert_eq!(i.comments.len(), 2);
    assert_eq!(i.comments[1].id, 2);
    assert_eq!(i.comments[0].author, Agent::Mochi);
    assert!(matches!(s.add_comment(1, Agent::Owner, "  "), Err(StoreError::Invalid(_))));
    assert!(matches!(s.add_comment(99, Agent::Owner, "없음"), Err(StoreError::NotFound(99))));
}

#[test]
fn status_transitions_follow_rules() {
    let d = TempDir::new();
    let mut s = LocalStore::new(&d.0);
    s.create_issue(new_issue("전이", Agent::Owner, &[Agent::Moru])).unwrap();

    assert_eq!(s.set_status(1, Status::InProgress).unwrap().status, Status::InProgress);
    assert_eq!(s.set_status(1, Status::Done).unwrap().status, Status::Done);
    // done -> open 은 허용하지 않음
    assert!(matches!(
        s.set_status(1, Status::Open),
        Err(StoreError::InvalidTransition { .. })
    ));
    assert_eq!(s.set_status(1, Status::Closed).unwrap().status, Status::Closed);
    // closed 에서는 open(다시 열기)만 가능
    assert!(matches!(
        s.set_status(1, Status::Done),
        Err(StoreError::InvalidTransition { .. })
    ));
    // 같은 상태로 바꾸기 불가
    assert!(matches!(
        s.set_status(1, Status::Closed),
        Err(StoreError::InvalidTransition { .. })
    ));
    assert_eq!(s.set_status(1, Status::Open).unwrap().status, Status::Open);
}

#[test]
fn parsing_agents_and_statuses() {
    assert_eq!("Muse".parse::<Agent>().unwrap(), Agent::Muse);
    assert!("claude".parse::<Agent>().is_err());
    assert_eq!("in-progress".parse::<Status>().unwrap(), Status::InProgress);
    assert_eq!("closed".parse::<Status>().unwrap(), Status::Closed);
    assert!("finished".parse::<Status>().is_err());
}

#[test]
fn forge_yard_names_map_to_statuses() {
    assert_eq!(Status::Open.forge_name(), "맡겨짐");
    assert_eq!(Status::InProgress.forge_name(), "달굼");
    assert_eq!(Status::Done.forge_name(), "담금질");
    assert_eq!(Status::Closed.forge_name(), "거둠");
    assert_eq!(Status::Done.label(), "done(담금질)");
    // 상태 값으로 마당 말도 받는다
    assert_eq!("담금질".parse::<Status>().unwrap(), Status::Done);
    assert_eq!("거둠".parse::<Status>().unwrap(), Status::Closed);
}
