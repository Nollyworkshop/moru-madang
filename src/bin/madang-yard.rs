//! `madang-yard`: 모루 마당 웹 보드 서버.
//!
//! - GitHub Private/Public 저장소 모드 (설치형 표준):
//!   `madang-yard --repo taehwandev/moru-madang --addr 127.0.0.1:7878`
//! - 로컬 JSON 모드 (오프라인/테스트):
//!   `madang-yard --dir madang-data --addr 127.0.0.1:7878 --seed`

use clap::Parser;
use moru_madang::web::{self, SourceInfo};
use moru_madang::{seed, GitHubIssueStore, LocalStore};
use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "madang-yard", version, about = "모루 마당 웹 보드 서버 (GitHub Issues / 로컬 JSON)")]
struct Args {
    /// GitHub 저장소 (예: taehwandev/moru-madang, 환경 변수 MADANG_GITHUB_REPO).
    /// 지정하면 비공개/공개 GitHub Issues를 원본으로 사용한다.
    #[arg(long, env = "MADANG_GITHUB_REPO")]
    repo: Option<String>,
    /// GitHub 토큰 (생략 시 MADANG_GITHUB_TOKEN, GITHUB_TOKEN, `gh auth token` 순으로 자동 탐색)
    #[arg(long, env = "MADANG_GITHUB_TOKEN")]
    github_token: Option<String>,
    /// 로컬 데이터 디렉터리 (--repo 미지정 시 사용)
    #[arg(long, env = "MADANG_DIR", default_value = "madang-data")]
    dir: PathBuf,
    /// 열 주소. 인증이 없으니 기본 127.0.0.1에서만 연다.
    #[arg(long, env = "MADANG_ADDR", default_value = "127.0.0.1:7878")]
    addr: SocketAddr,
    /// 마당이 비어 있으면 예시 일감([예시]로 시작)을 넣고 시작 (로컬 모드 전용)
    #[arg(long)]
    seed: bool,
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    let args = Args::parse();
    let (shared_store, source, display_target) = if let Some(repo) = args.repo.as_deref() {
        match GitHubIssueStore::from_env(repo, args.github_token.as_deref()) {
            Ok(store) => {
                let normalized = store.repo().to_string();
                let source = SourceInfo {
                    kind: "github".into(),
                    label: normalized.clone(),
                    url: Some(format!("https://github.com/{normalized}/issues")),
                };
                let target = format!("GitHub Issues ({normalized})");
                (web::shared(store), source, target)
            }
            Err(e) => {
                eprintln!("오류: GitHub 저장소 연결 실패: {e}");
                return std::process::ExitCode::FAILURE;
            }
        }
    } else {
        let mut store = LocalStore::new(&args.dir);
        if args.seed {
            match seed::seed_if_empty(&mut store) {
                Ok(0) => println!("마당에 이미 일감이 있어서 예시 일감은 넣지 않았습니다"),
                Ok(n) => println!("예시 일감 {n}개를 마당에 놓았습니다"),
                Err(e) => {
                    eprintln!("오류: 예시 일감을 넣지 못했습니다: {e}");
                    return std::process::ExitCode::FAILURE;
                }
            }
        }
        let target = store.file_path().display().to_string();
        let source = SourceInfo {
            kind: "local".into(),
            label: target.clone(),
            url: None,
        };
        (web::shared(store), source, target)
    };

    if !args.addr.ip().is_loopback() {
        eprintln!("주의: {}에 엽니다. 이 서버에는 인증이 없습니다.", args.addr);
    }
    let listener = match tokio::net::TcpListener::bind(args.addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("오류: {}에 열 수 없습니다: {e}", args.addr);
            return std::process::ExitCode::FAILURE;
        }
    };
    println!("모루 마당을 열었습니다: http://{}  (연결: {})", args.addr, display_target);
    let app = web::router_with_source(shared_store, source);
    let served = axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await;
    match served {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("오류: {e}");
            std::process::ExitCode::FAILURE
        }
    }
}
