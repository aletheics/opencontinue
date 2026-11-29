# session

**Why:** session display decisions are independent of Ink and of the client transport.

**Files:**

- `transcript.ts` — committed vs live timeline partition and the commit rule.
- `stream.ts` — stable streaming boundary: complete top-level blocks at blank lines or a closed fence; open fences, inline code, and links stay live.
- `todos.ts` — the newest todo tool call projected into the task panel.
- `labels.ts` — readable session labels and session-list filtering.
- `workspace.ts` — workspace name and git branch from `.git/HEAD`.
- `git.ts` — read-only status, stat, and unified working-tree patch, including untracked files.
- `diff-view.ts` — split a multi-file patch into per-file status and add/remove stats.
- `tasks.ts` — background task event projection, snapshot merge, ordering, and labels.
- `project-commands.ts` — loads Markdown slash commands from project directories and expands their arguments.

**Rule:** display and project-file helpers only. Session creation, subscriptions, sends, aborts, and permissions stay in `index.tsx`.

**Tests:** colocated `*.test.ts` files.
