//! `madang-yard`: 마당을 웹 화면으로 보여 주는 HTTP 서버.
//!
//! ```text
//! madang-yard --dir madang-data --addr 127.0.0.1:7878 --seed
//! ```
//! 인증이 없으므로 기본으로 이 컴퓨터(127.0.0.1)에서만 연다.

use clap::Parser;
use moru_madang::{seed, web, LocalStore};
use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "madang-yard", version, about = "모루 마당 웹 화면 서버 (대장간 앞 마당 보기)")]
struct Args {
    /// 데이터 디렉터리 (madang CLI와 같은 곳을 쓰면 같은 마당을 봅니다)
    #[arg(long, env = "MADANG_DIR", default_value = "madang-data")]
    dir: PathBuf,
    /// 열 주소. 인증이 없으니 밖으로 열지 마세요.
    #[arg(long, env = "MADANG_ADDR", default_value = "127.0.0.1:7878")]
    addr: SocketAddr,
    /// 마당이 비어 있으면 예시 일감([예시]로 시작)을 넣고 시작
    #[arg(long)]
    seed: bool,
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    let args = Args::parse();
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
    println!(
        "모루 마당을 열었습니다: http://{}  (데이터: {})",
        args.addr,
        store.file_path().display()
    );
    let app = web::router(web::shared(store));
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
