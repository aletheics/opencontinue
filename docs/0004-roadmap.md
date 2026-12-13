# 0004 — Roadmap

> Canonical plan: [BLUEPRINT.md](../BLUEPRINT.md). This file keeps implementation notes.

## 0.0.1 — scaffold (current)

- event-sourced in-memory sessions
- HTTP server with SSE
- CLI interactive + headless
- session list
- OpenAI-compatible provider + `echo` fallback
- streaming agent loop
- tests and typecheck

## 0.1 — usable local agent (target: 6–10 weeks)

1. [x] Provider adapter: OpenAI-compatible first (covers OpenAI, DeepSeek, Ollama, vLLM).
2. [x] Agent loop with streaming and tool calls; cancellation and retry next.
3. [x] Tools: read, write, edit, glob, grep, bash.
4. [x] Capability-based permissions with an audit event per call.
5. [x] SQLite persistence and crash recovery (store-level export/import included).
6. [x] Global config and auth files; import from Continue and OpenCode. Claude and Codex pending.
7. MCP client.
8. [x] Minimal TUI on top of the same session API.

## 0.2 — checks (done)

1. [x] Worktree-isolated check runner.
2. [x] `opencontinue check --base <ref> --format json --patch`.
3. [x] `--fix`, `--fail-fast`, and non-zero exit codes.
4. [x] Pull-request workflow and repo-hosted action with PR comments.
5. [ ] A Checks view in the CLI.

## 0.3 — OpenCode parity

The detailed gap analysis and delivery order live in
[opencode-parity.md](opencode-parity.md). The browser client was removed in
favor of a TUI-first product.

1. Config and agents, permission rules.
2. Tool parity: patch, webfetch, question.
3. Session management: rename, delete, archive, compaction, revert.
4. Provider/model catalog and reasoning variants.
5. MCP, skills, subagents, commands, plugins.
6. TUI depth: pickers, permission replies, sidebar, keybinds, themes.

## Later

- desktop shell (Electron first)
- VS Code client
- WASM plugin sandbox
- hosted team features (commercial)

## Guiding rule

Ship one vertical slice at a time. No feature parity races.
