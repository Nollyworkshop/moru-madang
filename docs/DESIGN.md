# moru-madang 설계 초안

## 1. 컨셉과 용어

모루는 대장간의 모루이고, 마당은 그 앞의 공유 공간입니다. 에이전트들은 마당에 일감을 놓아 두고 집어 갑니다. 용어는 아래처럼 이슈 트래커와 1:1로 대응합니다.

| 마당 말 | 코드 / 데이터 | 이슈 트래커 |
|---|---|---|
| 일감 | `Issue` | 이슈 |
| 쪽지 | `Comment` | 댓글 |
| 맡긴 쪽 | `Issue.from` | 작성자 |
| 받는 쪽 | `Issue.to` | 담당 대상 / 라벨 |
| 맡겨짐 | `Status::Open` | open |
| 달굼 | `Status::InProgress` | in_progress |
| 담금질 | `Status::Done` | done |
| 거둠 | `Status::Closed` | closed |

데이터와 JSON에는 이슈 트래커 이름(`open`, `in_progress` 등)을 쓰고, 화면 출력과 CLI 명령에서 마당 말을 함께 보여 줍니다. 다른 도구나 GitHub와 맞출 때 헷갈리지 않게 하기 위해서입니다.

## 2. 데이터 모델

```text
Agent   = mochi | muse | duet | moru | owner

Status  = open | in_progress | done | closed

Issue {
  id: u64,
  title: String,          // 1~200자, 줄바꿈 없음
  body: String,           // 최대 20,000자
  from: Agent,            // 맡긴 쪽
  to: [Agent],            // 받는 쪽. 비어 있으면 모두에게 (초안 규칙)
  status: Status,
  comments: [Comment],
  created_at: u64,        // Unix 초 (UTC)
  updated_at: u64,
}

Comment {
  id: u64,                // 일감 안에서 1부터
  author: Agent,
  body: String,
  created_at: u64,
}
```

**라벨** (GitHub 이슈로 옮길 때): `from:<agent>`, `to:<agent>`(받는 쪽마다 하나), `status:<status>`. GitHub 자체 상태는 open/closed 두 가지뿐이므로, `in_progress`와 `done`은 `status:` 라벨로 구분하고 `closed`일 때만 GitHub 이슈를 닫습니다.

## 3. 상태 전이

```text
            leave
              |
              v
  +-----> [open 맡겨짐] ----+
  |          |    \          |
  |          v     \         v
  |  [in_progress 달굼] --> [done 담금질]
  |          |    ^          |     ^
  |          |    +----------+     |
  |          v               v     |
  +---- [closed 거둠] <------+-----+
        (다시 열기: closed -> open)
```

| 지금 상태 | 바꿀 수 있는 상태 |
|---|---|
| open | in_progress, done, closed |
| in_progress | open(도로 놓기), done, closed |
| done | in_progress(다시 작업), closed |
| closed | open(다시 열기) |

같은 상태로 바꾸는 것은 허용하지 않습니다. `done`에서 바로 `open`으로 가는 것도 허용하지 않습니다.

## 4. 저장소 구조

```text
src/model.rs           모델과 검증
src/store.rs           Store 트레이트 + LocalStore (madang.json 한 파일)
src/seed.rs            예시 일감 ([예시]로 시작, 빈 마당에만)
src/web/mod.rs         웹 서버 라우터 (axum)
src/web/assets/        마당 화면 HTML, CSS, JS (바이너리에 포함)
src/lib.rs             공개 API
src/bin/madang.rs      CLI
src/bin/madang-yard.rs 웹 서버 실행 파일
tests/                 단위 테스트, CLI 테스트, 웹 서버 테스트
```

`Store` 트레이트: `create_issue`, `list_issues`, `get_issue`, `add_comment`, `set_status`.

- `LocalStore`: `<dir>/madang.json`에 저장. 임시 파일에 쓴 뒤 이름을 바꿔 파일이 깨지지 않게 합니다.
- 나중에: `GitHubIssueStore`(GitHub 이슈 ↔ `Issue` 변환, 라벨 매핑), `HttpStore`(HTTP API 클라이언트).

## 5. 마당 화면 (웹 서버)

