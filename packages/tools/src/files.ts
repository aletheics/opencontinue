import { promises as fs } from "node:fs"
import path from "node:path"

const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".next",
  ".turbo",
  ".cache",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
])

export type ListFilesOptions = {
  limit?: number
  /** Include directory entries (with a trailing slash) in the result. */
  includeDirectories?: boolean
}

type IgnoreRule = {
  pattern: RegExp
  directoryOnly: boolean
}

/**
 * Reads the root `.gitignore` so completion and search do not crawl local
 * reference checkouts or generated output. This is a deliberately small
 * subset: comments, negation, and nested ignore files are not supported.
 */
async function loadIgnoreRules(root: string): Promise<IgnoreRule[]> {
  let text: string
  try {
    text = await fs.readFile(path.join(root, ".gitignore"), "utf8")
  } catch {
    return []
  }

  const rules: IgnoreRule[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#") || line.startsWith("!")) continue
    const directoryOnly = line.endsWith("/")
    const anchored = line.startsWith("/")
    const body = line.replace(/^\/+/, "").replace(/\/+$/, "")
    if (!body) continue

    let source = ""
    for (let index = 0; index < body.length; index++) {
      const character = body[index]!
      if (character === "*") {
        if (body[index + 1] === "*") {
          source += ".*"
          index++
        } else {
          source += "[^/]*"
        }
      } else if (character === "?") {
        source += "[^/]"
      } else {
        source += character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      }
    }

    const prefix = anchored || body.includes("/") ? "^" : "^(?:.*/)?"
    rules.push({ pattern: new RegExp(`${prefix}${source}$`), directoryOnly })
  }
  return rules
}

function ignoredBy(rules: IgnoreRule[], relative: string, directory: boolean): boolean {
  return rules.some(
    (rule) =>
      (!rule.directoryOnly || directory) && rule.pattern.test(relative),
  )
}

/**
 * Lists regular files under a workspace for prompt completion. Hidden files
 * are included, heavy generated directories are skipped, and symlinks are not
 * followed. Paths use forward slashes on every platform.
 */
export async function listWorkspaceFiles(
  workspace: string,
  options: ListFilesOptions = {},
): Promise<string[]> {
  const limit = Math.max(1, options.limit ?? 2000)
  const root = path.resolve(workspace)
  const files: string[] = []
  const ignore = await loadIgnoreRules(root)

  const walk = async (directory: string, relative: string): Promise<void> => {
    if (files.length >= limit) return

    let entries
    try {
      entries = await fs.readdir(directory, { withFileTypes: true })
    } catch {
      return
    }

    for (const entry of entries) {
      if (files.length >= limit) return
      if (entry.isSymbolicLink()) continue

      const nextRelative = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (options.includeDirectories) files.push(`${nextRelative}/`)
        if (IGNORED_DIRECTORIES.has(entry.name)) continue
        if (ignoredBy(ignore, nextRelative, true)) continue
        await walk(path.join(directory, entry.name), nextRelative)
      } else if (entry.isFile()) {
        if (ignoredBy(ignore, nextRelative, false)) continue
        files.push(nextRelative)
      }
    }
  }

  await walk(root, "")
  return files.sort((left, right) => left.localeCompare(right))
}
