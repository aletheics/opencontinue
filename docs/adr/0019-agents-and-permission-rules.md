# 0019 — Agents and rule-based permissions

- Status: accepted
- Date: 2026-12-13
- Milestone: M5

## Context

OpenContinue had one implicit agent, a global provider, and three permission
modes with tool-name allow/ask/deny lists. OpenCode models agents as named
personas with their own model, prompt, step budget, and permission rules, and
evaluates permissions as ordered `{action, resource, effect}` rules. The
project direction is OpenCode parity.

## Decision

- Add built-in `build` and `plan` primary agents. Project config and
  `.opencontinue/agent/*.md` may add or override agents. Each agent carries a
  prompt, optional model reference, step budget, hidden flag, mode, and rules.
- Permission evaluation is last-match-wins over ordered rules. Project rules,
  the selected agent's rules, and saved session approvals are layered in that
  order. Tool names map to actions (`write`/`edit` lock; `bash` also matches
  `shell`). Resources are the path, glob, grep pattern, URL, or shell command.
- The existing modes remain an overlay: `plan` is hard read-only, `confirm`
  asks for protected actions that no rule settles, and `auto` allows them
  except for explicit asks, denies, and high-risk commands. This keeps the TUI
  behavior users already rely on while allowing OpenCode-style overrides.
- Permission replies gain `once`, `always`, and `reject` with optional
  feedback. `always` saves an action-wide allow for the session.
- Agent and model selections are durable events (`agent.selected`,
  `model.selected`) and are echoed on `run.started`. The HTTP surface adds
  `GET /v1/agents`, `POST /v1/sessions/:id/agent`, and
  `POST /v1/sessions/:id/model`.

## Consequences

- Tool-name lists keep working; they are checked alongside the new rules.
- A rule's order matters. Broad rules come first and narrow overrides last.
- Saved "always" approvals are session-scoped for now; persisting them to the
  project config is a follow-up.
- Provider resolution accepts `provider/model` references per session. A
  reference to a provider without stored credentials falls back to that
  provider's preset and can still stream with an echo fallback.
