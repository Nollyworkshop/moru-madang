//! CLI 명령과 별칭이 동작하는지 확인한다.
use std::path::PathBuf;
use std::process::Command;

fn madang(dir: &PathBuf, args: &[&str]) -> (bool, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_madang"))
        .arg("--dir")
        .arg(dir)
        .args(args)
        .output()
        .expect("madang 실행");
    let text = String::from_utf8_lossy(&out.stdout).to_string()
        + &String::from_utf8_lossy(&out.stderr);
    (out.status.success(), text)
}

#[test]
fn forge_commands_and_plain_aliases_work_the_same() {
    let dir = std::env::temp_dir().join(format!("moru-madang-cli-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);

    let (ok, out) = madang(&dir, &["leave", "-t", "첫 일감", "-f", "owner", "-r", "mochi"]);
    assert!(ok, "{out}");
    assert!(out.contains("open(맡겨짐)"), "{out}");

    let (ok, _) = madang(&dir, &["create", "-t", "둘째 일감", "-f", "mochi", "--to", "muse"]);
    assert!(ok);

    let (ok, out) = madang(&dir, &["comment", "1", "-f", "mochi", "-b", "별칭으로 단 쪽지"]);
    assert!(ok, "{out}");
    let (ok, out) = madang(&dir, &["heat", "1"]);
    assert!(ok && out.contains("in_progress(달굼)"), "{out}");
    let (ok, out) = madang(&dir, &["quench", "1"]);
    assert!(ok && out.contains("done(담금질)"), "{out}");
    let (ok, out) = madang(&dir, &["finish", "1"]);
    assert!(ok && out.contains("closed(거둠)"), "{out}");

    // 기본 목록은 거둔 일감을 숨긴다
    let (ok, out) = madang(&dir, &["list"]);
    assert!(ok && out.contains("둘째 일감") && !out.contains("첫 일감"), "{out}");
    let (ok, out) = madang(&dir, &["list", "--status", "거둠"]);
    assert!(ok && out.contains("첫 일감"), "{out}");

    let (ok, out) = madang(&dir, &["show", "1"]);
    assert!(ok && out.contains("별칭으로 단 쪽지"), "{out}");

    let _ = std::fs::remove_dir_all(&dir);
}
