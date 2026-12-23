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
    let app = web::router_with_options(web::shared(LocalStore::new(&dir)), Default::default(), web::auth::AuthConfig { local_dev: true, ..Default::default() });
    let (s, _, html) = call(&app, "GET", "/", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(html.contains("모루 마당"));
    assert!(html.contains(r#"id="agents-view""#));
    let (s, _, js) = call(&app, "GET", "/assets/yard.js", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(js.contains("/api/yard"));
    let (s, _, _) = call(&app, "GET", "/assets/yard.css", None).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _, _) = call(&app, "GET", "/assets/mo.png", None).await;
    assert_eq!(s, StatusCode::OK);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn passcode_auth_blocks_unauthenticated_and_allows_logged_in_session() {
    use axum::http::header::{COOKIE, SET_COOKIE};
    use moru_madang::web::auth::AuthConfig;
    use moru_madang::web::SourceInfo;

    let dir = temp_dir("auth");
    let app = web::router_with_options(
        web::shared(LocalStore::new(&dir)),
        SourceInfo::default(),
        AuthConfig {
            local_dev: false,
            passcode: Some("test-pass-1234".into()),
            github_oauth: None,
            agent_tokens: vec![(moru_madang::Agent::Muse, "muse-secret-tok".into())],
        },
    );

    // 미인증 요청은 / -> /login 리다이렉트, /api/yard -> 401
    let (s, _, _) = call(&app, "GET", "/", None).await;
    assert!(s.is_redirection());
    let (s, _, _) = call(&app, "GET", "/api/yard", None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // 틀린 패스코드 -> 401
    let (s, _, _) = call(&app, "POST", "/auth/login", Some(json!({"passcode": "wrong"}))).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // 맞는 패스코드 -> 쿠키 발급
    let login_req = Request::builder()
        .method("POST")
        .uri("/auth/login")
        .header("content-type", "application/json")
        .body(Body::from(json!({"passcode": "test-pass-1234"}).to_string()))
        .unwrap();
    let res = app.clone().oneshot(login_req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let set_cookie = res
        .headers()
        .get(SET_COOKIE)
        .expect("session cookie")
        .to_str()
        .unwrap()
        .to_string();
    let cookie_pair = set_cookie.split(';').next().unwrap().to_string();

    // 쿠키 포함 시 /api/yard 통과
    let authed_req = Request::builder()
        .method("GET")
        .uri("/api/yard")
        .header(COOKIE, &cookie_pair)
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(authed_req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body_bytes = res.into_body().collect().await.unwrap().to_bytes();
    let yard: Value = serde_json::from_slice(&body_bytes).unwrap();
    assert_eq!(yard["auth"]["enabled"], true);
    assert_eq!(yard["auth"]["user"], "owner");

    // 로그아웃 후 다시 401
    let logout_req = Request::builder()
        .method("POST")
        .uri("/auth/logout")
        .header(COOKIE, &cookie_pair)
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(logout_req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let after_req = Request::builder()
        .method("GET")
        .uri("/api/yard")
        .header(COOKIE, &cookie_pair)
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(after_req).await.unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // 에이전트 Bearer 토큰으로 호출 시 작성자가 토큰 주인(muse)으로 강제 고정된다
    let bot_create = Request::builder()
        .method("POST")
        .uri("/api/issues")
        .header("authorization", "Bearer muse-secret-tok")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"title": "뮤즈가 API로 올린 일감", "from": "owner", "to": ["moru"]}).to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(bot_create).await.unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let body_bytes = res.into_body().collect().await.unwrap().to_bytes();
    let created: Value = serde_json::from_slice(&body_bytes).unwrap();
    assert_eq!(created["from"], "muse", "토큰 소유자(muse)가 아닌 owner 사칭은 무시되어야 한다");

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn leave_note_and_move_through_the_yard() {
    let dir = temp_dir("flow");
    let app = web::router_with_options(web::shared(LocalStore::new(&dir)), Default::default(), web::auth::AuthConfig { local_dev: true, ..Default::default() });

    let (s, yard, _) = call(&app, "GET", "/api/yard", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(yard["stages"].as_array().unwrap().len(), 5);
    assert_eq!(yard["stages"][1]["forge_name"], "달굼");
    assert_eq!(yard["stages"][4]["forge_name"], "치움");
    assert!(yard["issues"].as_array().unwrap().is_empty());
    assert!(yard["agents"].as_array().unwrap().iter()
        .any(|agent| agent["id"] == "geuli" && agent["name"] == "글리"));

    let (s, it, text) = call(&app, "POST", "/api/issues",
        Some(json!({"title": "화덕 청소", "project": "moru", "kind": "discuss", "from": "owner", "to": ["geuli"], "body": "재를 치워 줘"}))).await;
    assert_eq!(s, StatusCode::CREATED, "{text}");
    assert_eq!(it["status"], "open");
    assert_eq!(it["forge_name"], "맡겨짐");
    assert_eq!(it["project"], "moru");
    assert_eq!(it["kind"], "discuss");
    assert_eq!(it["priority"], "normal");
    assert_eq!(it["to"], json!(["geuli"]));
    let id = it["id"].as_u64().unwrap();
    let next: Vec<&str> = it["next"].as_array().unwrap().iter().map(|n| n["status"].as_str().unwrap()).collect();
    assert_eq!(next, ["in_progress", "blocked", "cancelled"]);

    let (s, it, _) = call(&app, "POST", &format!("/api/issues/{id}/notes"),
        Some(json!({"author": "geuli", "body": "집었어요"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(it["comments"][0]["body"], "집었어요");

    let path = format!("/api/issues/{id}/status");
    let (s, _, _) = call(&app, "POST", &path, Some(json!({"status":"blocked"}))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _, _) = call(&app, "POST", &path, Some(json!({"status":"in_progress","actor":"geuli"}))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (_, held, _) = call(&app, "GET", "/api/issues?status=blocked", None).await;
    assert_eq!(held["issues"][0]["id"], id);
    let (_, available, _) = call(&app, "GET", "/api/issues?status=open", None).await;
    assert_eq!(available["issues"], json!([]));
    // 마당 말로도 상태를 받는다
    let (s, it, _) = call(&app, "POST", &format!("/api/issues/{id}/status"), Some(json!({"status": "달굼", "actor": "geuli", "resume": true}))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(it["status"], "in_progress");
    assert_eq!(it["claimed_by"], "geuli");
    // 읽음 표시
    let (s, it, _) = call(&app, "POST", &format!("/api/issues/{id}/seen"), Some(json!({"agent": "geuli"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert!(it["seen_by"].as_array().unwrap().contains(&json!("geuli")));
    // 없앤 단계는 새 입력으로 받지 않는다
    let (s, _, _) = call(&app, "POST", &format!("/api/issues/{id}/status"), Some(json!({"status": "done"}))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // 맡지도 받지도 않은 쪽의 거두기는 403이다
    let (s, _, _) = call(&app, "POST", &format!("/api/issues/{id}/status"), Some(json!({"status": "closed", "actor": "mochi"}))).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, it, _) = call(&app, "POST", &format!("/api/issues/{id}/status"), Some(json!({"status": "closed", "actor": "geuli", "result": "재 치움 완료"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(it["status"], "closed");
    assert_eq!(it["result"], "재 치움 완료");

    let (s, it, _) = call(&app, "GET", &format!("/api/issues/{id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(it["comments"].as_array().unwrap().len(), 1);
    assert!(it["labels"].as_array().unwrap().contains(&json!("to:geuli")));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn bad_requests_get_korean_errors() {
    let dir = temp_dir("bad");
    let app = web::router_with_options(web::shared(LocalStore::new(&dir)), Default::default(), web::auth::AuthConfig { local_dev: true, ..Default::default() });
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

#[tokio::test]
async fn no_anonymous_owner_by_default() {
    let app = web::router(web::shared(LocalStore::new(temp_dir("anonymous"))));
    assert_eq!(call(&app, "GET", "/api/yard", None).await.0, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn claim_can_be_handed_over_and_released_only_by_claimant_or_owner() {
    let dir = temp_dir("claim");
    let app = web::router_with_options(web::shared(LocalStore::new(&dir)), Default::default(), web::auth::AuthConfig { local_dev: true, ..Default::default() });
    let (s, it, _) = call(&app, "POST", "/api/issues", Some(json!({"title": "넘기기", "from": "owner", "to": ["moru"]}))).await;
    assert_eq!(s, StatusCode::CREATED);
    let id = it["id"].as_u64().unwrap();
    let claim = format!("/api/issues/{id}/claim");
    let heat = format!("/api/issues/{id}/status");

    let (s, _, _) = call(&app, "POST", &claim, Some(json!({"claimed_by": null}))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    call(&app, "POST", &heat, Some(json!({"status": "in_progress", "actor": "moru"}))).await;
    // negative control: 남은 참여자는 담당을 빼앗지 못한다
    for body in [json!({"claimed_by": "duet", "actor": "duet"}), json!({"claimed_by": null, "actor": "duet"})] {
        let (s, _, _) = call(&app, "POST", &claim, Some(body)).await;
        assert_eq!(s, StatusCode::FORBIDDEN);
    }
    for body in [json!({"actor": "moru"}), json!({"claimed_by": "all", "actor": "moru"}), json!({"claimed_by": "nobody", "actor": "moru"})] {
        let (s, _, _) = call(&app, "POST", &claim, Some(body)).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    let (s, it, text) = call(&app, "POST", &claim, Some(json!({"claimed_by": "duet", "actor": "moru"}))).await;
    assert_eq!(s, StatusCode::OK, "{text}");
    assert_eq!(it["claimed_by"], "duet");
    assert_eq!(it["status"], "in_progress");
    assert_eq!(it["to"], json!(["moru", "duet"]));
    let (s, _, _) = call(&app, "POST", &heat, Some(json!({"status": "in_progress", "actor": "moru"}))).await;
    assert_eq!(s, StatusCode::CONFLICT);

    let (s, it, _) = call(&app, "POST", &claim, Some(json!({"claimed_by": null, "actor": "owner"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert!(it["claimed_by"].is_null());
    assert_eq!(it["status"], "open");
    assert!(!it["labels"].as_array().unwrap().iter().any(|l| l.as_str().unwrap().starts_with("claimed:")));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn parent_child_hierarchy_and_kind_update_work_via_http() {
    let dir = temp_dir("hierarchy");
    let app = web::router_with_options(
        web::shared(LocalStore::new(&dir)),
        Default::default(),
        web::auth::AuthConfig { local_dev: true, ..Default::default() },
    );
    let (s, a, _) = call(&app, "POST", "/api/issues", Some(json!({
        "title": "상위 논의", "from": "duet", "to": ["moru"], "kind": "discuss"
    }))).await;
    assert_eq!(s, StatusCode::CREATED);
    let a_id = a["id"].as_u64().unwrap();

    let (s, b, _) = call(&app, "POST", "/api/issues", Some(json!({
        "title": "하위 작업", "from": "moru", "to": ["moru"], "parent_id": a_id
    }))).await;
    assert_eq!(s, StatusCode::CREATED);
    let b_id = b["id"].as_u64().unwrap();
    assert_eq!(b["parent_id"], a_id);

    // GET parent includes children; GET child includes ancestors
    let (s, parent_view, _) = call(&app, "GET", &format!("/api/issues/{a_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(parent_view["children"][0]["id"], b_id);

    let (s, child_view, _) = call(&app, "GET", &format!("/api/issues/{b_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(child_view["ancestors"][0]["id"], a_id);

    // PATCH converts discuss -> task
    let (s, updated, text) = call(&app, "PATCH", &format!("/api/issues/{a_id}"), Some(json!({
        "kind": "task", "actor": "moru"
    }))).await;
    assert_eq!(s, StatusCode::OK, "{text}");
    assert_eq!(updated["kind"], "task");

    // Negative controls: cycle (400), forbidden unrelated actor (403)
    let (s, _, _) = call(&app, "PATCH", &format!("/api/issues/{a_id}"), Some(json!({
        "parent_id": b_id, "actor": "duet"
    }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, _, _) = call(&app, "PATCH", &format!("/api/issues/{a_id}"), Some(json!({
        "kind": "fyi", "actor": "muse"
    }))).await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    let _ = std::fs::remove_dir_all(&dir);
}
