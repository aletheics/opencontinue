# 0015 — Minimal web client

- Status: superseded by [0018](0018-tui-first-opencode-parity.md)
- Date: 2026-11-23
- Milestone: M5

## Context

M5 needs a second client to prove that a durable session continues across
interfaces. The protocol, HTTP client, SSE replay/reconnect, token auth, and
workspace files endpoint already exist. There is no web app.

## Decision

- Add `apps/web` as a Vite + React application.
- It imports only `@opencontinue/client`, `@opencontinue/protocol`, and React.
  It never imports runtime, core, server, tools, providers, or the TUI.
- Web 1 is read-only:
  - bearer token gate (token in `sessionStorage`);
  - session list;
  - subscribe from `-1` so replay and reconnect use durable events;
  - transcript for user/assistant/tool/notice/usage items;
  - connection chrome via `onConnectionState`.
- Vite proxies `/health` and `/v1` to the server, keeping the browser
  same-origin and preserving the Authorization header.
- A pure reducer in `apps/web/src/timeline.ts` maps events to view items and is
  tested with Vitest.
- The browser does not own agent state, permissions, or message composition.

## Consequences

- The same session can be watched in the TUI and browser; a browser reconnect
  replays missed events.
- Web 1 cannot send messages or answer permission prompts. Those are Web 2
  work and deliberately absent so the read path ships first.
- Markdown is rendered as pre-wrapped text in Web 1; the terminal editorial
  renderer is not reused in the DOM.
- The app is not served by `apps/server` yet. Development uses Vite; static
  production hosting is a later decision.

## Alternatives

- Server-rendered HTML with inline JS: avoids a bundler but duplicates the
  transport and reconnect logic.
- Importing `packages/tui` formatters: terminal line geometry does not map to
  DOM layout.
- Adding a full design system now: unnecessary for the M5 continuity proof.
