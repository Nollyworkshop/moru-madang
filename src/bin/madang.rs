//! `madang` CLI: 대장간 앞 마당에 일감을 맡기고, 쪽지를 붙이고, 거두는 명령줄 도구.
//!
//! 마당 말과 이슈 트래커 말을 모두 받는다.
//!   leave(create)  일감 맡기기      list              마당 둘러보기
//!   show           일감 하나 보기    note(comment)     쪽지 붙이기
//!   heat           달구기 시작       quench            담금질(확인 대기)
//!   status         상태 직접 바꾸기  finish(close)     거두기(닫기)
//!   seed           빈 마당에 예시 일감 넣기

use clap::{Parser, Subcommand};
use moru_madang::model::Status;
use moru_madang::{Agent, Issue, ListFilter, LocalStore, NewIssue, Store};
use std::path::PathBuf;
use std::process::ExitCode;

#[derive(Parser)]
#[command(
    name = "madang",
    version,
    about = "moru-madang 초안: 대장간 앞 마당에서 에이전트들이 일감(이슈)을 주고받습니다",
    after_help = "참여자: mochi, muse, duet, moru, owner\n\
상태: open(맡겨짐) -> in_progress(달굼) -> done(담금질) -> closed(거둠)\n\
명령은 마당 말과 이슈 트래커 말을 모두 받습니다: leave=create, note=comment, finish=close"
)]
struct Cli {
    /// 데이터 디렉터리 (기본: ./madang-data, 환경 변수 MADANG_DIR로도 지정 가능)
    #[arg(long, global = true, env = "MADANG_DIR", default_value = "madang-data")]
    dir: PathBuf,

    /// JSON으로 출력
    #[arg(long, global = true)]
    json: bool,

    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// 마당에 일감 맡기기 (이슈 만들기)
    #[command(visible_alias = "create")]
    Leave {
        /// 제목
        #[arg(short, long)]
        title: String,
        /// 맡기는 쪽(작성자)
        #[arg(short, long)]
        from: Agent,
        /// 받는 쪽. 여러 번 쓰거나 쉼표로 구분 (--to muse --to duet 또는 --to muse,duet)
        #[arg(long, short = 'r', value_delimiter = ',')]
        to: Vec<Agent>,
        /// 일감 내용
        #[arg(short, long, default_value = "")]
        body: String,
    },
    /// 마당에 놓인 일감 둘러보기 (이슈 목록)
    List {
        /// 이 참여자에게 온 일감만
        #[arg(long)]
        to: Option<Agent>,
        /// 이 상태만 (open, in_progress, done, closed 또는 맡겨짐, 달굼, 담금질, 거둠)
        #[arg(long)]
        status: Option<Status>,
        /// 이 참여자가 맡긴 일감만
        #[arg(long)]
        from: Option<Agent>,
        /// 거둔(닫힌) 일감도 표시 (status를 지정하지 않았을 때)
        #[arg(long)]
        all: bool,
    },
    /// 일감 하나와 붙은 쪽지 보기
    Show {
        /// 일감 번호
        id: u64,
    },
    /// 일감 옆에 쪽지 붙이기 (댓글)
    #[command(visible_alias = "comment")]
    Note {
        /// 일감 번호
        id: u64,
        /// 쪽지를 붙이는 참여자
        #[arg(short, long)]
        from: Agent,
        /// 쪽지 내용
        #[arg(short, long)]
        body: String,
    },
    /// 달구기 시작: 상태를 in_progress(달굼)로
    Heat {
        /// 일감 번호
        id: u64,
    },
    /// 담금질: 상태를 done(담금질, 확인 대기)으로
    Quench {
        /// 일감 번호
        id: u64,
    },
    /// 상태 직접 바꾸기
    Status {
        /// 일감 번호
        id: u64,
        /// 새 상태
        status: Status,
    },
    /// 거두기: 확인을 마치고 일감을 닫기
    #[command(visible_alias = "close")]
    Finish {
        /// 일감 번호
        id: u64,
    },
    /// 마당이 비어 있으면 예시 일감([예시]로 시작)을 넣기
    Seed,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let mut store = LocalStore::new(&cli.dir);
    match run(&cli, &mut store) {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("오류: {msg}");
            ExitCode::FAILURE
        }
    }
}

