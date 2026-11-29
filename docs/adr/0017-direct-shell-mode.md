# 0017 — Direct shell mode

- Status: accepted
- Date: 2026-11-29
- Milestone: TUI feature depth

## Context

Users need to run a quick command without asking the model. Reimplementing a
private shell path in the TUI would bypass the permission broker, the event
log, and remote clients.

## Decision

- In the TUI, input beginning with `!` runs the remaining text as a shell
  command. An empty command prints a notice instead of starting a run.
- The line is stored as `message.user` with the `!` prefix. The runtime then
  records a normal `run.started` → `tool.started` (`bash`) →
  `tool.completed`/`tool.failed` → `run.completed`/`run.failed` sequence.
- No new event type is introduced. Replay, history projection, permissions,
  completion evidence, checkpoints, and remote clients keep working.
- The command goes through `ToolRegistry.execute` and the same
  `PermissionBroker` as model calls. Plan mode denies it; Manual asks; Auto
  still blocks clearly destructive commands.
- `runDirectShell` lives in `packages/runtime` and is shared by
  `LocalSessionClient` and the server. HTTP adds
  `POST /v1/sessions/:id/shell` with `{ command }`.
- The TUI doesn't call bash itself. It calls the client, so a remote session
  runs the command in the server workspace.

## Scope

- Direct commands are foreground only. Use the agent tool with
  `background:true` for long-lived processes.
- The client rejects a second run while one is active, like `sendMessage`.
- Shell output is the normal bounded tool output, not a full log.

## Consequences

- The model sees the `!command` turn and its output on the next run, which is
  useful context without a special message type.
- A direct command appears as a user prompt and a tool block, with the usual
  completion summary and checkpoint.
- No parallel UI-only execution path exists to drift from runtime policy.
