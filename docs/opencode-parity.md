# OpenCode parity plan

Status: accepted · Date: 2026-12-13

The project now follows OpenCode's feature and UX model. The browser client is
removed; the terminal is the primary product. This file is the working gap
analysis and delivery order. [BLUEPRINT.md](../BLUEPRINT.md) remains the
canonical milestone ladder.

Reference checkout: the local, read-only OpenCode tree under `opencode-dev/`
(gitignored). OpenCode is MIT; adapted code keeps attribution in `NOTICE`.

## 1. Principles

1. **Feature parity, not a literal port.** OpenCode v2 is an Effect + OpenTUI
   codebase. OpenContinue stays plain TypeScript + Ink and keeps its
   event-sourced store. We copy behavior, contracts, and data shapes, never the
   Effect runtime.
2. **TUI first.** Every slice must be usable from `opencontinue` before it is
   exposed over HTTP.
3. **Event contract stays append-only.** New behavior adds events and
   projections; existing event names are never reused.
4. **Small, tested slices.** One vertical slice per commit with tests and docs.

## 2. Architecture comparison

| Concern | OpenCode | OpenContinue today | Target |
|---|---|---|---|
| Wire/event model | Durable + ephemeral session events | Durable `SessionEvent` log | Keep; extend with message-part events |
| Messages | User/assistant/tool/shell/idle/compaction messages with content parts | Flat text deltas + tool events | Message parts: text, reasoning, tool, compaction |
| Agent runtime | `session/runner` with step loop, inbox, retry, compaction | single `runAgent` loop | Agent registry, configurable steps, retry, compaction |
| Providers | `packages/ai` protocol SDK + models.dev catalog | OpenAI-compatible + Anthropic | Provider catalog, model metadata, variants |
| Tools | 30+ built-ins incl. subagent, patch, webfetch, websearch, question | 7 built-ins | Grow to OpenCode's core set |
| Permissions | Rule sets (`action/resource/effect`), per-agent, saved allows | mode + tool allow/ask/deny | Rule sets with wildcard resources |
| Config | `opencode.jsonc`, global/project/managed, agents, providers, MCP, plugins | `~/.opencontinue/config.json` + `.opencontinue/opencontinue.json` | OpenCode-style keys, backward compatible |
| Sessions | fork, revert, compaction, export/import, search, stats | fork, export/import | Add rename/delete/archive/revert/compact/stats |
| MCP | stdio/SSE/HTTP + OAuth | stdio + Streamable HTTP + legacy SSE tools/resources/prompts, namespace, permissions | Add OAuth |
| Plugins | local/package plugins with hooks | none | Deferred |
| LSP | config + events only (no runtime) | none | Deferred |
| TUI | SolidJS + OpenTUI, routes/dialogs/keybinds/themes | Ink, custom editorial renderer | Add agent/model pickers, dialogs, keybinds |
| Web/desktop | web UI, desktop app, sharing service | web client (removed) | Out of scope |

## 3. Feature inventory

Legend: **done**, **partial**, **planned**, **out**.

### 3.1 Agents and models

- **done** `build` and `plan` primary agents; config-defined agents from
  `opencontinue.json` and `.opencontinue/agent/*.md`; per-agent model, prompt,
  steps, permissions, hidden and mode (`primary`/`subagent`/`all`).
- **done** agent and model selection stored as `agent.selected` and
  `model.selected` events; `/v1/agents`, `/agent`, and `/agents` in the TUI.
- **done** `provider/model` switching for a live server session (`/model
  provider/model`), model listing (`/v1/models`, `/model`), key login and
  verification (`auth login`, `/login`), logout (`auth logout`, `/logout`),
  and recoverable 401 handling in the TUI.
- **planned** model catalog with context limit, cost, and reasoning variants.

### 3.2 Tools

