# 0018 — TUI-first OpenCode parity and web client removal

- Status: accepted
- Date: 2026-12-13
- Milestone: M5

## Context

The project shipped a minimal read-only browser client to prove cross-client
continuity. In practice the product direction is now the terminal: the user
wants the feature depth of OpenCode in the TUI, not breadth across clients.
Maintaining a second client adds boundary surface and review cost without daily
users.

## Decision

- Remove `apps/web` and its scripts, boundary rules, and docs.
- Accept [docs/opencode-parity.md](../opencode-parity.md) as the working feature
  gap analysis and delivery order.
- Keep the event-sourced core, append-only event contract, and package
  boundaries. Adopt OpenCode's contracts and behavior, not its Effect runtime or
  OpenTUI renderer.
- The TUI remains the primary and reference client for every slice.
- The HTTP server and client contract stay, so desktop and CI clients remain
  possible.

## Consequences

- Cross-client resume is no longer demonstrated by a browser app. The TUI,
  headless CLI, and HTTP client still share one session contract.
- `apps/web` history remains in git; the ADR that introduced it is marked
  superseded rather than deleted.
- New work is judged first by whether it improves the TUI and the agent runtime.
