# @opencontinue/runtime

**Why:** the agent loop, permissions, and project context should not depend on how they are transported.

**Owns:** `runAgent`, direct `!command` execution, history projection, permission broker, background shell tasks, `.opencontinue` project context. Auto mode still asks before obviously destructive shell commands; it is not a sandbox. "Always allow" is scoped to one session; project allow/ask/deny lists remain global. Background output is bounded and each lifecycle transition is a session event. A running foreground command can be promoted to a task without restarting its process.

**Public API:** `runAgent`, `runDirectShell`, `PermissionBroker`, `BackgroundTaskManager`, `loadProjectConfig`, `projectHistory`.

**Allowed imports:** protocol, core, providers, tools.

**Must not:** import server, TUI, CLI, or config.

**Tests:** `agent.test.ts`, `permissions.test.ts`, `project.test.ts`, `background.test.ts`, `direct-shell.test.ts`.