| Tool | Status | Notes |
|---|---|---|
| read | done | file/dir, line numbers, offset/limit |
| write | done | diff preview |
| edit | done | unique match, replaceAll, CRLF handling |
| glob | done | |
| grep | done | |
| shell (bash) | done | foreground, background, timeout |
| todo | done | TUI task panel |
| patch | done | multi-file add/update/rename/delete via unified diff |
| webfetch | done | http(s), redirects, readable text, timeout, rule-gated |
| websearch | done | DuckDuckGo HTML search, rule-gated |
| question | done | options or free text; TUI form; headless skip |
| subagent | done | blocking child session; parent-linked permissions; depth 1 |
| skill | done | discovers `SKILL.md` and loads instructions on demand |
| wait / cancel | planned | background job control |
| session search / meta | out for now | later |

### 3.3 Permissions

- **done** mode (`plan`/`confirm`/`auto`) + legacy tool allow/ask/deny.
- **done** rule sets `{action, resource, effect}` with wildcard matching and
  last-match-wins; per-agent rules; per-session saved "always" approvals;
  reject with feedback; `once` / `always` / `reject` replies.
- **planned** project-persisted saved approvals; URL-site scoping for webfetch;
  command-pattern presets.

### 3.4 Sessions

- **done** create, list, resume, fork, export/import (store, HTTP, CLI), event
  replay.
- **done** rename, delete, archive/unarchive (store, HTTP, CLI).
- **done** TUI session actions in `/resume`: rename (`ctrl+r`), delete
  (`ctrl+d` twice), archive/restore (`ctrl+e`), show/hide archived
  (`ctrl+a`); stale list loads are ignored.
- **done** manual compaction: `/compact`, `session compact <id>`, and
  `POST /v1/sessions/:id/compact` append a durable summary marker that later
  model context replaces older events with.
- **done** automatic compaction after a turn when the latest usage crosses
  `compaction.threshold` (default 100000; env overrides); only usage since the
  last compaction counts, and a detached boundary prevents a new prompt from
  being summarized.
- **planned** context-usage display and model-specific thresholds.
- **done** undo: restore the last user prompt and hide that turn from the
  transcript snapshot and model context (`/undo`, `session undo`, HTTP).
  Inline terminal scrollback already printed cannot be retracted.
- **done** a generic session is titled from its first prompt (no extra model
  call; `OPENCONTINUE_AUTO_TITLE=0` disables). Model-authored titles are later.
- **done** `stats`: sessions, prompts, runs, token totals, tool success,
  average run duration, per-model/agent/tool breakdown (`--days`, `--json`).
- **out** sharing service, pairing, remote machines.

### 3.5 Config and project context

- **done** OpenCode-style keys: `model`, `agent`, `agents`, `permissions`
  rule arrays (or action shorthand), `instructions` globs, `mcp.servers`
  (local stdio, remote Streamable HTTP, and legacy SSE), and `commands`
  (template/description/agent/model); agent Markdown frontmatter; legacy
  `permissions: {mode, allow, ask, deny}` still loads. Commands also load
  from project Markdown directories and are exposed over `GET /v1/commands`.
- **planned** JSONC parsing, `{env:VAR}` / `{file:path}` substitution,
  `commands`, `skills`, `providers`, `mcp`, `compaction`.

### 3.6 Providers

- **partial** OpenAI-compatible, Anthropic, Ollama, echo.
- **planned** provider registry with env vars and auth per provider; model
  metadata (context, output, cost, capabilities, reasoning variants);
  `listModels` from the provider; model fallback and error classification.
- **out** OAuth logins, AWS Bedrock, media generation.

### 3.7 TUI

- **done** editorial transcript, streaming, permissions, pickers, slash menu,
  history search, `@file`, background tasks, direct shell, diff viewer,
  fullscreen, checkpoints/rewind, stash, usage.
- **done** Claude Code-style glyphs, prompt rules, numbered permission card,
  thought blocks (`Thought for Ns`, ctrl+o expands), and status strip.
- **done** `/theme dark|light|system`, persisted and applied at startup;
  `OPENCONTINUE_THEME` overrides.
