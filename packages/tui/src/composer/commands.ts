export type SlashCommand = {
  name: string
  description: string
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "/help", description: "show commands" },
  { name: "/clear", description: "new session" },
  { name: "/new", description: "new session" },
  { name: "/model", description: "change model" },
  { name: "/models", description: "list models" },
  { name: "/provider", description: "change provider" },
  { name: "/login", description: "choose a provider and enter a key" },
  { name: "/logout", description: "remove the stored key for this provider" },
  { name: "/agent", description: "select an agent (build, plan, or custom)" },
  { name: "/agents", description: "list agents" },
  { name: "/compact", description: "summarize history to free context" },
  { name: "/undo", description: "restore the last prompt and hide that turn" },
  { name: "/skills", description: "list project and global skills" },
  { name: "/resume", description: "resume a session" },
  { name: "/mode", description: "cycle Plan/Manual/Auto" },
  { name: "/reasoning", description: "cycle reasoning effort" },
  { name: "/diff", description: "show working tree changes" },
  { name: "/tasks", description: "background shell tasks" },
  { name: "/stash", description: "stashed prompts" },
  { name: "/checkpoints", description: "list run checkpoints" },
  { name: "/rewind", description: "fork from a checkpoint" },
  { name: "/permissions", description: "show permission rules" },
  { name: "/tui", description: "switch default or fullscreen renderer" },
  { name: "/theme", description: "switch dark, light, or system theme" },
  { name: "/status", description: "session status" },
  { name: "/usage", description: "token usage" },
  { name: "/exit", description: "quit" },
]

const KEY_HELP = [
  "Shift+Tab  cycle Plan/Manual/Auto",
  "Shift+R    cycle reasoning effort (empty prompt)",
  "Ctrl+O     expanded transcript",
  "Ctrl+B     background the running command / open tasks",
  "!command   run a shell command without the model",
  "Ctrl+S     stash / restore the prompt",
  "Ctrl+T     show or hide the model task list",
  "PgUp/PgDn  scroll the fullscreen transcript",
  "Ctrl+R     search input history",
  "Esc        interrupt a run or close a menu",
  "Ctrl+C     exit",
]

export function formatHelpText(extra: SlashCommand[] = []): string {
  const names = new Set(SLASH_COMMANDS.map((command) => command.name))
  const commands = [
    ...SLASH_COMMANDS,
    ...extra.filter((command) => !names.has(command.name)),
  ]
  return `${commands
    .map((command) => `${command.name} — ${command.description}`)
    .join("\n")}\n\nKeys\n${KEY_HELP.join("\n")}`
}

export const HELP_TEXT = formatHelpText()

/**
 * A command menu is active only for a bare slash token. Arguments close it.
 */
export function matchSlashCommands(
  input: string,
  limit = 5,
  commands: SlashCommand[] = SLASH_COMMANDS,
): SlashCommand[] {
  if (!input.startsWith("/") || /\s/.test(input)) return []
  const query = input.split(/\s+/)[0] ?? "/"
  return commands
    .filter((command) => command.name.startsWith(query))
    .slice(0, Math.max(1, limit))
}
