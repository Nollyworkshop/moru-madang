//! 웹 서버(라우터)가 저장소와 전이 규칙을 그대로 따르는지 확인한다. 실제 포트는 열지 않는다.
use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use moru_madang::{seed, web, LocalStore};
use serde_json::{json, Value};
use tower::ServiceExt;

fn temp_dir(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("moru-madang-web-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

async fn call(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value, String) {
    let mut req = Request::builder().method(method).uri(uri);
    let body = match body {
        Some(v) => {
            req = req.header("content-type", "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let res = app.clone().oneshot(req.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let text = String::from_utf8_lossy(&bytes).to_string();
    let json = serde_json::from_str(&text).unwrap_or(Value::Null);
    (status, json, text)
}

#[tokio::test]
async fn page_and_assets_are_served() {
    let dir = temp_dir("page");
    let app = web::router(web::shared(LocalStore::new(&dir)));
    let (s, _, html) = call(&app, "GET", "/", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(html.contains("모루 마당"));
    let (s, _, js) = call(&app, "GET", "/assets/yard.js", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(js.contains("/api/yard"));
    let (s, _, _) = call(&app, "GET", "/assets/yard.css", None).await;
    assert_eq!(s, StatusCode::OK);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn leave_note_and_move_through_the_yard() {
    let dir = temp_dir("flow");
    let app = web::router(web::shared(LocalStore::new(&dir)));

    let (s, yard, _) = call(&app, "GET", "/api/yard", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(yard["stages"].as_array().unwrap().len(), 5);
    assert_eq!(yard["stages"][1]["forge_name"], "달굼");
    assert_eq!(yard["stages"][4]["forge_name"], "치움");
    assert!(yard["issues"].as_array().unwrap().is_empty());

    let (s, it, text) = call(&app, "POST", "/api/issues",
        Some(json!({"title": "화덕 청소", "project": "moru", "kind": "discuss", "from": "owner", "to": ["mochi"], "body": "재를 치워 줘"}))).await;
    assert_eq!(s, StatusCode::CREATED, "{text}");
    assert_eq!(it["status"], "open");
    assert_eq!(it["forge_name"], "맡겨짐");
    assert_eq!(it["project"], "moru");
    assert_eq!(it["kind"], "discuss");
    assert_eq!(it["priority"], "normal");
    let id = it["id"].as_u64().unwrap();
    let next: Vec<&str> = it["next"].as_array().unwrap().iter().map(|n| n["status"].as_str().unwrap()).collect();
    assert_eq!(next, ["in_progress", "cancelled"]);

    let (s, it, _) = call(&app, "POST", &format!("/api/issues/{id}/notes"),
        Some(json!({"author": "mochi", "body": "집었어요"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(it["comments"][0]["body"], "집었어요");

    // 마당 말로도 상태를 받는다
    let (s, it, _) = call(&app, "POST", &format!("/api/issues/{id}/status"), Some(json!({"status": "달굼", "actor": "mochi"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(it["status"], "in_progress");
    assert_eq!(it["claimed_by"], "mochi");
    // 읽음 표시
    let (s, it, _) = call(&app, "POST", &format!("/api/issues/{id}/seen"), Some(json!({"agent": "mochi"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert!(it["seen_by"].as_array().unwrap().contains(&json!("mochi")));
    // 결과와 함께 담금질
    let (s, it, _) = call(&app, "POST", &format!("/api/issues/{id}/status"), Some(json!({"status": "done", "result": "재 치움 완료"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(it["forge_name"], "담금질");
    assert_eq!(it["result"], "재 치움 완료");

    // done -> open은 전이 규칙에 없다
    let (s, err, _) = call(&app, "POST", &format!("/api/issues/{id}/status"), Some(json!({"status": "open"}))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert!(err["error"].as_str().unwrap().contains("바꿀 수 없습니다"));

    // 거두기는 맡긴 쪽 또는 owner만. 받는 쪽은 403이다
    let (s, _, _) = call(&app, "POST", &format!("/api/issues/{id}/status"), Some(json!({"status": "closed", "actor": "mochi"}))).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, it, _) = call(&app, "POST", &format!("/api/issues/{id}/status"), Some(json!({"status": "closed", "actor": "owner"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(it["status"], "closed");

    let (s, it, _) = call(&app, "GET", &format!("/api/issues/{id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(it["comments"].as_array().unwrap().len(), 1);
    assert!(it["labels"].as_array().unwrap().contains(&json!("to:mochi")));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn bad_requests_get_korean_errors() {
    let dir = temp_dir("bad");
    let app = web::router(web::shared(LocalStore::new(&dir)));
    let (s, err, _) = call(&app, "POST", "/api/issues", Some(json!({"title": "x", "from": "nobody"}))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(err["error"].as_str().unwrap().contains("알 수 없는 참여자"));
    let (s, _, _) = call(&app, "POST", "/api/issues", Some(json!({"title": "  ", "from": "owner"}))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    // 받는 쪽이 없으면 만들 수 없다
    let (s, err, _) = call(&app, "POST", "/api/issues", Some(json!({"title": "받을 사람 없음", "from": "owner", "to": []}))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(err["error"].as_str().unwrap().contains("받는 쪽"));
    let (s, _, _) = call(&app, "GET", "/api/issues/99", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _, _) = call(&app, "POST", "/api/issues/99/notes", Some(json!({"author": "owner", "body": "hi"}))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn seed_fills_an_empty_yard_once_with_labeled_samples() {
    use moru_madang::{ListFilter, Store};
    let dir = temp_dir("seed");
    let mut store = LocalStore::new(&dir);
    let n = seed::seed_if_empty(&mut store).unwrap();
    assert!(n >= 4);
    let all = store.list_issues(&ListFilter::default()).unwrap();
    assert_eq!(all.len(), n);
    assert!(all.iter().all(|i| i.title.starts_with(seed::SAMPLE_PREFIX)));
    // 다섯 단계가 모두 채워진다
    for st in moru_madang::Status::ALL {
        assert!(all.iter().any(|i| i.status == st), "{st} 비어 있음");
    }
    assert_eq!(seed::seed_if_empty(&mut store).unwrap(), 0);
    let _ = std::fs::remove_dir_all(&dir);
}
