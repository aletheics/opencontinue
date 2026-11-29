# TUI

Reference studied: `D:\soft\vscodefiles\continue\openclaude` (MIT), a Claude Code-style terminal agent.

## What OpenClaude does

- A **custom Ink fork** (`src/ink`): alternate screen, scroll box, terminal-size context, keyboard/paste/mouse events, terminal focus and title.
- **FullscreenLayout**: a scrollable transcript, a pinned bottom prompt, and a modal pane for slash-command dialogs.
- **Design system** (`src/components/design-system`): themed boxes/text, dialogs, panes, keyboard shortcut hints, fuzzy picker.
- **Keybinding registry** (`src/keybindings`): context-specific bindings for global, chat, autocomplete, confirmation, tabs, transcript, settings, vim.
- **Slash commands / help**, output styles, Vim mode, diff views, cost/token/status lines, image paste, voice.
- It is a **TUI**, not a GUI. The renderer is terminal-native.

## What OpenContinue adopts

- **Inline OpenContinue transcript**, not a full-screen dashboard. The startup header is warm-copper `◈ OpenContinue` with a dim version, a breath row, then `model with high effort · provider` on one neutral tier, then the workspace path, with the metadata indented under the wordmark. The model label keeps any context-window suffix (`[1M]`), non-default effort is capitalized, and lower-priority fields drop effort first, then provider, before the model is clipped. The workspace path shortens from the middle. The tagline appears only on the first-run provider picker. A saved provider/model resolves before the first frame and starts on a header-preserving “Starting session…” screen, so a configured launch never flashes the provider or model picker.
- The status line always names the active execution mode. Completed items are written once to terminal scrollback through Ink `<Static>`; only the live tail, spinner, and prompt repaint.
- No header bar, no bordered transcript, no bordered permission prompt. The composer is framed by a dim top rule and a low-contrast rounded bottom border, with a two-column inset; a blank row separates it from the status bar, and the transcript stays borderless.
- Task panel: the model maintains a `todo` list (read capability, no approval). The TUI projects the newest valid list above the prompt as `◈ Tasks · done/total`, with `✓` completed (green), `▸` in progress (working blue), and `○` pending (dim). Todo tool calls are not rendered as transcript blocks; the panel survives run completion and is rebuilt from the durable timeline on resume.
- Tool blocks: `↳ Tool(args)` with wrapped continuation indented two spaces and the header kept bold, dim `⎿` gutters with normal-brightness output, and `… +N lines (ctrl+o to expand)`. Done tools with no output show `⎿ (No output)`. Bash adds `⎿ (timeout 2m)` and, after a `cd`, `⎿ Shell cwd was reset to <workspace>`. A non-zero shell exit or timeout keeps its output but marks the block failed, so the arrow turns red instead of reporting success. `⎿ Allowed by auto mode` appears only when the broker recorded `authorization: auto`; manual approvals and session allow-list hits never claim auto mode. `edit` renders as `Update(path)`; its block shows `⎿ Added N lines, removed N lines`, then a diff with old/new line-number gutters, green additions, red removals, and dim hunk headers. File headers (`---`/`+++`) are dropped, and the diff collapses to four rows with `… +N lines (ctrl+o to expand)`.
- Terminal identity: the TUI sets OSC 1/2 so the tab reads `◈ OpenContinue · <folder>` and changes the process title to `OpenContinue`, then restores the folder name on exit. `OPENCONTINUE_NO_TITLE=1` disables it. A custom tab image still belongs to the terminal profile; OSC only names it.
- Terminal compatibility: the Copper palette has dark and light variants; `OPENCONTINUE_THEME=light|dark` selects one, otherwise `COLORFGBG` chooses light for a light background, with dark as the default. `NO_COLOR` (or `FORCE_COLOR=0`) still returns an all-undefined palette, so glyphs and text carry state without color; `OPENCONTINUE_ASCII=1` swaps decorative glyphs for ASCII; `OPENCONTINUE_REDUCED_MOTION=1` disables the activity pulse.
- User prompts: `› text` with two-space continuation. Assistant blocks use a white `●` dot followed by a two-column content area: continuation lines indent two spaces, and one blank line separates every top-level block so extra blank lines collapse. Headings use a soft-white hierarchy (H1/H2 bold, H3 normal, H4–H6 secondary/dim) with a blank line before and after. List items use `-` or `1.` with hanging indents and keep nested indentation, quotes use `▎`, and rules render as a full-width low-contrast `─`. GFM tables become aligned columns measured in display cells (CJK counts two), with a bold header and a dim rule; wide cells wrap instead of overflowing, and tables whose columns would fall below a readable width switch to vertical key/value records. Inline markdown becomes colored spans: code is soft blue-gray, bold, italic, strikethrough, and links are styled with a dim, middle-shortened destination when it differs from the label; wrapped lines keep their span styling. Fenced code is separated from body text by a blank line, carries a dim language label and a low-contrast `▎` left rule, and uses a small highlight.js-style tokenizer: keywords cyan, strings green, numbers amber, comments gray, literals amber, calls blue. TypeScript, JavaScript, JSON, Bash, PowerShell, Python, YAML, Markdown, and Diff fences are supported. Code hard-wraps at the display width instead of at spaces, and wrapped continuations keep the rule.
- Activity line: `◈ Running command… (39s · ↓ 1.8k tokens · High)`, with a dim `  ⎿ Tip: …` line below. The label comes from the running tool (`Reading files`, `Searching files`, `Editing`, `Running command`) or the model-authored in-progress todo; it is never a random verb. Before the first token it reads `Continuing…`, then `Writing…`. A running tool uses its own `tool.started` timestamp. Progress thresholds: active under 10s (amber), delayed at 10s (`· still working`, copper), stalled at 30s (`Still waiting — no recent activity`, error red). Thresholds are configurable with `OPENCONTINUE_DELAYED_MS` / `OPENCONTINUE_STALLED_MS`. A long wait is never labeled `Failed`; actual failures come only from `run.failed`, and a run whose runtime abort signal fired (`run.failed.interrupted`) shows `■ Interrupted`. The `◈` glyph uses a restrained 800ms copper pulse; `OPENCONTINUE_REDUCED_MOTION=1` disables it and `OPENCONTINUE_ASCII=1` falls back to `O`.
- Completion summary: `✓ Worked for 3.2s · done 16:01`, then an evidence line from the run's tool results (`2 files changed · 3 commands (1 failed)`), then `◆ Checkpoint saved`. Internal event seqs are not shown in normal mode. Failed runs use `× Failed in …` and interrupted runs use `■ Interrupted in …`; both still report changes, commands, and the checkpoint. Interrupted comes from `run.failed.interrupted`, never from a local UI flag. `Completed` describes the agent loop: a denied tool or a non-zero shell exit stays a completed run and is reported in the evidence line instead. `/diff` opens a scrollable working-tree patch viewer: a file list with `A`/`M`/`D` and `+`/`-` stats, then old/new line-number gutters, green additions, and red removals. `↑`/`↓` selects a file, `PgUp`/`PgDn` scrolls the patch, and `Esc` returns to chat. Untracked files are included as added-file patches. `/checkpoints` lists the current session's run boundaries, newest first, with clock time, duration, and completed/failed/interrupted status. Resuming a session prints `◆ Restored session · N events` before the replayed transcript.
- Status bar: three spread groups rather than one dense string. The branch and active mode stay left (`main · ◈ Manual`, with Manual neutral gray, Plan soft blue, Auto warm gold), `↓ N tokens` sits in the center, and `? help` stays right. Tokens come from provider `usage` events, never from a character estimate; the session total stays visible after a run and the current run's tokens join the activity line after 30 seconds. `status/footer.ts` drops help first, then tokens, then branch, then clips the mode, so narrow terminals never wrap or collide. Reasoning changes are confirmed in the transcript. `shift+tab` is documented in `?` help instead of occupying the status bar. Mode cycling succeeds through the client, then saves the choice in `~/.opencontinue/config.json`; startups resolve explicit flags → saved preference → project config → Manual, and `health()` syncs the displayed mode from the runtime.
- Reasoning effort is provider-aware. `health()` reports the effective level and the levels the active provider/model supports; `Shift+R` (empty prompt) or `/reasoning` cycles them, saves the preference, and posts through the client. OpenAI o-series/GPT-5/GPT-6 advertise `reasoning_effort`; Claude 3.7/4/5 models advertise extended-thinking budgets. `Auto` omits the parameter; unsupported providers hide the control and `/reasoning` explains why. Anthropic thinking text stays private; signed blocks are preserved across tool steps.
- The streaming assistant commits only complete top-level blocks: the boundary is a blank line or a closed code fence, never an arbitrary line inside a paragraph, list, table, quote, or link. Open inline code or links keep the message live. Chunk items carry no trailing blank row; the transcript item margin supplies the separator. This keeps early output visible without reprinting history, and the final inline layout matches a one-shot render of the completed message. Resume and `ctrl+o` read the durable full message, not the display chunks.
- Slash, file, and history menus render below the prompt. File completion uses a `+ path` list and includes directories with the platform separator (`.github\` on Windows); completing a directory keeps the menu open at the trailing slash. Local sessions scan in-process; `--url` sessions read `GET /v1/workspace/files` from the server workspace. Slash completion uses name/description columns.
- Prompt input submitted while a run is active is queued and sent when the run finishes.
- Prompt stash: `Ctrl+S` with text saves the draft and clears the composer; `Ctrl+S` with an empty composer opens the stash. The stash picker restores with `Enter`, deletes with `d`, and closes with `Esc`. `/stash` opens it directly. Entries are newest first and live for the process; they are not written to disk.
- Keybindings:
  - `Ctrl+C` exit
  - `Ctrl+O` open/close the expanded transcript view
  - `Shift+Tab` cycle execution mode (`Plan` → `Manual` → `Auto`; starts at `Manual`)
  - `Shift+R` cycle reasoning effort when the input is empty and the provider advertises levels
  - `Ctrl+T` show or hide the model task list; hidden tasks leave a compact `Tasks done/total · ctrl+t to show` line
  - `Ctrl+B` promote the running command to the background, or open/close background tasks
  - `Ctrl+S` stash the draft, or open the stash when the composer is empty
  - `!command` run a shell command without a model turn
  - `PgUp`/`PgDn` scroll the fullscreen transcript
  - `?` show help when the input is empty
  - `Esc` abort the active run
  - `Up`/`Down` input history
  - `Ctrl+D` exit when input is empty
  - Terminal scrollback handles normal scrolling; the transcript view adds `↑/↓` and `PgUp`/`PgDn`.
- Direct shell: input starting with `!` runs the rest as a shell command without a model turn. The runtime writes the same user/tool/run events as an agent call, so the command passes the broker, appears in replay, and runs in the server workspace when attached with `--url`. Empty `!` prints a notice. Direct commands are foreground only.
- Background tasks: `bash` with `background:true` starts a durable task and returns immediately. `Ctrl+B` promotes the session's running foreground command into a task without restarting it; the tool call returns `Moved to background task …`, the agent continues, and the process keeps streaming. When nothing is running, `Ctrl+B` or `/tasks` opens the task list: `●` running, `✓` completed, `×` failed, `■` stopped, with the selected task's bounded output, `↑/↓` selection, `PgUp/PgDn` scrolling, `s` stop, and `r` refresh. Live completions add `◆ Background task completed: …` (failures use `×`, user stops use `■`). Task events replay with the session, and a server restart marks unfinished tasks stopped.
- Slash commands: `/help`, `/clear`, `/model`, `/provider`, `/resume`, `/mode`, `/reasoning`, `/diff`, `/tasks`, `/stash`, `/checkpoints`, `/rewind`, `/permissions`, `/tui`, `/status`, `/usage`, `/exit`. Local sessions also load Markdown commands from `.opencontinue/command`, `.continue/commands`, and `.claude/commands`; the filename becomes `/name`, `description` comes from frontmatter, and the body is sent as the user prompt. `$ARGUMENTS`, `$ARGUMENTS[n]`, and `$n` are substituted; without a placeholder the arguments are appended as `ARGUMENTS: …`. Built-ins win on name collisions.
- `/rewind` opens a checkpoint picker (newest first) and forks the conversation through the chosen event seq into a new session. The runtime `SessionStore.fork` copies events and leaves the source session untouched; the working tree is not restored, and the picker says so. HTTP exposes the same operation at `/v1/sessions/:id/fork`.
- `/permissions` reads `health(sessionId)` and prints the effective mode plus the runtime broker's allow/ask/deny lists, including tools remembered with `a` for that session only. It is inspection only; editing rule files stays a manual, source-controlled action.
- Slash menu above the prompt: borderless, filters as you type, `↑/↓` selects, `Tab` completes, `Enter` runs, `Esc` closes.
- Session picker via `/resume`: sorted by recency, type-to-filter by title or id, `Esc` returns to chat. Sessions with the generic default title are labeled by their first user message.
- Permission card: inline, titled `? Permission required`, with the exact operation and target (command, path, or pattern), the working directory for bash, and a dry-run diff for write/edit before approval. `y` allows once, `a` asks the runtime broker to remember the tool for this session id only, `n` denies. The runtime `PermissionBroker` is the authorization source of truth; the TUI never re-implements Plan/Manual/Auto policy. Auto mode still stops for obviously destructive shell commands (`rm -rf`, `sudo`, piping a download into a shell, force-push, recursive delete) and is not a sandbox. Its decision carries an optional reason (`auto`, `allow`, `read`, `user`), which is stored on `tool.completed` so replay and resume show the same auto-mode note. Previews come from the tool's optional `preview` method.
- Provider/model pickers with type-to-filter search, `Esc` to clear or return, and per-provider API keys.
- A pure timeline reducer in `packages/tui/src/timeline.ts`.
- Formatting in `packages/tui/src/transcript/format/`: one file each for wrapping, markdown, diffs, tool headers/output, and transcript lines.
- Presentational components in `packages/tui/src/components/` (Transcript, Picker, Prompt, Input, SlashMenu, PermissionPrompt); `index.tsx` stays the state machine and event wiring.
- A cursor-aware input (`components/Input.tsx` plus pure `input.ts`): horizontal and vertical scrolling, readline keys, forward delete, and multi-line entry when the terminal reports modifiers.
- `Ctrl+R` history search, `@file` completion, workspace/git status, and Ink `kittyKeyboard` auto mode.

## Module layout

The TUI follows OpenCode's feature-folder rule: one concern per folder, pure decisions separate from Ink.

```text
packages/tui/src/
  composer/        slash commands, history search, @file mentions, editor actions/view
  session/         transcript partition, session labels, workspace info
  providers/       provider/model picker filtering
  permissions/     approval decision and prompt controller
  hooks/           terminal integration hooks
  status/          activity state, footer layout, tips, formatting
  fullscreen/      transcript viewport windows and height allocation
  components/      presentational Ink components
  transcript/format/  wrap, markdown, diff, tool, transcript lines
  timeline.ts      durable event -> timeline reducer
  index.tsx        state machine and event wiring
```

A folder's README states why it exists. New pure logic goes beside its test in a feature folder before it is wired into `index.tsx`.

## Rendering contract

The TUI has two explicit renderers:

**Inline (default)**
- `<Static>` owns committed transcript items and prints each once; never mutate a committed item.
- The live area below it renders only the unfinished streaming tail, running tools, queued notices, spinner, menus, permission card, and prompt. Completed streamed lines are in scrollback.
- Every rendered line must be truncated or pre-wrapped so the terminal cannot auto-wrap. Wrapping measures terminal display width, so CJK and fullwidth characters count as two columns, while emoji sequences (ZWJ, skin tones, flags, variation selectors) count as one two-cell grapheme and are never split. It breaks at spaces before hard-splitting a long word. Terminal scrollback is the scrollback; do not replace it with a fixed-height viewport.
- The expanded `Ctrl+O` transcript is the only scrolling viewport and is rendered on demand.
- The permission prompt is an inline card, matching the transcript. Picker and setup screens stay borderless.

**Fullscreen (optional)**
- Enters the alternate screen (`?1049h`); cleanup restores it. `--fullscreen` or `OPENCONTINUE_FULLSCREEN=1` selects it at startup; `/tui fullscreen|default` switches at runtime.
- Fixed four-row header (title, breath row, model, workspace), a fixed-height transcript viewport, pinned activity/todo/composer/footer. The transcript follows the tail unless `PgUp` scrolls up; `PgDn` returns toward the tail.
- No `<Static>` in fullscreen. The transcript is projected from the durable timeline; the banner is replaced by the fixed header. Switching back to inline clears the alternate-screen shadow and reprints the inline transcript once.
- `fullscreen/layout.ts` owns tail-following windows, clamping, and height allocation; it is pure and tested.
- The permission card replaces the transcript viewport so a blocking decision is never scrolled away.

## What OpenContinue does not copy yet

- The custom Ink renderer fork, `ScrollBox`, and OpenTUI/Solid.
- Vim mode, themes marketplace, output styles, voice, images, multi-agent panes, plugin UI.
- A generated component/design-system package.

The current TUI uses upstream Ink so the team can keep upgrading it. We copy the **interaction model and visual hierarchy**, not the renderer code.

## Next slices

1. Thinking blocks (`Thought for Ns`) once the runtime emits reasoning events.
2. Richer shell metadata (elapsed time, task durations).
3. Optional OpenTUI evaluation if Ink becomes the limiting factor.
