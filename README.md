<h1 align="center">OpenContinue</h1>

<p align="center">The open continuum for AI-assisted engineering.</p>

<div align="center">

[![GitHub stars](https://img.shields.io/github/stars/aletheics/opencontinue?style=flat-square)](https://github.com/aletheics/opencontinue/stargazers)
[![CI](https://github.com/aletheics/opencontinue/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/aletheics/opencontinue/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Blueprint](https://img.shields.io/badge/Blueprint-opencontinue-BE1B55.svg)](BLUEPRINT.md)

</div>

<p align="center">
  <img src="image/github-readme.png" alt="OpenContinue banner" />
</p>

## What is OpenContinue?

OpenContinue is an open-source terminal coding agent with durable sessions, streaming, tools, and source-controlled checks. Work continues across your terminal, CI, and future clients.

It is not affiliated with Continue Dev or OpenCode.

## Installation

Requires Node.js 22+.

```bash
git clone https://github.com/aletheics/opencontinue.git
cd opencontinue
npm install
npm run link
opencontinue
```

On first launch, choose a provider inside the TUI: OpenAI (GPT), DeepSeek, Kimi (Moonshot), Claude (Anthropic), OpenRouter, Ollama, Custom, or Echo. Type to filter the provider and model lists. Enter that provider's key, then choose a model. The model is saved to `~/.opencontinue/config.json`; the key is stored per provider in `~/.opencontinue/auth.json` (mode `0600`). Later launches with a saved provider and key go straight to the chat banner.

Use `opencontinue` as the primary command. `onc` is the short alias; `oc` would collide with OpenCode.

Optional commands:

```bash
opencontinue setup              # interactive provider setup
opencontinue config             # show current config
opencontinue doctor             # check Node, workspace, provider, auth, sessions
opencontinue import continue    # import ~/.continue/config.yaml
opencontinue import opencode    # import opencode.json(c)
```

OpenContinue supports 30+ providers, including OpenAI, DeepSeek, Kimi, Claude, OpenRouter, Groq, Mistral, xAI, Qwen, GLM, Gemini, local Ollama/LM Studio/vLLM, and more. See [docs/providers.md](docs/providers.md). Imports map to the matching provider preset.

For CI and containers, set environment variables directly:

```bash
OPENCONTINUE_PROVIDER=openai
OPENCONTINUE_API_KEY=sk-...
OPENCONTINUE_MODEL=gpt-6.2
```

## Usage

Run `opencontinue` or `onc` from any project folder; it uses that directory as the workspace. The launcher never pins itself to the repository root. Set `OPENCONTINUE_WORKSPACE` to override it explicitly. While the TUI runs, the terminal tab is titled `◈ OpenContinue · <folder>`; set `OPENCONTINUE_NO_TITLE=1` to leave the terminal title alone.

`opencontinue` starts the inline TUI in a Claude Code-style terminal layout: enter your API key, choose a model, and chat. Completed output stays in terminal scrollback; `>` is the prompt, `⏺` opens an assistant message, `●` marks a tool call with `⎿` output lines, `Thought for 3s (ctrl+o to expand)` separates reasoning steps, `✻` shows the running spinner, and the status line always shows the branch and active mode: `main · ▸▸ manual mode` (default), `▸▸ plan mode`, or `▸▸ auto mode on`. Provider-reported tokens appear on the activity line after 30 seconds, in the same place as Claude Code's runtime readout. `shift+tab` cycles modes, `!command` runs a shell command without the model, `ctrl+t` toggles the model task list, `ctrl+b` backgrounds the running command or opens background shell tasks, `ctrl+s` stashes or restores a draft, `?` opens help, `/resume` switches sessions (in the picker: `ctrl+r` rename, `ctrl+d` delete twice, `ctrl+e` archive/restore, `ctrl+a` show/hide archived), `/diff` opens the working-tree patch viewer, `/tasks` lists background commands, `/stash` opens stashed prompts, `/new` starts a fresh session, `/login`/`/logout` manage the provider key, `/compact` summarizes history to free context, `/undo` restores the last prompt and hides that turn, `/skills` lists discovered skills, `/theme dark|light|system` switches the palette and saves it, `/model provider/model` switches a remote session's model, `/usage` reports provider token totals, `/checkpoints` lists run boundaries, `/rewind` forks the conversation from a checkpoint (working tree unchanged), `/permissions` shows the effective allow/ask/deny rules, `/tui fullscreen` switches to the alternate-screen renderer (`PgUp`/`PgDn` scroll, `/tui default` returns to inline), `@` completes workspace files, `ctrl+r` searches input history, and `ctrl+o` opens the expanded transcript. Multi-step work gets a model-maintained task panel above the prompt; each run ends with changed-file/command evidence and a `◆ Checkpoint saved` notice.

```bash
opencontinue                    # TUI
onc                             # same, shorter
opencontinue --auto -p "fix tests"
opencontinue --url http://127.0.0.1:8787 --token <token>   # attach to a server
opencontinue --plan -p "review"
opencontinue auth login deepseek --key <key>  # store and verify a key
opencontinue auth list
opencontinue auth logout deepseek
opencontinue models [provider]                # list provider models
opencontinue stats [--days 7] [--models] [--tools] [--json]
opencontinue check --base main
opencontinue serve --port 8787
```

`stats` reads the local session database without a server:

```
Sessions  12
Prompts   34
Runs      40
Tools     120 calls · 96% success · 4 failed
Tokens    1.2m total · in 900.0k · out 300.0k
Avg run   18.4s
Range     2026-11-01 → 2026-12-13
```

If the saved key is rejected (401), the TUI no longer dead-ends on the model list: a saved provider/model starts chat directly, and an explicit provider selection opens the key screen with the error so you can enter a new key (Esc returns to the provider list). `opencontinue auth login <provider>` verifies the key before saving; add `--force` to save without a network check.

Flags: `--auto`, `--plan`, `--readonly` (alias for `--plan`), `--fullscreen`, `--resume <id>`, `--url <url>`, `--token <token>`, `--port <port>`.

`serve` prints a bearer token; every HTTP request must send it. Set `OPENCONTINUE_SERVER_TOKEN` to use a fixed token. CORS is denied unless an exact origin is passed to the server options.

Sessions persist in `.opencontinue/sessions/sessions.db` (WAL). Set `OPENCONTINUE_DB` to override. Interrupted runs are marked failed on the next start. A running server exposes session management under `opencontinue session`: `list [--all]`, `export <id> [--output file]`, `import <file|->`, `rename <id> <title>`, `archive <id>`, `unarchive <id>`, `delete <id>`, `compact <id>`, and `undo <id>`. The compatibility command `opencontinue sessions` still lists sessions; top-level `opencontinue import <source>` remains the provider-config import.

Tools: `read`, `write`, `edit`, `patch`, `glob`, `grep`, `bash`, `webfetch`, `websearch`, `subagent`, `skill`, `question`, `todo`. The `todo` tool is read-capability (no approval) and powers the task panel above the prompt. `bash` accepts `background:true` for dev servers, watchers, and long builds; tasks stream bounded output and can be stopped from `/tasks` or `ctrl+b`. `webfetch` reads public HTTP(S) pages as text and follows redirects; `websearch` searches the public web and returns titles, URLs, and snippets. Both are gated by their permission rules (the default asks once per session). `subagent` runs a focused task in a child session and returns its final answer; child permission prompts appear on the parent's card, and a child cannot spawn another subagent. `question` asks a structured question when a requirement is ambiguous; the TUI shows numbered options (keys `1`-`9`/arrows/Enter, `Esc` skips) or a text input. In headless runs questions are skipped with guidance to proceed. `skill` loads a `SKILL.md` guide on demand from `.opencontinue/skills`, `.continue/skills`, `.claude/skills`, `~/.opencontinue/skills`, or `~/.claude/skills`; matching descriptions are listed in the system prompt and in `/skills`.

Execution modes: **Plan** reads and analyzes but never writes or runs shell commands; **Confirm** (default) allows reads and asks before `write`/`bash`; **Auto** (`--auto`) runs protected tools without per-action prompts. `--plan` selects Plan, and `--readonly` remains a compatibility alias. The TUI shows the active mode and cycles with `shift+tab`; the choice is saved to `~/.opencontinue/config.json` and survives restarts. Resolution order is explicit flag, saved preference, project `.opencontinue/opencontinue.json`, then Confirm. Mode changes go through the runtime broker, not a UI-side policy.

Agents: `build` is the default and `plan` is read-only. Select one with `--agent <id>`, `/agent <id>`, or `opencontinue.json`; `/agents` lists them. Project agents come from the `agents` object or `.opencontinue/agent/*.md` frontmatter. Each agent can set `model`, `prompt`/`system`, `steps`, `mode` (`primary`, `subagent`, `all`), `hidden`, and `permissions`.

```json
{
  "model": "claude/claude-sonnet-5-5",
  "agent": "build",
  "agents": {
    "review": {
      "description": "Review a diff",
      "mode": "primary",
      "prompt": "Review the diff for correctness bugs.",
      "steps": 6,
      "permissions": { "edit": "deny", "bash": "ask" }
    }
  },
  "permissions": [
    { "action": "read", "resource": "*", "effect": "allow" },
    { "action": "read", "resource": "*.env", "effect": "ask" },
    { "action": "bash", "resource": "rm *", "effect": "deny" }
  ],
  "compaction": { "auto": true, "threshold": 100000 },
  "commands": {
    "review": {
      "description": "Review the current diff",
      "template": "Review the current diff against main. $ARGUMENTS",
      "agent": "plan"
    }
  }
}
```

`commands` add slash commands next to the Markdown ones in `.opencontinue/command`, `.continue/commands`, and `.claude/commands`. `$ARGUMENTS` and `$1`/`$2` expand from the typed arguments; `agent` and `model` apply to that command's prompt. The server exposes them through `GET /v1/commands`, so remote sessions see the same list.

A session with a generic title is renamed from its first prompt. Set `OPENCONTINUE_AUTO_TITLE=0` to keep the original title.

Transient provider failures (429, 5xx, network errors) are retried up to twice with backoff before any output is emitted; the TUI shows `⟳ Retrying in Ns (attempt X)`. Authentication and invalid-request errors fail immediately, and a failure after partial output is never replayed. On the final allowed step (`agent.steps` or the 12-step default), tools are disabled and the model is asked to summarize what it completed and what remains.

Automatic compaction runs after a turn when the latest provider usage exceeds `compaction.threshold` (default 100000 tokens), summarizing only usage since the last compaction. Set `compaction.auto` to false or `OPENCONTINUE_AUTO_COMPACT=0` to disable it; `OPENCONTINUE_COMPACT_THRESHOLD` overrides the threshold.

Permission rules are ordered last-match-wins: put broad rules first and narrow overrides last. `*/?` wildcards match across path separators, as in OpenCode. The permission dialog replies `once`, `always` (remember for this session), or `reject` with optional feedback.

MCP servers register their tools at startup. Local stdio:

```json
{
  "mcp": {
    "servers": {
      "files": {
        "command": ["npx", "-y", "@modelcontextprotocol/server-filesystem", "."]
      }
    }
  }
}
```

Streamable HTTP:

```json
{
  "mcp": {
    "servers": {
      "docs": {
        "url": "https://example.com/mcp",
        "headers": { "Authorization": "Bearer ..." }
      }
    }
  }
}
```

Tools appear as `mcp__<server>__<tool>` with their real JSON Schema, use the `execute` capability, and are evaluated under the `mcp` permission action (resource `server:tool`). Servers that advertise resources or prompts also get `list_resources`, `read_resource`, `list_prompts`, and `get_prompt` tools under the same namespace. HTTP servers use the Streamable HTTP transport (JSON or SSE responses, `mcp-session-id`); set `"type": "sse"` with a `url` for the legacy SSE transport (GET event stream plus POST endpoint). A server that fails to start logs a warning without blocking chat; the health endpoint reports connected tools and errors.

Reasoning effort: OpenAI o-series/GPT-5/GPT-6 use `reasoning_effort`; Claude 3.7/4/5 models map `Low / Medium / High` to extended-thinking budgets. Cycle with `shift+R` when the prompt is empty or `/reasoning`. `Auto` sends no parameter; unsupported providers hide the control rather than sending unknown fields. The choice persists in the global config, and `OPENCONTINUE_REASONING_EFFORT` overrides it for CI.

## Checks

```bash
opencontinue check --base main
opencontinue check --base main --format json --patch
opencontinue check --base main --fix
```

Checks run each agent in an isolated git worktree. A non-empty patch is a failure; an empty patch is a pass. Agents come from `.opencontinue/agent`, `.continue/agents`, and `.continue/checks`.

## GitHub Actions

Use [`actions/check`](actions/check) on pull requests. Checkout with `fetch-depth: 0`, grant `pull-requests: write` and `issues: write`, and set `OPENCONTINUE_API_KEY`.

## Documentation

- [BLUEPRINT.md](BLUEPRINT.md) — direction, milestones, and the spiral development process
- [AGENTS.md](AGENTS.md) — rules for AI agents and contributors
- [docs/architecture/](docs/architecture) — folder map and dependency rules
- [docs/](docs) — providers, roadmap, and ADRs
- [.opencontinue/](.opencontinue) — project constraints, agents, commands, and skills

## Contributing

Read [BLUEPRINT.md](BLUEPRINT.md) and [AGENTS.md](AGENTS.md) first. One vertical slice per pull request. CI runs typecheck and tests.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