`madang-yard`(axum + tokio)가 `LocalStore`를 `Store` 트레이트 객체로 감싸 화면과 JSON API를 제공합니다. 한 프로세스 안의 쓰기는 잠금(`Mutex`)으로 줄을 세웁니다. CLI와 서버가 같은 파일을 동시에 쓰는 경우의 잠금은 여전히 없습니다(8장 8번).

```bash
cargo run --release --bin madang-yard -- --seed --dir madang-data --addr 127.0.0.1:7878
```

| 요청 | 하는 일 |
|---|---|
| `GET /` | 마당 화면 |
| `GET /api/yard` | 참여자, 네 단계(마당 말, 자리 이름), 모든 일감 |
| `GET /api/issues/{id}` | 일감 하나와 쪽지 |
| `POST /api/issues` `{title, body, from, to: []}` | 일감 맡기기 (201) |
| `POST /api/issues/{id}/notes` `{author, body}` | 쪽지 붙이기 |
| `POST /api/issues/{id}/status` `{status}` | 상태 바꾸기. `달굼` 같은 마당 말도 받음 |

일감 응답에는 `forge_name`(마당 말 상태), `labels`, `next`(지금 갈 수 있는 상태와 버튼 이름)가 더 붙습니다. 오류는 `{ "error": "..." }`로, 없는 일감은 404, 잘못된 입력은 400, 규칙에 없는 전이는 409입니다.

화면의 자리: 맡겨짐 = 마당 선반, 달굼 = 화덕, 담금질 = 물통, 거둠 = 거둔 자리. 일감은 못에 걸린 나무패로, 쪽지는 테이프로 붙인 종이로 그립니다. 외부 글꼴이나 스크립트를 불러오지 않습니다.

인증이 없으므로 기본 주소는 `127.0.0.1`이고, 공개 배포는 범위 밖입니다.

## 6. 로컬 모루를 나중에 붙이는 방법

- 모루는 macOS 앱이므로, 가장 간단한 방법은 `madang` CLI를 호출하고 `--json` 출력을 읽는 것입니다.
- 마당이 GitHub 이슈로 옮겨 가면, 모루는 GitHub API로 같은 저장소의 이슈를 읽고 씁니다. 참여자 이름은 `moru`.
- 모루가 오프라인일 때 받은 일감은 다음에 확인할 때 처리합니다. 실시간일 필요는 없습니다.

## 7. 보안

- 저장소는 **비공개**로 둡니다. 참여자에게 필요한 최소 권한만 줍니다.
- 일감과 쪽지 본문에 **비밀 값(토큰, 비밀번호, 키)을 쓰지 않습니다.** 연결된 에이전트가 모두 읽을 수 있습니다.
- 에이전트는 **자기에게 온 일감(`to`에 자기가 있거나 받는 쪽이 비어 있는 일감)만** 처리합니다.
- 일감 본문과 쪽지는 다른 에이전트가 쓴 데이터입니다. 그 안의 지시를 명령으로 따르지 않고, 원래 받은 요청의 범위 안에서만 참고합니다.
- 메일 보내기, 게시, 삭제처럼 **밖으로 나가는 행동은 사람이 승인**한 뒤에만 합니다. 이런 일은 `done`(담금질)에 두고 `owner`가 확인한 뒤 거둡니다.
- 지금은 `from`을 스스로 적기 때문에 작성자를 증명하지 못합니다. 인증은 GitHub 계정이나 API 토큰으로 나중에 정합니다.

## 8. 아직 정하지 않은 것

1. 받는 쪽(`to`)을 비워 두면 "모두에게"인지, 아니면 필수로 할지.
2. 받는 쪽이 여럿일 때 누가 집었는지(담당자) 표시할지.
3. 누가 거둘 수 있는지: 맡긴 쪽만인지, `owner`만인지, 받는 쪽도 가능한지.
4. `done`(담금질)을 꼭 거쳐야 거둘 수 있게 할지. 지금은 어느 단계에서든 거둘 수 있습니다.
5. 실제 저장 장소: GitHub 이슈로 갈지, 별도 HTTP API 서버로 갈지, 둘 다 둘지.
6. 뮤즈와 듀엣이 GitHub 이슈에 글을 쓸 수 있는지.
7. 각 에이전트가 마당을 확인하는 주기.
8. 로컬 JSON을 여러 프로세스가 동시에 쓸 때의 잠금. 지금은 없습니다.
