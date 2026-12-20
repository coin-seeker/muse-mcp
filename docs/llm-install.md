# Install muse-mcp for a local MCP client

Install the stdio server under the name `muse`. Use the user's Google Chrome installation. No Playwright browser download, build step, or Muse API key is needed.

## Rules for the agent

- Never ask for or enter credentials or two-factor codes. Never read cookies, open Chrome profile directories, or inspect the sign-in window. Leave authentication to the human.
- Stop and report missing prerequisites or failed commands. Ask which client and scope to configure if several are available, and ask before proceeding if the install directory is unclear.
- Before changing an existing client config, including through a CLI, back it up with `cp "$f" "$f.bak.$(date +%Y%m%d%H%M%S)"`, where `f` is the actual config path. Keep backups private. If the target is uncertain, stop and ask. Merge only the `muse` entry without removing or reformatting other servers, settings, or comments. Never print unrelated config values.
- Never publish, push, or upload anything. Don't generate media, log out, or remove accounts during installation. Don't restart the user's client yourself.

## Step 1: Check prerequisites

Run these checks individually. Verify versions, not just command availability.

```sh
uname -s
node --version
which node
ffmpeg -version
ffprobe -version
command -v lsof
git --version
if command -v bun >/dev/null; then bun --version; else npm --version; fi
chrome="${MUSE_MCP_CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
test -x "$chrome"
```

Require Node.js **>= 24.2.0**, Git, Bun or npm, `ffmpeg`, `ffprobe`, `lsof`, and an executable Google Chrome binary. Check the binary without launching it. On macOS, use the default above unless overridden. Linux may work with `MUSE_MCP_CHROME_PATH` set to the absolute executable path and Chrome's `SingletonLock` symlink available. Windows is untested. Don't assume these shell commands work there.

## Step 2: Choose the install directory

Use the default unless the user specifies another path. Keep `dir` available across steps.

```sh
dir="$HOME/.local/share/mcp-servers/muse-mcp"
```

If the path exists, verify it's the root of a clean checkout of `coin-seeker/muse-mcp` on `main` with the expected upstream. Check Git metadata without exposing credentials. Stop for an unrelated directory, local changes, or an unexpected remote or branch. For a verified checkout, update it and skip the clone in Step 3:

```sh
git -C "$dir" pull --ff-only
```

## Step 3: Clone and install

Only for a new installation:

```sh
mkdir -p "$(dirname "$dir")"
git clone https://github.com/coin-seeker/muse-mcp.git "$dir"
```

For both new and updated installations:

```sh
cd "$dir"
if command -v bun >/dev/null; then bun install --frozen-lockfile; else npm install; fi
pwd -P
```

Record the absolute checkout path and append `/server.ts` for registration. Run the remaining CLI commands from the checkout.

## Step 4: Smoke-test without a browser or login

```sh
node scripts/call.ts muse_accounts '{"refresh":false,"includeUsage":false}'
```

Require exit code `0` and JSON containing `accounts` and `recommended`. Expect this subset on a fresh setup; existing cached account data may differ:

```json
{
  "accounts": [
    { "account": "main", "loggedIn": false },
    { "account": "sub", "loggedIn": false }
  ],
  "recommended": null
}
```

For an isolated test, run the command above inside this subshell instead. Never persist the temporary overrides in the client.

```sh
(
  T=$(mktemp -d) || exit 1
  trap 'rm -rf "$T"' EXIT
  export MUSE_STATE_DIR="$T/state" MUSE_MEDIA_DIR="$T/media"
  export MUSE_AUTO_SWITCH_PATH="$T/a.json" MUSE_MCP_CHROME_PATH=/nonexistent
  node scripts/call.ts muse_accounts '{"refresh":false,"includeUsage":false}'
)
```

## Step 5: Register the server

Detect installed clients from their executables or configuration locations. If none is identifiable, ask the user. For each selected client, follow its exact example under **Client configuration** in the [checkout README](../README.md) (`$dir/README.md` after Step 3). Back up the target first as described above. Leave an identical entry alone and ask before replacing a conflicting `muse` entry.

Use the absolute Node executable from Step 1 and absolute `server.ts` path from Step 3. Quote shell paths with spaces. Don't use `~` or shell variables in JSON or TOML paths. Include environment overrides only when needed, such as a nonstandard `MUSE_MCP_CHROME_PATH`. Match the CLI environment. Keep profiles, state, and media outside the checkout.

Allow at least **360 seconds per tool call** wherever supported. Startup timeouts are separate.

| Client | Registration and tool-call timeout |
|---|---|
| Claude Code | Use `claude mcp add --scope user --transport stdio muse -- node /ABS/PATH/muse-mcp/server.ts` with the paths substituted. Check `claude mcp list`. The default `MCP_TOOL_TIMEOUT` is sufficient. |
| Codex CLI | Merge `[mcp_servers.muse]` into `~/.codex/config.toml` with `startup_timeout_sec = 30` and `tool_timeout_sec = 360`. |
| OpenCode | Check `opencode --version`. For V2 use `mcp.servers.muse` with `"timeout": { "execution": 360000 }`. For legacy V1 use `mcp.muse` with `"timeout": 360000`. Never add both. |
| Cursor | Merge `mcpServers.muse` with `"type": "stdio"` into the selected `mcp.json`. No confirmed timeout setting. |
| Claude Desktop | Merge `mcpServers.muse` into `claude_desktop_config.json`. No confirmed timeout setting. Don't apply Claude Code settings here. |

Validate the edited config in its native format and verify that unrelated settings are unchanged. Tell the user to restart the client, fully quitting Claude Desktop if applicable. Ask them to confirm `muse_accounts` is available, possibly prefixed as `muse_muse_accounts`. Don't claim client discovery based on the CLI smoke test alone.

## Step 6: Human step, sign in to muse.ai

**Pause and ask the user whether they're ready to sign in.** If they defer, report sign-in as pending. Otherwise, give them this command to run from the checkout with the same environment as the client:

```sh
node scripts/call.ts muse_login '{"account":"main"}'
```

Alternatively, the user can invoke `muse_login` with `{"account":"main"}` in the client. Tell them to sign in personally at `https://muse.ai` in the visible Chrome window. The default wait is 240 seconds (`timeoutSec`: 30 to 290). Use the CLI if the client times out. Chrome returns to headless mode by default after success.

Wait for human confirmation. To verify cached status, repeat Step 4 without temporary overrides and check `loggedIn` for `main`. If false, report that sign-in isn't confirmed. Never collect account details or try to authenticate on the user's behalf.

## Step 7: Report the result

Use this template. Mark skipped checks as pending, not passed.

```text
Install path and Node version:
Dependency installer and outcome:
Smoke test (exit code and JSON shape):
Client, scope, config path and backup path (or not needed):
Server name, absolute command, tool timeout and override names only:
Client restart and tool discovery (confirmed/pending):
Human sign-in (confirmed/pending):
Blockers or next action:
```
