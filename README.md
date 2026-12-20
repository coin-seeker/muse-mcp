English | [한국어](README.ko.md)

# muse-mcp

Generate images and videos, continue chats, and download originals from [Muse](https://muse.ai) using your own account. This local stdio MCP server runs as `node server.ts` and controls the live web app through a dedicated Google Chrome profile per account.

## Disclaimer

This project is unofficial and isn't affiliated with Muse. Changes to the web app can break automation. Follow Muse's terms and use this software at your own risk.

## Features

- Submit a prompt with optional reference images, check progress, and request edits in the same chat.
- Track chats started on the website and save originals with metadata, SHA-256 hashes, and video posters.
- Check usage and choose an account or let the server select one. Chrome DevTools Protocol (CDP) ports default to `9400` for `main`, `9401` for `sub`, and `9402` onward for extra accounts.

## Requirements

- Node.js **24.2.0 or later** for native TypeScript stripping and `import.meta.main`, Git, and Bun or npm.
- Google Chrome and `lsof`. Put `ffprobe` and `ffmpeg` on `PATH` for media inspection and video posters.
- A Muse account for live use. The smoke test needs no sign-in or browser launch.

Tested on macOS. Linux may work with `MUSE_MCP_CHROME_PATH`; ownership checks rely on Chrome's `SingletonLock` symlink and `lsof`. Windows is untested.

## Install with your AI agent

Copy this prompt into your coding agent. You can also [read the guide](docs/llm-install.md) first.

```text
Install the muse-mcp MCP server for me by following this guide step by step:
https://raw.githubusercontent.com/coin-seeker/muse-mcp/main/docs/llm-install.md
Ask me before any step the guide marks as a human step (signing in to muse.ai).
```

## Manual install

```sh
git clone https://github.com/coin-seeker/muse-mcp.git ~/.local/share/mcp-servers/muse-mcp
cd ~/.local/share/mcp-servers/muse-mcp
bun install --frozen-lockfile
```

If you use npm, run `npm install` instead of the Bun command. This installs `@modelcontextprotocol/sdk`, `playwright` 1.66.0, and `zod`. Don't download a Playwright browser.

Run the smoke test from the checkout:

```sh
node scripts/call.ts muse_accounts '{"refresh":false,"includeUsage":false}'
```

Expect exit code `0` and JSON with `accounts` and `recommended`. On a fresh setup, `main` and `sub` both show `loggedIn: false`. Register `muse` below, restart your client, then sign in.

## Client configuration

Choose one example. Replace `/ABS/PATH/muse-mcp/server.ts` with the full path from `pwd` plus `/server.ts`. Merge the entry without replacing other servers. The `MUSE_MEDIA_DIR` override is optional. Use the same settings for the CLI and client.

### Claude Code

```bash
claude mcp add --scope user --transport stdio muse -- node /ABS/PATH/muse-mcp/server.ts
claude mcp list
```

To override the media folder, use this **instead of** the first command:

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

Check `opencode --version`. Use `~/.config/opencode/opencode.json` (or `.jsonc`) globally, or `opencode.json` / `.opencode/opencode.json` in a project. Omit `environment` to keep defaults.

V2 (current):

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

V1 (legacy):

```json
{ "mcp": { "muse": { "type": "local", "command": ["node", "/ABS/PATH/muse-mcp/server.ts"], "environment": { "MUSE_MEDIA_DIR": "/ABS/PATH/media" }, "enabled": true, "timeout": 360000 } } }
```

### Cursor

`~/.cursor/mcp.json` or project `.cursor/mcp.json` (`env` is optional):

```json
{ "mcpServers": { "muse": { "type": "stdio", "command": "node", "args": ["/ABS/PATH/muse-mcp/server.ts"], "env": { "MUSE_MEDIA_DIR": "/ABS/PATH/media" } } } }
```

### Claude Desktop

On macOS, open `~/Library/Application Support/Claude/claude_desktop_config.json` or Settings → Developer → Edit Config. Omit `env` to keep defaults.

```json
{ "mcpServers": { "muse": { "command": "node", "args": ["/ABS/PATH/muse-mcp/server.ts"], "env": { "MUSE_MEDIA_DIR": "/ABS/PATH/media" } } } }
```

GUI apps may not see your shell's `PATH`. Replace `node` with the absolute path from `which node`, such as `/opt/homebrew/bin/node`. Fully quit and relaunch after saving.

### Tool-call timeouts

Allow **at least 360 seconds** per call. `muse_login` can wait 290 seconds and `muse_check` can wait 180 seconds. Raising only the startup timeout won't help.

| Client | Tool-call timeout setting | Default | What to do |
|---|---|---|---|
| Claude Code | `MCP_TOOL_TIMEOUT` in ms, set for the `claude` process or in `~/.claude/settings.json` `env` | 100,000,000 ms | Nothing, unless you lowered it. Keep it at `360000` or more. |
| Codex CLI | `tool_timeout_sec` per server, in seconds | 60 s | Set `tool_timeout_sec = 360`. |
| OpenCode V2 | `mcp.servers.muse.timeout.execution` or `mcp.timeout.execution`, in ms | 12 hours | Nothing, unless you lowered it. |
| OpenCode V1 | Per-server `timeout` or `experimental.mcp_timeout`, in ms | 60,000 ms | Set `"timeout": 360000`. |
| Cursor | Not documented officially | - | - |
| Claude Desktop | Not documented officially | - | - |

## First sign-in

Call `muse_login` with `{"account":"main"}` in your client or run:

```sh
node scripts/call.ts muse_login '{"account":"main"}'
```

**Sign in yourself** at `https://muse.ai` in the Chrome window that opens. The default wait is 240 seconds (`timeoutSec`: 30 to 290). After successful sign-in, Chrome returns to headless mode by default. Agents must never enter credentials or verification codes, read cookies, or open profile directories.

## Tools

`?` marks optional arguments. The CLI uses these names directly. Some clients prefix them with the server name, so OpenCode shows `muse_muse_check`. Only the human operator decides when to log in, log out, or remove an account.

| Tool | Arguments | Behavior |
|---|---|---|
| `muse_accounts` | `account?, refresh?, includeUsage?` | Show sign-in status, expiry, and the recommended account. |
| `muse_login` | `account, timeoutSec?` | Operator only. Register a new name if needed and open the sign-in window. |
| `muse_logout` | `account` | Operator only. Sign out of the specified account. |
| `muse_remove_account` | `account` | Operator only. Delete an extra account's registration and Chrome profile, never `main` or `sub`. |
| `muse_usage` | `account?, refresh?` | Show weekly usage, extra tokens, and the exact reset time. By default, refresh stale data after five minutes. |
| `muse_generate` | `name, prompt, outputKind, referenceFiles?, account?, wait?` | Start a side chat and return the job ID, thread ID, account, and status. |
| `muse_list_threads` | `account?, query?, limit?, includeActivity?` | Search chats with activity by default. Limit: 1 to 50, default 30. |
| `muse_adopt_thread` | `account?, threadId, name?, outputKind?` | Track an existing chat or reuse its job ID. Defaults to `both`. |
| `muse_check` | `jobId, waitSec?, includeMedia?` | Check immediately or wait up to 180 seconds. Includes media by default. |
| `muse_iterate` | `jobId, prompt, referenceFiles?, outputKind?, wait?` | Submit an edit in the same account and side chat, keeping the previous output type by default. |
| `muse_pull` | `jobId?, account?, threadId?, mediaNames?, kind?, destDir?` | Download originals from a job or chat and return metadata and hashes. |
| `muse_list_thread_media` | `account?, threadId?, limit?` | List media names and types, defaulting to the `main` chat. |
| `muse_close` | `account?` | Close dedicated Chrome and its idle monitor for one account or all accounts. |

Usage comes from the Server Action response Muse loads when its settings dialog opens, not from on-screen text, so it works in any UI language. A changed response shape fails with `usage_parse_failed` instead of returning empty values. `weeklyResetsAt` is an exact ISO 8601 timestamp. `extraTokensRemaining` and `topupTotal` are token counts as shown in the Muse UI: the response's raw `topupBalance` and `topupTotal` multiplied by 25. `quotaStatus` is Muse's quota state, for example `SUFFICIENT`.

### Asynchronous workflow

1. Call `muse_generate` with `outputKind` set to `image`, `video`, or `both`. Save the returned `jobId`. Both generation and iteration reject `wait: true`.
2. Poll `muse_check` with that ID while generation is active. For `both`, wait for `done` even if an image appears first. Stop for `awaiting_input`, `quota_blocked`, or `failed` and review the response.
3. Call `muse_pull` with the ID and `kind` set to `image`, `video`, or `all` (default). For an edit, call `muse_iterate` and repeat the check and pull steps.

For chats started outside MCP, use `muse_list_threads` to find the `threadId`, then `muse_adopt_thread` → `muse_check` → `muse_pull`. A side chat has a UUID. The default `main` chat is read/pull-only and can't accept `muse_iterate`.

## CLI examples

`node scripts/call.ts <tool> '<json>'` starts the server and prints the tool's JSON. Replace `<jobId>` with the returned ID and run each command when ready.

```sh
node scripts/call.ts muse_generate '{"name":"coast","prompt":"Watercolor of a lighthouse at dawn","outputKind":"image"}'
node scripts/call.ts muse_check '{"jobId":"<jobId>","waitSec":180}'
node scripts/call.ts muse_pull '{"jobId":"<jobId>","kind":"image"}'
node scripts/call.ts muse_iterate '{"jobId":"<jobId>","prompt":"Add a sailboat"}'
```

## Environment variables

All settings are optional. `<state>` means the resolved `MUSE_STATE_DIR`.

| Variable | Default |
|---|---|
| `MUSE_STATE_DIR` | `~/.cache/muse-mcp` |
| `MUSE_MEDIA_DIR` | `~/.local/share/opencode-dashboard/muse-media` |
| `MUSE_MCP_CDP_PORT` | `9400` |
| `MUSE_MCP_SUB_CDP_PORT` | `9401` |
| `MUSE_MCP_PROFILE_DIR` | `<state>/chrome-profile` |
| `MUSE_MCP_SUB_PROFILE_DIR` | `<state>/chrome-profile-sub` |
| `MUSE_MCP_IDLE_MS` | `600000` |
| `MUSE_MCP_HEADLESS` | `1` (`0` or `1`) |
| `MUSE_MCP_CHROME_PATH` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` |
| `MUSE_AUTO_SWITCH_PATH` | `~/.local/share/opencode-dashboard/auto-switch.json` |

The author's optional opencode-dashboard integration uses this repo as a nested checkout and shares these paths. Standalone users can keep the defaults or point `MUSE_MEDIA_DIR` to a private folder. If the auto-switch file is missing, automatic selection is on with a 95% weekly threshold.

## Data and privacy

- By default, only sign-in opens a visible window. Playwright disconnects from CDP after each call. Dedicated Chrome stays available until idle for 10 minutes.
- Account state and cache files are stored outside the repo with mode `0600`. Tools mask account emails and never return raw account emails, cookies, passwords, or authentication tokens.
- Prompts and reference images go to Muse. Each `referenceFiles` entry must be a non-empty regular PNG, JPEG, WebP, or GIF file of at most 20 MiB. Keep local copies and outputs private.
- Under `MUSE_MEDIA_DIR`, job pulls record SHA-256 hashes and metadata in `runs/<jobId>/manifest.json`. Copies and video posters stay in `runs/<jobId>/assets/` even with a custom `destDir`. Direct pulls without a job default to `downloads/<account>/<threadId>/`.

## Troubleshooting

| Symptom | What to check |
|---|---|
| Server won't start | Check `node --version` in the client environment. Use Node.js 24.2.0 or later. |
| Media inspection or poster fails | Verify `ffprobe -version` and `ffmpeg -version` on the client's `PATH`. |
| Chrome won't launch | Set `MUSE_MCP_CHROME_PATH` to the Chrome executable, not the app folder. |
| CDP port conflict | Use distinct free ports from 1024 to 65535 and separate profiles. Ports 9377 to 9379, 9390, and 9395 to 9397 are reserved by sibling tools and rejected. |
| `wait: true` rejected | Omit `wait` and poll `muse_check` instead. |
| Client times out | Allow 360 seconds or more, shorten `waitSec`, or use the CLI for sign-in. |
| Signed out | Have the operator run `muse_login` again for the same account and profile. |

## License

[MIT](LICENSE)
