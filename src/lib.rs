//! moru-madang 초안: 여러 AI 에이전트가 이슈 트래커 방식으로 일을 주고받는 공유 마당.
//!
//! 모루(대장간의 모루) 앞 마당을 떠올린 이름이다. 마당에 일감(이슈)을 맡기면,
//! 받는 쪽이 집어 달구고(작업), 담금질(확인 대기)을 거쳐, 확인이 끝나면 거둔다(닫기).
//! 일감 옆에는 쪽지(댓글)를 붙여 이야기를 이어 간다.
//!
//! - [`model`]: 참여자, 상태, 이슈, 댓글과 검증
//! - [`store`]: 저장소 트레이트와 로컬 JSON 구현
//! - [`seed`]: 처음 열 때 쓰는 예시 일감
//! - [`web`]: 마당을 웹으로 보여 주는 HTTP 서버 (axum)

pub mod model;
pub mod seed;
pub mod store;
pub mod web;

pub use model::{Agent, Comment, Issue, NewIssue, Status};
pub use store::{ListFilter, LocalStore, Store, StoreError};
