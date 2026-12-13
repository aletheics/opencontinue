import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"

import { parseFrontmatter, type CommandConfig, type ProjectConfig } from "./project.js"

export type CommandDefinition = CommandConfig & {
  source: "config" | "file"
  file?: string
}

const DIRECTORIES = [
  ".opencontinue/command",
  ".continue/commands",
  ".claude/commands",
]

const MAX_COMMAND_BYTES = 40_000

/**
 * Config commands first, then Markdown command files. Config wins on a name
 * collision; the first Markdown directory wins between project directories.
 */
export function loadCommands(
  workspace: string,
  project?: Pick<ProjectConfig, "commands">,
): CommandDefinition[] {
  const root = path.resolve(workspace)
  const commands = new Map<string, CommandDefinition>()

  for (const command of project?.commands ?? []) {
    commands.set(command.name, { ...command, source: "config" })
  }

  for (const directory of DIRECTORIES) {
    const absolute = path.join(root, directory)
    if (!existsSync(absolute)) continue
    let entries: string[]
    try {
      entries = readdirSync(absolute)
    } catch {
      continue
    }
    for (const entry of entries.filter((name) => name.endsWith(".md")).sort()) {
      const name = path.basename(entry, path.extname(entry))
      if (commands.has(name)) continue
      try {
        const file = path.join(absolute, entry)
        const text = readFileSync(file, "utf8")
        const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
        const { meta, body } = parseFrontmatter(
          clean.slice(0, MAX_COMMAND_BYTES),
        )
        if (!body) continue
        commands.set(name, {
          name,
          description:
            typeof meta.description === "string" && meta.description.trim()
              ? meta.description.trim()
              : "project command",
          template: body,
          source: "file",
          file: path.relative(root, file).replace(/\\/g, "/"),
        })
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
 * the arguments as a separate paragraph so the template stays intact.
 */
export function composeCommand(template: string, args: string): string {
  const parsed = splitArguments(args)
  const original = template
  let content = template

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