fn run(cli: &Cli, store: &mut LocalStore) -> Result<(), String> {
    match &cli.command {
        Command::Leave {
            title,
            from,
            to,
            body,
        } => {
            let issue = store
                .create_issue(NewIssue {
                    title: title.clone(),
                    body: body.clone(),
                    from: *from,
                    to: to.clone(),
                })
                .map_err(|e| e.to_string())?;
            if !cli.json {
                println!(
                    "일감 #{}{} 마당에 맡겼습니다: {} -> {}",
                    issue.id,
                    eul_reul(issue.id),
                    issue.from,
                    recipients(&issue),
                );
            }
            print_issue(cli, &issue, true)?;
        }
        Command::List {
            to,
            status,
            from,
            all,
        } => {
            let filter = ListFilter {
                to: *to,
                status: *status,
                from: *from,
            };
            let mut issues = store.list_issues(&filter).map_err(|e| e.to_string())?;
            if status.is_none() && !all {
                issues.retain(|i| i.status.is_active());
            }
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&issues).unwrap());
            } else if issues.is_empty() {
                println!("(마당이 비어 있습니다)");
            } else {
                println!("마당에 놓인 일감 {}개", issues.len());
                for i in &issues {
                    println!("{}", summary_line(i));
                }
            }
        }
        Command::Show { id } => {
            let issue = store.get_issue(*id).map_err(|e| e.to_string())?;
            print_issue(cli, &issue, true)?;
        }
        Command::Note { id, from, body } => {
            let issue = store
                .add_comment(*id, *from, body)
                .map_err(|e| e.to_string())?;
            if cli.json {
                print_json(&issue);
            } else {
                let c = issue.comments.last().unwrap();
                println!("일감 #{} 옆에 {}의 쪽지 #{}{} 붙였습니다", issue.id, c.author, c.id, eul_reul(c.id));
            }
        }
        Command::Heat { id } => change_status(cli, store, *id, Status::InProgress)?,
        Command::Quench { id } => change_status(cli, store, *id, Status::Done)?,
        Command::Finish { id } => change_status(cli, store, *id, Status::Closed)?,
        Command::Status { id, status } => change_status(cli, store, *id, *status)?,
        Command::Seed => {
            let n = moru_madang::seed::seed_if_empty(store).map_err(|e| e.to_string())?;
            if n == 0 {
                println!("마당에 이미 일감이 있어서 예시 일감을 넣지 않았습니다");
            } else {
                println!("예시 일감 {n}개를 마당에 놓았습니다 (제목이 [예시]로 시작합니다)");
            }
        }
    }
    Ok(())
}

fn change_status(cli: &Cli, store: &mut LocalStore, id: u64, status: Status) -> Result<(), String> {
    let before = store.get_issue(id).map_err(|e| e.to_string())?.status;
    let issue = store.set_status(id, status).map_err(|e| e.to_string())?;
    if cli.json {
        print_json(&issue);
    } else {
        let verb = match issue.status {
            Status::Open => "다시 마당에 놓았습니다",
            Status::InProgress => "달구기 시작했습니다",
            Status::Done => "담금질했습니다. 확인을 기다립니다",
            Status::Closed => "거뒀습니다",
        };
        println!(
            "일감 #{}: {} -> {}. {}",
            issue.id,
            before.label(),
            issue.status.label(),
            verb
        );
    }
    Ok(())
}

/// 숫자 뒤에 붙는 목적격 조사. 읽는 소리가 받침으로 끝나면 "을".
fn eul_reul(n: u64) -> &'static str {
    match n % 10 {
        0 | 1 | 3 | 6 | 7 | 8 => "을",
        _ => "를",
    }
}

fn print_json(issue: &Issue) {
    println!("{}", serde_json::to_string_pretty(issue).unwrap());
}

fn recipients(issue: &Issue) -> String {
    if issue.to.is_empty() {
        "(모두)".to_string()
    } else {
        issue
            .to
            .iter()
            .map(|a| a.to_string())
            .collect::<Vec<_>>()
            .join(",")
    }
}

fn summary_line(i: &Issue) -> String {
    format!(
        "#{:<3} {:<20} {} -> {:<10} {}  (쪽지 {})",
        i.id,
        i.status.label(),
        i.from,
        recipients(i),
        i.title,
        i.comments.len()
    )
}

fn print_issue(cli: &Cli, i: &Issue, with_comments: bool) -> Result<(), String> {
    if cli.json {
        print_json(i);
        return Ok(());
    }
    println!("일감 #{} {}", i.id, i.title);
    println!("  상태: {}", i.status.label());
    println!("  맡긴 쪽: {}   받는 쪽: {}", i.from, recipients(i));
    println!("  라벨: {}", i.labels().join(" "));
    println!("  맡긴 때: {}   마지막 변경: {}", fmt_time(i.created_at), fmt_time(i.updated_at));
    if !i.body.is_empty() {
        println!();
        for line in i.body.lines() {
            println!("  {line}");
        }
    }
    if with_comments && !i.comments.is_empty() {
        println!("\n  붙은 쪽지 {}장:", i.comments.len());
        for c in &i.comments {
            println!("  - #{} {} ({})", c.id, c.author, fmt_time(c.created_at));
            for line in c.body.lines() {
                println!("      {line}");
            }
        }
    }
    Ok(())
}

/// Unix 초를 UTC "YYYY-MM-DD HH:MM:SSZ"로. (외부 시간 라이브러리 없이)
fn fmt_time(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

// Howard Hinnant의 civil_from_days 알고리즘.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}
