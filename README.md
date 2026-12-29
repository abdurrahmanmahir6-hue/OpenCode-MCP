# opencode-mcp

A local MCP server that lets coding agents such as Codex, Claude Code, Cursor, and Gemini CLI / Antigravity talk to a local OpenCode agent.

```text
MCP host ── stdio ── opencode-mcp ── HTTP ── OpenCode service
```

The host can hand a task to OpenCode, wait for an answer, poll a long-running task, read its transcript, or interrupt it. OpenCode keeps its own sessions, models, agents, and permission rules.

## Tools

| Tool | What it does |
|---|---|
| `opencode_ask` | Send a prompt and wait for the run to finish. Returns the answer, session ID, finish reason, steps, and cost. |
| `opencode_send` | Queue a prompt and return immediately with a session ID and message ID. |
| `opencode_status` | Check a session's status, latest answer, finish reason, and pending permission requests. |
| `opencode_messages` | Read recent transcript messages and one-line tool summaries. |
| `opencode_sessions` | List recent sessions, optionally filtered by directory or title. |
| `opencode_new_session` | Create a session, optionally remembering it for the directory. |
| `opencode_interrupt` | Stop a running agent in a session. |
| `opencode_info` | Show the service URL/version, default directory/model, and available agents. |
| `opencode_project` | List OpenCode projects, select the current project (and a session inside it), or create a new project at a local folder path. |
| `opencode_provider` | List configured providers or select one by provider ID. |
| `opencode_model` | List available models and reasoning variants for the selected provider, or select a model and variant. |

Sessions are persistent per directory. Calls to `opencode_ask` without a `sessionId` continue the remembered session for that directory. Set `newSession: true` to start a clean session or pass a `sessionId` to target a specific session.

Use `opencode_project` with action `list` to see projects, `select` (a directory path or `projectId`, optionally a `sessionId` inside it) to make one the current project, or `create` with an absolute folder path such as `C:\Users\My Asus\Test-Project` to create that folder if needed, register it as a project in OpenCode, select it, and start its first session. The selected project becomes the default directory for later calls that omit `directory`.

Use `opencode_provider` to see provider IDs and select one, then `opencode_model` to see its models and available reasoning variants and select them. These selections are saved locally and used for newly created sessions. A model passed directly to `opencode_ask` or `opencode_new_session` overrides the saved choice. Reasoning variant names depend on the selected model; use the list returned by `opencode_model`.

## Install

Requirements:

- Node.js 20 or newer and npm
- [OpenCode](https://opencode.ai/) installed and configured on the same machine
- A supported MCP host: Codex CLI, Claude Code, Cursor, or Gemini CLI / Antigravity

Clone this repository and build it:

```sh
git clone https://github.com/<your-username>/opencode-mcp.git
cd opencode-mcp
npm ci
npm run build
```

Replace `<your-username>` with the GitHub account or organization that hosts the repository.

To register the server in the supported hosts' user configuration files, run:

```sh
npm run install:hosts
```

The script writes an `opencode` entry to all four configuration locations below, creating parent folders as needed. It backs up existing non-empty files before editing them. Review the changes and restart/reconnect each host. If you only want to configure one host, use the manual instructions below.

| Host | Configuration file |
|---|---|
| Codex CLI | `~/.codex/config.toml` → `[mcp_servers.opencode]` |
| Claude Code | `~/.claude.json` → `mcpServers.opencode` (user scope, 1-hour tool timeout) |
| Cursor | `~/.cursor/mcp.json` → `mcpServers.opencode` |
| Antigravity / Gemini CLI | `~/.gemini/config/mcp_config.json` → `mcpServers.opencode` |

### Manual setup

Use the absolute path to this checkout's `dist/index.js`. Set `command` to `node` if it is on the host's `PATH`; otherwise use the absolute path to your Node.js executable.

For hosts using the `mcpServers` JSON format (Claude Code, Cursor, Gemini CLI):

```json
{
  "mcpServers": {
    "opencode": {
      "command": "node",
      "args": ["/absolute/path/to/opencode-mcp/dist/index.js"]
    }
  }
}
```

On Windows, JSON paths need escaped backslashes, for example `~/opencode-mcp/dist/index.js`.

Claude Code also supports adding the entry from a terminal (run from the repository):

```sh
claude mcp add --scope user opencode -- node "/absolute/path/to/opencode-mcp/dist/index.js"
```

Codex CLI uses TOML in `~/.codex/config.toml`:

```toml
[mcp_servers.opencode]
command = 'node'
args = ['/absolute/path/to/opencode-mcp/dist/index.js']
startup_timeout_sec = 60
tool_timeout_sec = 3600
```

Restart the host or reconnect its MCP servers after changing configuration.

## Use

Ask an agent to review uncommitted changes in a project:

> Use `opencode_ask` with directory `/path/to/my-app` and prompt “Review the uncommitted diff and list real bugs with file and line. Do not edit anything.”

Hand off a task and keep working:

> Call `opencode_send` with a prompt, then check `opencode_status` periodically.

Continue a conversation by asking OpenCode in the same directory a follow-up prompt; it reuses the remembered session.

## Configuration

Set environment variables in the host's MCP entry under `env` to override defaults.

| Variable | Default | Meaning |
|---|---|---|
| `OPENCODE_MCP_CWD` | `CLAUDE_PROJECT_DIR` or current working directory | Default directory when a tool call omits `directory`. |
| `OPENCODE_MCP_TIMEOUT_SECONDS` | `600` | Default wait budget for `opencode_ask`. |
| `OPENCODE_MCP_PERMISSION_POLICY` | `inherit` | `approve`, `reject`, or `inherit` for OpenCode permission prompts. |
| `OPENCODE_MCP_DEFAULT_AGENT` | unset | Agent for new sessions, for example `plan`. |
| `OPENCODE_MCP_DEFAULT_MODEL` | unset | Model for new sessions, in `providerID/modelID` format. |
| `OPENCODE_MCP_NO_LAUNCH` | unset | Set to `1` to connect only to an already running OpenCode service. |
| `OPENCODE_MCP_HOME` | platform state directory | Directory for the remembered session map. |

### Permissions

When OpenCode's rules resolve to `ask`, a non-interactive MCP client cannot answer the prompt directly. The default `inherit` policy returns `status: blocked` with the pending requests, leaving the run paused in OpenCode.

- Approve or reject in the OpenCode UI, then call `opencode_status`.
- Call `opencode_ask` again with `onPermission: "approve"` or `"reject"` to allow or reject once.
- Set `OPENCODE_MCP_PERMISSION_POLICY=approve` for unattended runs. OpenCode `deny` rules remain enforced.

### Timeouts

`opencode_ask` waits synchronously, so hosts may impose their own tool-call limits. Claude Code, Codex, and Gemini/Antigravity are configured with a one-hour timeout by the installer. For hosts with a shorter limit, use `opencode_send` followed by `opencode_status`. The `timeoutSeconds` argument to `opencode_ask` limits how long the tool waits; a timeout result includes the session ID and the OpenCode run continues.

## How it connects

The server uses `@opencode/client` and does not require a manually configured URL or token:

1. `Service.discover()` finds the running OpenCode background service and its bearer token.
2. If no service is running, `Service.ensure()` starts `opencode serve --service`. Set `OPENCODE_MCP_NO_LAUNCH=1` to disable this behavior.
3. If the token rotates, the server rediscovers the service once after a `401` response.

## Development

```sh
npm ci
npm run build
npm run smoke
npm run smoke:control
```

The smoke scripts connect to a live OpenCode service and create/interact with sessions. They are integration checks, not offline unit tests.

Source layout:

- `src/index.ts` — MCP server, tool schemas/descriptions, output formatting
- `src/opencode.ts` — service connection, session resolution, run/wait loop
- `src/state.ts` — directory-to-remembered-session map
- `scripts/install.mjs` — registers the server with supported host configurations

## Distribution

This is a local stdio server: the MCP hosts and OpenCode both run on the user's machine. The current setup requires Node.js and a local source checkout; it does not bundle a Node runtime.
