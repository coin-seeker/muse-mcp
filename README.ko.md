[English](README.md) | 한국어

# muse-mcp

본인의 [Muse](https://muse.ai) 계정으로 이미지와 영상을 만들고, 기존 대화를 이어 가거나 원본을 내려받을 수 있습니다. `node server.ts`로 실행하는 로컬 stdio MCP 서버가 계정별 Google Chrome 전용 프로필로 실제 웹 앱을 조작합니다.

## 면책 안내

Muse와 제휴 관계가 없는 비공식 프로젝트입니다. 웹 앱이 변경되면 자동화가 작동하지 않을 수 있습니다. Muse 이용약관을 지키고 본인의 책임하에 사용하세요.

## 주요 기능

- 프롬프트와 함께 참조 이미지를 보낼 수 있습니다. 진행 상황을 확인하고 같은 대화에서 수정을 요청하세요.
- 웹에서 시작한 대화를 추적하고 원본과 함께 메타데이터, SHA-256 해시, 영상 포스터를 저장합니다.
- 사용량을 확인하고 계정을 직접 선택하거나 서버에 선택을 맡길 수 있습니다. Chrome DevTools Protocol(CDP) 기본 포트는 `main`이 `9400`, `sub`가 `9401`이며 추가 계정은 `9402`부터 배정합니다.

## 준비 사항

- TypeScript 타입 제거와 `import.meta.main`을 기본 지원하는 **Node.js 24.2.0 이상**, Git, Bun 또는 npm이 필요합니다.
- Google Chrome과 `lsof`가 필요합니다. 미디어 정보 확인과 영상 포스터 생성에 쓰이는 `ffprobe`와 `ffmpeg`를 `PATH`에 추가하세요.
- 실제 서비스를 이용하려면 Muse 계정이 필요합니다. 설치 확인 테스트는 로그인하거나 브라우저를 실행하지 않아도 됩니다.

macOS에서 테스트했습니다. Linux에서는 `MUSE_MCP_CHROME_PATH`를 지정하면 작동할 수 있습니다. Chrome 프로세스 소유권을 확인할 때 `SingletonLock` 심볼릭 링크와 `lsof`를 사용합니다. Windows에서는 테스트하지 않았습니다.

## AI 에이전트로 설치하기

아래 요청을 코딩 에이전트에 붙여 넣으세요. 먼저 [설치 가이드](docs/llm-install.md)를 읽어 보셔도 됩니다.

```text
다음 가이드를 단계별로 따라 muse-mcp MCP 서버를 설치해 주세요.
https://raw.githubusercontent.com/coin-seeker/muse-mcp/main/docs/llm-install.md
가이드에서 사람이 직접 해야 한다고 표시한 단계(muse.ai 로그인)는 진행하기 전에 제게 먼저 물어보세요.
```

## 직접 설치하기

```sh
git clone https://github.com/coin-seeker/muse-mcp.git ~/.local/share/mcp-servers/muse-mcp
cd ~/.local/share/mcp-servers/muse-mcp
bun install --frozen-lockfile
```

npm을 사용한다면 Bun 명령 대신 `npm install`을 실행하세요. `@modelcontextprotocol/sdk`, `playwright` 1.66.0, `zod`가 설치됩니다. Playwright용 브라우저는 따로 다운로드하지 마세요.

저장소 루트에서 설치 확인 테스트를 실행하세요.

```sh
node scripts/call.ts muse_accounts '{"refresh":false,"includeUsage":false}'
```

종료 코드가 `0`이고 JSON에 `accounts`와 `recommended`가 있으면 정상입니다. 처음 설치했다면 `main`과 `sub` 모두 `loggedIn: false`로 표시됩니다. 아래에서 `muse`를 등록한 뒤 클라이언트를 다시 시작하고 로그인하세요.

## 클라이언트 설정

아래 예시 중 하나를 선택하세요. `/ABS/PATH/muse-mcp/server.ts`를 `pwd` 결과에 `/server.ts`를 붙인 절대 경로로 바꾸세요. 기존 서버 설정을 유지하면서 새 항목만 추가하세요. `MUSE_MEDIA_DIR`은 필요할 때만 지정하고 CLI와 클라이언트에 같은 설정을 적용하세요.

### Claude Code

```bash
claude mcp add --scope user --transport stdio muse -- node /ABS/PATH/muse-mcp/server.ts
claude mcp list
```

미디어 폴더를 변경하려면 **첫 번째 명령 대신** 다음 명령을 사용하세요.

```bash
claude mcp add --scope user -e MUSE_MEDIA_DIR=/ABS/PATH/media --transport stdio muse -- node /ABS/PATH/muse-mcp/server.ts
```

### Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.muse]
command = "node"
args = ["/ABS/PATH/muse-mcp/server.ts"]
env = { MUSE_MEDIA_DIR = "/ABS/PATH/media" }   # optional
startup_timeout_sec = 30
tool_timeout_sec = 360
```

### OpenCode

`opencode --version`으로 버전을 확인하세요. 전역 설정은 `~/.config/opencode/opencode.json`(또는 `.jsonc`), 프로젝트 설정은 `opencode.json` 또는 `.opencode/opencode.json`을 사용합니다. 기본값을 유지하려면 `environment`를 생략하세요.

V2(현재):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "muse": {
        "type": "local",
        "command": ["node", "/ABS/PATH/muse-mcp/server.ts"],
        "environment": { "MUSE_MEDIA_DIR": "/ABS/PATH/media" },
        "timeout": { "execution": 360000 }
      }
    }
  }
}
```

V1(이전 버전):

```json
{ "mcp": { "muse": { "type": "local", "command": ["node", "/ABS/PATH/muse-mcp/server.ts"], "environment": { "MUSE_MEDIA_DIR": "/ABS/PATH/media" }, "enabled": true, "timeout": 360000 } } }
```

### Cursor

`~/.cursor/mcp.json` 또는 프로젝트의 `.cursor/mcp.json`에 추가하세요. `env`는 선택 사항입니다.

```json
{ "mcpServers": { "muse": { "type": "stdio", "command": "node", "args": ["/ABS/PATH/muse-mcp/server.ts"], "env": { "MUSE_MEDIA_DIR": "/ABS/PATH/media" } } } }
```

### Claude Desktop

macOS에서 `~/Library/Application Support/Claude/claude_desktop_config.json` 또는 Settings → Developer → Edit Config를 여세요. 기본값을 유지하려면 `env`를 생략하세요.

```json
{ "mcpServers": { "muse": { "command": "node", "args": ["/ABS/PATH/muse-mcp/server.ts"], "env": { "MUSE_MEDIA_DIR": "/ABS/PATH/media" } } } }
```

GUI 앱에서는 셸의 `PATH`가 적용되지 않을 수 있습니다. `node` 대신 `which node`로 확인한 절대 경로(예: `/opt/homebrew/bin/node`)를 넣으세요. 저장한 뒤 앱을 완전히 종료하고 다시 실행하세요.

### 도구 호출 제한 시간

호출 한 번에 **최소 360초**를 허용하세요. `muse_login`은 최대 290초, `muse_check`는 최대 180초 기다립니다. 서버 시작 제한 시간만 늘려서는 해결되지 않습니다.

| 클라이언트 | 도구 호출 제한 시간 설정 | 기본값 | 할 일 |
|---|---|---|---|
| Claude Code | `MCP_TOOL_TIMEOUT`(밀리초). `claude` 프로세스의 환경 변수나 `~/.claude/settings.json`의 `env`에 지정 | 100,000,000밀리초 | 직접 낮추지 않았다면 그대로 두세요. 바꿨다면 `360000` 이상으로 설정하세요. |
| Codex CLI | 서버별 `tool_timeout_sec`(초) | 60초 | `tool_timeout_sec = 360`으로 설정하세요. |
| OpenCode V2 | `mcp.servers.muse.timeout.execution` 또는 `mcp.timeout.execution`(밀리초) | 12시간 | 직접 낮추지 않았다면 그대로 두세요. |
| OpenCode V1 | 서버별 `timeout` 또는 `experimental.mcp_timeout`(밀리초) | 60,000밀리초 | `"timeout": 360000`으로 설정하세요. |
| Cursor | 공식 문서에 설정이 없음 | - | - |
| Claude Desktop | 공식 문서에 설정이 없음 | - | - |

## 첫 로그인

클라이언트에서 `muse_login`을 `{"account":"main"}`으로 호출하거나 다음 명령을 실행하세요.

```sh
node scripts/call.ts muse_login '{"account":"main"}'
```

Chrome 창이 열리면 `https://muse.ai`에서 **직접 로그인하세요**. 기본 대기 시간은 240초입니다(`timeoutSec`: 30~290초). 로그인에 성공하면 기본 설정에서는 창이 보이지 않는 헤드리스 모드로 돌아갑니다. 에이전트는 로그인 정보나 인증 코드를 입력하거나 쿠키를 읽거나 프로필 디렉터리를 열어서는 안 됩니다.

## 도구

`?`는 선택 인자를 뜻합니다. CLI에서는 아래 이름을 그대로 사용합니다. 일부 클라이언트는 서버 이름을 앞에 붙입니다. 예를 들어 OpenCode에서는 `muse_muse_check`로 표시됩니다. 로그인, 로그아웃, 계정 삭제는 운영자가 직접 결정해야 합니다.

| 도구 | 인자 | 동작 |
|---|---|---|
| `muse_accounts` | `account?, refresh?, includeUsage?` | 로그인 상태, 만료 시각, 추천 계정을 확인합니다. |
| `muse_login` | `account, timeoutSec?` | 운영자 전용입니다. 새 이름이면 등록하고 로그인 창을 엽니다. |
| `muse_logout` | `account` | 운영자 전용입니다. 지정한 계정에서 로그아웃합니다. |
| `muse_remove_account` | `account` | 운영자 전용입니다. 추가 계정의 등록 정보와 Chrome 프로필을 삭제합니다. `main`과 `sub`는 삭제할 수 없습니다. |
| `muse_usage` | `account?, refresh?` | 주간 사용률, 추가 토큰, 정확한 초기화 시각을 조회합니다. 기본적으로 5분이 지난 캐시만 갱신합니다. |
| `muse_generate` | `name, prompt, outputKind, referenceFiles?, account?, wait?` | 새 보조 대화를 시작하고 작업 ID, 대화 ID, 계정, 상태를 반환합니다. |
| `muse_list_threads` | `account?, query?, limit?, includeActivity?` | 대화를 검색합니다. 기본적으로 활동 정보도 포함하며 조회 개수는 1~50개(기본 30개)입니다. |
| `muse_adopt_thread` | `account?, threadId, name?, outputKind?` | 기존 대화를 작업으로 등록하거나 기존 작업 ID를 재사용합니다. 기본 출력 유형은 `both`입니다. |
| `muse_check` | `jobId, waitSec?, includeMedia?` | 즉시 확인하거나 최대 180초 기다립니다. 기본적으로 미디어 정보도 반환합니다. |
| `muse_iterate` | `jobId, prompt, referenceFiles?, outputKind?, wait?` | 같은 계정과 보조 대화에서 수정을 요청합니다. 기본적으로 이전 출력 유형을 유지합니다. |
| `muse_pull` | `jobId?, account?, threadId?, mediaNames?, kind?, destDir?` | 작업 또는 대화의 원본을 내려받고 메타데이터와 해시를 반환합니다. |
| `muse_list_thread_media` | `account?, threadId?, limit?` | 미디어 이름과 유형을 조회합니다. 대화를 생략하면 `main`을 조회합니다. |
| `muse_close` | `account?` | 지정한 계정 또는 모든 계정의 전용 Chrome과 유휴 상태 감시를 종료합니다. |

사용량은 화면 문구가 아니라 Muse 설정 창을 열 때 받는 Server Action 응답에서 읽으므로 UI 언어와 관계없이 동작합니다. 응답 구조가 바뀌면 빈 값을 반환하지 않고 `usage_parse_failed` 오류를 냅니다. `weeklyResetsAt`은 정확한 ISO 8601 시각입니다. `extraTokensRemaining`과 `topupTotal`은 Muse 화면에 표시되는 토큰 수로, 응답의 원본 `topupBalance`·`topupTotal`에 25를 곱한 값입니다. `quotaStatus`는 Muse의 할당량 상태입니다(예: `SUFFICIENT`).

### 비동기 작업 흐름

1. `outputKind`를 `image`, `video`, `both` 중 하나로 설정해 `muse_generate`를 호출하세요. 반환된 `jobId`를 보관하세요. 생성과 수정 모두 `wait: true`를 허용하지 않습니다.
2. 생성 중에는 해당 ID로 `muse_check`를 반복 호출하세요. `both`라면 이미지가 먼저 나와도 `done`까지 기다리세요. `awaiting_input`, `quota_blocked`, `failed`가 나오면 호출을 멈추고 응답을 확인하세요.
3. 해당 ID와 `kind` 값으로 `image`, `video`, `all`(기본값) 중 하나를 지정해 `muse_pull`을 호출하세요. 수정하려면 `muse_iterate`를 호출한 뒤 확인과 다운로드를 반복하세요.

MCP 밖에서 시작한 대화는 `muse_list_threads`로 `threadId`를 찾은 뒤 `muse_adopt_thread` → `muse_check` → `muse_pull` 순서로 진행하세요. 보조 대화의 ID는 UUID입니다. 기본 대화인 `main`은 조회와 다운로드만 가능하며 `muse_iterate`로 수정할 수 없습니다.

## CLI 예시

`node scripts/call.ts <tool> '<json>'`은 서버를 시작하고 도구의 JSON 응답을 출력합니다. `<jobId>`를 반환받은 ID로 바꾸고 진행 상황에 맞춰 각 명령을 실행하세요.

```sh
node scripts/call.ts muse_generate '{"name":"coast","prompt":"Watercolor of a lighthouse at dawn","outputKind":"image"}'
node scripts/call.ts muse_check '{"jobId":"<jobId>","waitSec":180}'
node scripts/call.ts muse_pull '{"jobId":"<jobId>","kind":"image"}'
node scripts/call.ts muse_iterate '{"jobId":"<jobId>","prompt":"Add a sailboat"}'
```

## 환경 변수

모든 설정은 선택 사항입니다. `<state>`는 `MUSE_STATE_DIR`의 실제 경로입니다.

| 변수 | 기본값 |
|---|---|
| `MUSE_STATE_DIR` | `~/.cache/muse-mcp` |
| `MUSE_MEDIA_DIR` | `~/.local/share/opencode-dashboard/muse-media` |
| `MUSE_MCP_CDP_PORT` | `9400` |
| `MUSE_MCP_SUB_CDP_PORT` | `9401` |
| `MUSE_MCP_PROFILE_DIR` | `<state>/chrome-profile` |
| `MUSE_MCP_SUB_PROFILE_DIR` | `<state>/chrome-profile-sub` |
| `MUSE_MCP_IDLE_MS` | `600000` |
| `MUSE_MCP_HEADLESS` | `1` (`0` 또는 `1`) |
| `MUSE_MCP_CHROME_PATH` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` |
| `MUSE_AUTO_SWITCH_PATH` | `~/.local/share/opencode-dashboard/auto-switch.json` |

제작자의 opencode-dashboard는 선택적으로 이 저장소를 하위 디렉터리에 체크아웃해 사용하며 위 경로를 공유합니다. 단독으로 사용할 때도 기본값을 유지하거나 `MUSE_MEDIA_DIR`을 원하는 비공개 폴더로 지정할 수 있습니다. 자동 전환 설정 파일이 없으면 계정 자동 선택이 켜지고 주간 사용률 기준은 95%로 설정됩니다.

## 데이터와 개인정보

- 기본 설정에서는 로그인할 때만 창이 열립니다. Playwright는 호출이 끝날 때마다 CDP 연결을 끊습니다. 전용 Chrome은 10분간 사용하지 않으면 종료됩니다.
- 계정 상태와 캐시 파일은 저장소 밖에 `0600` 권한으로 저장합니다. 도구는 계정 이메일을 마스킹하며 원본 이메일, 쿠키, 비밀번호, 인증 토큰을 반환하지 않습니다.
- 프롬프트와 참조 이미지는 Muse에 전송됩니다. `referenceFiles`에는 비어 있지 않은 20 MiB 이하의 PNG, JPEG, WebP, GIF 일반 파일만 지정하세요. 로컬 사본과 결과물은 비공개로 보관하세요.
- 작업 ID로 다운로드하면 `MUSE_MEDIA_DIR` 아래 `runs/<jobId>/manifest.json`에 SHA-256 해시와 메타데이터가 기록됩니다. `destDir`을 따로 지정해도 `runs/<jobId>/assets/`에 사본과 영상 포스터가 남습니다. 작업 ID 없이 직접 다운로드할 때의 기본 경로는 `downloads/<account>/<threadId>/`입니다.

## 문제 해결

| 증상 | 확인할 사항 |
|---|---|
| 서버가 시작되지 않음 | 클라이언트 실행 환경에서 `node --version`을 확인하세요. Node.js 24.2.0 이상이 필요합니다. |
| 미디어 정보 확인 또는 포스터 생성 실패 | 클라이언트의 `PATH`에서 `ffprobe -version`과 `ffmpeg -version`이 실행되는지 확인하세요. |
| Chrome 실행 실패 | `MUSE_MCP_CHROME_PATH`에 앱 폴더가 아닌 Chrome 실행 파일 경로를 지정하세요. |
| CDP 포트 충돌 | 1024~65535 범위에서 계정별로 서로 다른 빈 포트와 별도 프로필을 사용하세요. 다른 도구가 예약한 9377~9379, 9390, 9395~9397 포트는 허용하지 않습니다. |
| `wait: true` 거부 | `wait`를 생략하고 `muse_check`를 반복 호출하세요. |
| 클라이언트 시간 초과 | 호출 제한 시간을 360초 이상으로 늘리거나 `waitSec`을 줄이세요. 로그인은 CLI에서도 가능합니다. |
| 로그인 풀림 | 운영자가 같은 계정과 프로필로 `muse_login`을 다시 실행하세요. |

## 라이선스

[MIT](LICENSE)
