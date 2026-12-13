import { promises as fs } from "node:fs"
import path from "node:path"

export type ProjectCommand = {
  /** Slash name including the leading slash. */
  name: string
  description: string
  body: string
  file: string
  /** Agent override applied to this command's prompt. */
  agent?: string
  /** Model reference override applied to this command's prompt. */
  model?: string
}

const DIRECTORIES = [
  ".opencontinue/command",
  ".continue/commands",
  ".claude/commands",
]

const MAX_COMMAND_BYTES = 40_000

function parseFrontmatter(content: string): {
  description: string
  body: string
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!match) return { description: "", body: content.trim() }

  const frontmatter = match[1] ?? ""
  const description =
    frontmatter
      .split(/\r?\n/)
      .find((line) => line.trimStart().startsWith("description:"))
      ?.slice("description:".length)
      .trim()
      .replace(/^["']|["']$/g, "") ?? ""

  return {
    description,
    body: content.slice(match[0].length).trim(),
  }
}

export function parseProjectCommand(
  file: string,
  content: string,
): ProjectCommand {
  const { description, body } = parseFrontmatter(
    content.slice(0, MAX_COMMAND_BYTES),
  )
  const base = path.basename(file, path.extname(file))
  return {
    name: `/${base}`,
    description: description || "project command",
    body,
    file,
  }
}

/**
 * Load local project slash commands. Built-ins win on a name collision; the
 * first directory wins between project directories.
 */
export async function loadProjectCommands(
  workspace: string,
): Promise<ProjectCommand[]> {
  const root = path.resolve(workspace)
  const commands = new Map<string, ProjectCommand>()

  for (const directory of DIRECTORIES) {
    let entries: string[]
    try {
      entries = await fs.readdir(path.join(root, directory))
    } catch {
      continue
    }

    for (const entry of entries.filter((name) => name.endsWith(".md")).sort()) {
      const file = path.join(root, directory, entry)
      try {
        const content = await fs.readFile(file, "utf8")
        const command = parseProjectCommand(file, content)
        if (!command.body) continue
        if (!commands.has(command.name)) commands.set(command.name, command)
      } catch {
        // A broken or unreadable command is skipped.
      }
    }
  }

  return [...commands.values()].sort((left, right) =>
    left.name.localeCompare(right.name),
  )
}

function splitArguments(args: string): string[] {
  const tokens = args.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
  return tokens.map((token) =>
    /^["'].*["']$/.test(token) ? token.slice(1, -1) : token,
  )
}

/**
 * Expand `$ARGUMENTS`, `$ARGUMENTS[n]`, and `$n`. With no placeholder, append
 * the arguments as a separate paragraph so the command body stays intact.
 */
export function composeProjectCommand(
  command: ProjectCommand,
  args: string,
): string {
  const parsed = splitArguments(args)
  const original = command.body
  let content = command.body

  content = content.replace(
    /\$ARGUMENTS\[(\d+)\]/g,
    (_, index: string) => parsed[Number(index)] ?? "",
  )
  content = content.replace(
    /\$(\d+)(?!\w)/g,
    (_, index: string) => parsed[Number(index)] ?? "",
  )
  content = content.replaceAll("$ARGUMENTS", args)

  if (content === original && args.trim()) {
    content = `${content}\n\nARGUMENTS: ${args.trim()}`
  }

  return content
}
