# 0016 — Background shell tasks

- Status: accepted
- Date: 2026-11-29
- Milestone: TUI feature depth

## Context

Foreground `bash` blocks the agent loop for up to its timeout. Dev servers,
watchers, and long builds need a process that outlives one tool call and a
task list the user can inspect.

## Decision

- `bash` accepts `background: true`. The tool starts a process owned by a
  `BackgroundTaskManager`, returns a task id immediately, and the agent loop
  continues.
- The manager lives in `packages/runtime` and is created once per session
  store. Local and HTTP transports share it.
- Task lifecycle is durable, via additive events:
  - `task.started` — task id, command, cwd, optional run/call id;
  - `task.output` — bounded output chunks;
  - `task.completed` — exit code, failed/stopped/timedOut, optional error.
- `tool.completed` gains an optional `backgroundTaskId` so the transcript can
  link the tool call to the task.
- Output is capped at 50k characters per task and emitted in 4k chunks. A
  task's output is display state, not a full log file.
- On SQLite recovery, any `task.started` without a matching
  `task.completed` is closed as stopped/failed with
  `Recovered after restart`; a process cannot survive a server restart.
- Foreground `bash` runs through the same manager when the transport owns
  one. `promote(sessionId)` moves that process into the task list without
  restarting it, emits its buffered output, resolves the tool call with
  `Moved to background task …`, and lets the agent continue.
- HTTP exposes `GET /v1/sessions/:id/tasks`,
  `POST /v1/sessions/:id/tasks/:taskId/stop`, and
  `POST /v1/sessions/:id/background`. Local clients call the manager
  directly.

## Scope

This slice includes model-initiated background execution, transport support,
the TUI task list (`Ctrl+B` / `/tasks`, with output and stop), and promoting
an already-running foreground command into that list without restarting it.
Promotion removes the run's abort listener; pressing `Esc` after promotion
stops the agent run, not the background process.

The model is not woken on task completion yet. Completion is visible in the
event stream and the task list; a future notification can enqueue a session
turn when the agent is idle.

## Consequences

- Sessions replay a consistent task list because every transition is an
  event.
- Background tasks are process-local. Restart recovery marks them stopped
  rather than pretending they still run.
- Output durability is bounded, so a verbose server cannot grow the session
  database without limit.
- Permission remains at start time. The broker sees `bash` with the full
  command; a background task does not bypass Plan/Manual/Auto.
