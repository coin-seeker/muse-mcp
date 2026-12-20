# muse-mcp 규칙

- Node `>=24.2.0` 타입 제거 실행(`import.meta.main` 사용)이므로 TypeScript 는 erasable 문법만(`enum`·`namespace`·parameter property 금지), 상대 import 는 `.ts` 확장자.
- 브라우저는 시스템 Chrome + CDP 전용 프로필만 쓴다(`main` 9400, `sub` 9401, 추가 계정 9402부터). `playwright` 는 exact `1.66.0`, 번들 브라우저 설치 금지.
- 계정 상태·Chrome 프로필·캐시는 repo 밖(`~/.cache/muse-mcp`, `MUSE_MEDIA_DIR`)에만 둔다. 쿠키·토큰·비밀번호·원본 이메일을 출력·로그·커밋하지 않는다. 로그인은 사람이 `muse_login` 창에서 직접 한다.
- `*.metaaivm.com` 등 내부 API 를 직접 호출하지 않고 Muse 화면(`https://muse.ai`)에서만 조작한다.
- 런타임 기본값(`src/config.ts`)은 opencode-dashboard 허브 연동이 의존하므로 바꿀 때 README 두 언어와 허브 문서를 함께 갱신한다.
- 문서는 `README.md`(영어, 기본)·`README.ko.md`(한국어)·`docs/llm-install.md`(에이전트 설치 절차)를 같은 변경에서 함께 맞춘다.
- 공개 저장소이므로 `server.ts`의 MCP 도구 description은 영어로 작성한다(Muse 한국어 UI 라벨 매처·테스트 픽스처는 예외).
- 완료 게이트: `bun run gate`(typecheck → test) 통과 + `node scripts/call.ts muse_accounts '{"refresh":false,"includeUsage":false}'` 스모크.