- **planned** agent picker and status; model picker reads the catalog;
  permission dialog with once/always/reject; todo/context sidebar; session
  fork in the session list; `/export`; theme selection; configurable
  keybinds.

### 3.8 CLI

- **done** TUI, headless run, serve, sessions, checks, doctor, import, setup,
  config.
- **done** `--agent <id>` and `--model <provider/model>` on the TUI, headless,
  and server entrypoints.
- **planned** `run` flags `--session`, `--continue`, `--fork`, `--file`,
  `--format json`.
- **done** `session <list|export|import|rename|undo|compact|archive|unarchive|delete>`,
  `auth <list|login|logout>`, and `models [provider]`.
- **done** `stats [--days] [--models] [--tools] [--json]`.
- **planned** `agent list`, `mcp` CLI management, retry policy flags.
- **out** `upgrade`, `service`, `machine`, `pair`, `acp`.

### 3.9 Server API

- **done** sessions CRUD-lite, messages, shell, abort, permissions, tasks,
  workspace files, SSE replay.
- **done** `GET /v1/agents`, `POST /v1/sessions/:id/agent`,
  `POST /v1/sessions/:id/model`, permission `decision` replies.
- **done** `PATCH /v1/sessions/:id` (title, archived), `DELETE
  /v1/sessions/:id`, and `?archived=1` listing.
- **done** `POST /v1/sessions/:id/compact`,
  `POST /v1/sessions/:id/revert`, `POST /v1/sessions/:id/questions/:requestId`,
  `GET /v1/sessions/:id/export`, `POST /v1/sessions/import`, `GET /v1/models`,
  `GET /v1/commands`.
- **planned** config reload and a stats endpoint.

## 4. Delivery order

Each item is one commit-sized slice with tests.

### P0 — foundations (done)

1. **Config and agents.** OpenCode-style project config, agent registry
   (`build`, `plan`, custom), per-agent system prompt/steps/model, legacy
   permission migration.
2. **Permission rules.** `{action, resource, effect}` evaluation, wildcard
   patterns, saved always-allow, reject feedback.
3. **Session selection events.** Agent/model selection persisted as events.

### P1 — core tools and runtime

4. **Tool improvements.** (patch, webfetch, websearch, and question done).
5. **Step limits and retry.** (Done: configurable `steps`, final-step summary
   with tools disabled, retry on 429/5xx/network before output, `run.retrying`
   events. Provider-specific classification and retry after output are later.)
6. **Compaction.** Manual and automatic threshold compaction (done).

### P2 — session management

7. **Rename/delete/archive** with HTTP and CLI (TUI dialog pending).
8. **Revert/undo** with prompt restore (done: last visible prompt).
9. **Export/import formats** and JSONL event import (JSON round trip done).

### P3 — providers and catalog

10. **Model catalog.** Bundled provider/model metadata, `provider/model`
    parsing, per-provider env/auth, list models over HTTP.
11. **Reasoning variants** and cost/token accounting per step.

### P4 — extensibility

12. **MCP client** (done: local stdio, remote Streamable HTTP, and legacy
    SSE; tools, resources, and prompts; `mcp__server__tool` namespace; `mcp`
    permission action; OAuth later).
13. **Skills** discovery and activation (done: workspace and global files;
    config/URL sources later).
14. **Subagent** tool with child sessions (done blocking; streaming a
    background report to the parent is later).
15. **Commands** from config/markdown with `$ARGUMENTS` (done; agent/model
    overrides and the HTTP list included).
16. **Plugin hooks** (local packages only).

### P5 — TUI depth

17. Agent/model pickers, permission once/always/reject, context sidebar.
18. Session list actions (done), export, themes (done), configurable keybinds.

## 5. Non-goals

- Browser client, desktop app, sharing service, remote machines/pairing.
- Cloud accounts, billing, team features.
- OAuth provider logins, media generation, voice/realtime.
- Literal Effect/OpenTUI port; Code Mode script execution.
- LSP runtime until the config/event contract is stable.
