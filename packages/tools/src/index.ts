import { spawn } from "node:child_process"
import { promises as fs } from "node:fs"
import path from "node:path"

import type { ToolDefinition } from "@opencontinue/providers"
import { applyPatch, createTwoFilesPatch, parsePatch } from "diff"
import { z } from "zod"
import { zodToJsonSchema } from "zod-to-json-schema"

import { decodeOutput, killProcessTree, resolveShell } from "./shell.js"
import { websearchTool } from "./websearch.js"
import { webfetchTool } from "./webfetch.js"

export * from "./files.js"
export {
  parseSearchResults,
  websearchTool,
  type SearchResult,
} from "./websearch.js"
export { htmlToText, webfetchTool } from "./webfetch.js"
export {
  decodeOutput,
  killProcessTree,
  resolveShell,
  shellArgs,
} from "./shell.js"

export type ToolCapability = "read" | "write" | "execute"

export type BackgroundTaskStart = {
  sessionId: string
  command: string
  cwd: string
  env?: NodeJS.ProcessEnv
  runId?: string
  callId?: string
}

export type ForegroundShellInput = {
  sessionId: string
  command: string
  cwd: string
  env?: NodeJS.ProcessEnv
  runId?: string
  callId?: string
  timeoutMs?: number
  signal?: AbortSignal
}

export type BackgroundTaskStarter = {
  start(input: BackgroundTaskStart): { id: string }
  /** Run a foreground command that can later be promoted to a task. */
  runForeground?(input: ForegroundShellInput): Promise<ToolOutput>
}

export type SubagentRequest = {
  description: string
  prompt: string
  agent?: string
}

export type SubagentResult = {
  sessionId: string
  output: string
}

export type SubagentRunner = {
  run(request: SubagentRequest): Promise<SubagentResult>
}

export type QuestionOption = {
  label: string
  description?: string
}

export type QuestionPrompt = {
  question: string
  header?: string
  options?: QuestionOption[]
  multiple?: boolean
}

export type QuestionAnswer = {
  answers: string[]
  cancelled?: boolean
}

export type QuestionRunner = {
  ask(questions: QuestionPrompt[]): Promise<QuestionAnswer>
}

export type ToolContext = {
  workspace: string
  sessionId: string
  runId?: string
  callId?: string
  signal?: AbortSignal
  /** Sanitized child-process environment; defaults to process.env. */
  env?: NodeJS.ProcessEnv
  /** Absolute roots a shell command must not reference. */
  blockedPaths?: readonly string[]
  /** Present when the transport can own tasks that outlive the tool call. */
  background?: BackgroundTaskStarter
  /** Present when the runtime can run a child agent session. */
  subagent?: SubagentRunner
  /** Present when the runtime can ask the user a structured question. */
  question?: QuestionRunner
}

export type ToolOutput =
  | string
  | {
      output: string
      diff?: string
      /** The tool ran but reported a domain failure, such as a non-zero shell exit. */
      failed?: boolean
      exitCode?: number | null
      timedOut?: boolean
      /** Set when this call started a task instead of waiting for it. */
      backgroundTaskId?: string
    }

export type ToolPreview = {
  detail?: string
  diff?: string
}

export type Tool = {
  name: string
  description: string
  capability: ToolCapability
  input: z.ZodTypeAny
  /** Raw JSON Schema for providers, overriding the schema derived from `input`. */
  parameters?: unknown
  execute(raw: unknown, context: ToolContext): Promise<ToolOutput>
  preview?(raw: unknown, context: ToolContext): Promise<ToolPreview>
}

/** Why a tool was allowed to run. `auto` is the only mode label the TUI shows. */
export type AuthorizationReason = "auto" | "allow" | "read" | "user"

export type PermissionDecision = {
  approved: boolean
  reason?: AuthorizationReason
}

export type ToolExecution =
  | {
      ok: true
      output: string
      diff?: string
      failed?: boolean
      exitCode?: number | null
      timedOut?: boolean
      backgroundTaskId?: string
      authorization?: AuthorizationReason
    }
  | { ok: false; error: string }

export interface PermissionGate {
  authorize(
    tool: Tool,
    input: unknown,
    context: ToolContext,
  ): Promise<boolean | PermissionDecision>
  /** Route a child session's prompts to its parent's permission card. */
  linkSession?(childSessionId: string, parentSessionId: string): void
}

const MAX_READ_LINES = 2000
const MAX_OUTPUT_CHARS = 50_000
const MAX_GLOB = 500
const MAX_GREP = 200
const MAX_SEARCH_FILE_BYTES = 512_000

function missingFile(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

/**
 * Confine a path to the workspace, including symlinks/junctions. The lexical
 * check runs first; then the nearest existing ancestor (or the target itself
 * when it exists) is resolved with realpath so a link cannot escape.
 */
async function resolveInside(
  workspace: string,
  inputPath: string,
): Promise<string> {
  const root = await fs.realpath(path.resolve(workspace))
  const target = path.resolve(root, inputPath)
  const relative = path.relative(root, target)
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path is outside the workspace: ${inputPath}`)
  }

  let probe = target
  for (;;) {
    try {
      const real = await fs.realpath(probe)
      const inside = path.relative(root, real)
      if (inside.startsWith("..") || path.isAbsolute(inside)) {
        throw new Error(`Path is outside the workspace: ${inputPath}`)
      }
      break
    } catch (error) {
      if (!missingFile(error)) throw error
      const parent = path.dirname(probe)
      if (parent === probe) {
        throw new Error(`Path is outside the workspace: ${inputPath}`)
      }
      probe = parent
    }
  }

  return target
}

function truncate(text: string, max = MAX_OUTPUT_CHARS): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n...(truncated ${text.length - max} chars)`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const readInput = z.object({
  path: z.string().describe("File or directory to read"),
  offset: z.number().int().positive().optional().describe("1-based line to start reading"),
  limit: z.number().int().positive().max(MAX_READ_LINES).optional().describe("Maximum lines to read"),
})

export const readTool: Tool = {
  name: "read",
  description: "Read a file or list a directory inside the workspace. Prefer this over cat/ls.",
  capability: "read",
  input: readInput,
  async execute(raw, context) {
    const { path: inputPath, offset = 1, limit = MAX_READ_LINES } = readInput.parse(raw)
    const target = await resolveInside(context.workspace, inputPath)
    const stat = await fs.stat(target)

    if (stat.isDirectory()) {
      const entries = await fs.readdir(target, { withFileTypes: true })
      return (
        entries
          .sort((left, right) => left.name.localeCompare(right.name))
          .slice(0, limit)
          .map((entry) => `${entry.isDirectory() ? "dir " : "file"} ${entry.name}`)
          .join("\n") || "(empty directory)"
      )
    }

    const content = await fs.readFile(target, "utf8")
    const lines = content.split(/\r?\n/)
    const start = Math.max(0, offset - 1)
    const selected = lines.slice(start, start + limit)
    return truncate(selected.map((line, index) => `${start + index + 1}: ${line}`).join("\n")) || "(empty file)"
  },
}

const writeInput = z.object({
  path: z.string().describe("File to create or overwrite"),
  content: z.string().describe("New file content"),
})

export const writeTool: Tool = {
  name: "write",
  description: "Create or overwrite a file inside the workspace.",
  capability: "write",
  input: writeInput,
  async preview(raw, context) {
    const { path: inputPath, content } = writeInput.parse(raw)
    const target = await resolveInside(context.workspace, inputPath)
    const before = await fs.readFile(target, "utf8").catch(() => "")
    const diff = createTwoFilesPatch(inputPath, inputPath, before, content, "", "")
    return { detail: inputPath, diff: diff.trim() ? diff : undefined }
  },
  async execute(raw, context) {
    const { path: inputPath, content } = writeInput.parse(raw)
    const target = await resolveInside(context.workspace, inputPath)
    const before = await fs.readFile(target, "utf8").catch(() => "")
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, content, "utf8")
    const diff = createTwoFilesPatch(inputPath, inputPath, before, content, "", "")
    return {
      output: `Wrote ${content.length} characters to ${inputPath}`,
      diff: diff.trim() ? diff : undefined,
    }
  },
}

const editInput = z.object({
  path: z.string().describe("File to edit"),
  oldString: z.string().describe("Exact text to replace"),
  newString: z.string().describe("Replacement text"),
  replaceAll: z.boolean().optional().describe("Replace every occurrence instead of requiring a unique match"),
})

/**
 * Replace exact text, accepting LF model output in a CRLF file. Mixed line
 * endings are normalized to CRLF when a fallback match is needed.
 */
function replaceText(
  content: string,
  oldString: string,
  newString: string,
  replaceAll: boolean,
): { updated: string; count: number } | undefined {
  const direct = content.split(oldString).length - 1
  if (direct > 0) {
    return {
      updated: replaceAll
        ? content.split(oldString).join(newString)
        : content.replace(oldString, newString),
      count: direct,
    }
  }

  if (!content.includes("\r\n")) return undefined

  const lfContent = content.replace(/\r\n/g, "\n")
  const lfOld = oldString.replace(/\r\n/g, "\n")
  const count = lfContent.split(lfOld).length - 1
  if (count === 0) return undefined

  const lfNew = newString.replace(/\r\n/g, "\n")
  const updated = replaceAll
    ? lfContent.split(lfOld).join(lfNew)
    : lfContent.replace(lfOld, lfNew)
  return { updated: updated.replace(/\n/g, "\r\n"), count }
}

export const editTool: Tool = {
  name: "edit",
  description:
    "Replace an exact string in a file. By default oldString must appear exactly once; set replaceAll to override.",
  capability: "write",
  input: editInput,
  async preview(raw, context) {
    const { path: inputPath, oldString, newString, replaceAll = false } = editInput.parse(raw)
    if (!oldString || oldString === newString) return { detail: inputPath }

    const target = await resolveInside(context.workspace, inputPath)
    const content = await fs.readFile(target, "utf8")
    const replacement = replaceText(content, oldString, newString, replaceAll)
    if (!replacement || (replacement.count > 1 && !replaceAll)) {
      return { detail: inputPath }
    }

    const diff = createTwoFilesPatch(
      inputPath,
      inputPath,
      content,
      replacement.updated,
      "",
      "",
    )
    return { detail: inputPath, diff: diff.trim() ? diff : undefined }
  },
  async execute(raw, context) {
    const { path: inputPath, oldString, newString, replaceAll = false } = editInput.parse(raw)
    if (!oldString) throw new Error("oldString must not be empty")
    if (oldString === newString) throw new Error("oldString and newString must differ")

    const target = await resolveInside(context.workspace, inputPath)
    const content = await fs.readFile(target, "utf8")
    const replacement = replaceText(content, oldString, newString, replaceAll)
    if (!replacement) throw new Error(`oldString not found in ${inputPath}`)
    if (replacement.count > 1 && !replaceAll) {
      throw new Error(
        `oldString appears ${replacement.count} times in ${inputPath}; make it unique or set replaceAll`,
      )
    }

    const updated = replacement.updated
    const count = replacement.count
    await fs.writeFile(target, updated, "utf8")
    const diff = createTwoFilesPatch(inputPath, inputPath, content, updated, "", "")
    return {
      output: `Replaced ${replaceAll ? count : 1} occurrence(s) in ${inputPath}`,
      diff: diff.trim() ? diff : undefined,
    }
  },
}

const globInput = z.object({
  pattern: z.string().describe('Glob pattern, for example "**/*.ts"'),
  path: z.string().optional().describe("Directory to search, defaults to the workspace root"),
  limit: z.number().int().positive().max(MAX_GLOB).optional().describe("Maximum number of paths"),
})

export const globTool: Tool = {
  name: "glob",
  description: "Find files by glob pattern inside the workspace.",
  capability: "read",
  input: globInput,
  async execute(raw, context) {
    const { pattern, path: searchPath = ".", limit = MAX_GLOB } = globInput.parse(raw)
    const root = await resolveInside(context.workspace, searchPath)
    const results: string[] = []

    for await (const entry of fs.glob(pattern, {
      cwd: root,
      exclude: ["**/node_modules/**", "**/.git/**"],
    })) {
      results.push(String(entry))
      if (results.length >= limit) break
    }

    results.sort()
    return results.length ? results.join("\n") : "No files found"
  },
}

const grepInput = z.object({
  pattern: z.string().min(1).describe("Literal text or regular expression"),
  path: z.string().optional().describe("File or directory to search"),
  include: z.string().optional().describe('Glob filter, for example "*.ts"'),
  literal: z.boolean().optional().describe("Treat pattern as literal text"),
  caseSensitive: z.boolean().optional().describe("Use case-sensitive matching (default true)"),
  limit: z.number().int().positive().max(MAX_GREP).optional().describe("Maximum matching lines"),
})

export const grepTool: Tool = {
  name: "grep",
  description: "Search file contents inside the workspace and return matching paths and line numbers.",
  capability: "read",
  input: grepInput,
  async execute(raw, context) {
    const {
      pattern,
      path: searchPath = ".",
      include,
      literal = false,
      caseSensitive = true,
      limit = MAX_GREP,
    } = grepInput.parse(raw)

    const root = await resolveInside(context.workspace, searchPath)
    const stat = await fs.stat(root)

    const matcher = (() => {
      if (literal) {
        const needle = caseSensitive ? pattern : pattern.toLowerCase()
        return (line: string) => (caseSensitive ? line : line.toLowerCase()).includes(needle)
      }
      let regex: RegExp
      try {
        regex = new RegExp(pattern, caseSensitive ? "" : "i")
      } catch (error) {
        throw new Error(`Invalid regular expression: ${messageOf(error)}`)
      }
      return (line: string) => regex.test(line)
    })()

    const files: string[] = []
    if (stat.isFile()) {
      files.push(root)
    } else {
      const globPattern = include ? (include.includes("/") ? include : `**/${include}`) : "**/*"
      for await (const entry of fs.glob(globPattern, {
        cwd: root,
        exclude: ["**/node_modules/**", "**/.git/**"],
      })) {
        files.push(path.resolve(root, String(entry)))
      }
    }

    const matches: string[] = []
    for (const file of files) {
      if (matches.length >= limit) break
      try {
        const info = await fs.stat(file)
        if (!info.isFile() || info.size > MAX_SEARCH_FILE_BYTES) continue
        const content = await fs.readFile(file, "utf8")
        if (content.includes("\0")) continue
        const lines = content.split(/\r?\n/)
        for (let index = 0; index < lines.length && matches.length < limit; index++) {
          const line = lines[index] ?? ""
          if (matcher(line)) {
            matches.push(`${path.relative(context.workspace, file)}:${index + 1}: ${line}`)
          }
        }
      } catch {
        // Unreadable files are skipped.
      }
    }

    return matches.length ? matches.join("\n") : "No matches found"
  },
}

const bashInput = z.object({
  command: z.string().min(1).describe("Shell command to run"),
  cwd: z.string().optional().describe("Working directory, defaults to the workspace root"),
  timeoutMs: z.number().int().positive().max(600_000).optional().describe("Timeout in milliseconds"),
  background: z
    .boolean()
    .optional()
    .describe(
      "Start the command as a background task and return immediately. Use for dev servers, watchers, and long builds.",
    ),
})

const patchInput = z.object({
  patch: z
    .string()
    .min(1)
    .describe(
      "Unified diff or git patch text. Use --- /dev/null for new files and +++ /dev/null for deletions.",
    ),
})

function patchPath(name: string | undefined): string | undefined {
  if (!name) return undefined
  const trimmed = name.trim()
  if (trimmed === "/dev/null") return undefined
  const unquoted = trimmed.startsWith('"') && trimmed.endsWith('"')
    ? trimmed.slice(1, -1)
    : trimmed
  return unquoted.replace(/^[ab]\//, "")
}

/** Paths named by a unified diff, used for permission resources and previews. */
export function patchPaths(patch: string): string[] {
  const paths = new Set<string>()
  for (const line of patch.split(/\r?\n/)) {
    const match = /^(?:\+\+\+|---) (?:[ab]\/)?(.+?)(?:\t.*)?$/.exec(line)
    if (!match) continue
    const value = match[1]!.trim()
    if (!value || value === "/dev/null") continue
    paths.add(value.replace(/^"(.*)"$/, "$1").replace(/^[ab]\//, ""))
  }
  return [...paths]
}

type PatchPlan = {
  target: string
  content: string | null
  remove?: string
}

export const patchTool: Tool = {
  name: "patch",
  description:
    "Apply a unified diff or git patch to the workspace. Supports creating, updating, renaming, and deleting files. Prefer edit for a single small replacement.",
  capability: "write",
  input: patchInput,
  async preview(raw) {
    const { patch } = patchInput.parse(raw)
    const paths = patchPaths(patch)
    return {
      detail: paths.length ? paths.join(", ") : "patch",
      diff: patch,
    }
  },
  async execute(raw, context) {
    const { patch } = patchInput.parse(raw)
    let files
    try {
      files = parsePatch(patch)
    } catch (error) {
      throw new Error(
        `Invalid patch: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (files.length === 0) throw new Error("Patch contains no files")

    const plans: PatchPlan[] = []
    for (const file of files) {
      const oldPath = patchPath(file.oldFileName)
      const newPath = patchPath(file.newFileName)
      if (!oldPath && !newPath) continue
      const target = newPath ?? oldPath!

      let source = ""
      if (oldPath) {
        try {
          source = await fs.readFile(
            await resolveInside(context.workspace, oldPath),
            "utf8",
          )
        } catch (error) {
          if (!missingFile(error)) throw error
          throw new Error(`File not found for patch: ${oldPath}`)
        }
      }

      let applied: string | false
      try {
        applied = applyPatch(source, file)
      } catch (error) {
        throw new Error(
          `Patch does not apply to ${target}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      if (applied === false) {
        throw new Error(`Patch does not apply to ${target}`)
      }
      const content = applied

      if (!newPath) {
        if (content.length > 0) {
          throw new Error(`Deletion patch leaves content in ${target}`)
        }
        plans.push({ target, content: null })
        continue
      }

      plans.push({
        target,
        content,
        ...(oldPath && oldPath !== newPath ? { remove: oldPath } : {}),
      })
    }
    if (plans.length === 0) throw new Error("Patch contains no files")

    // Apply only after every file patch has been validated, so a bad hunk
    // cannot leave the workspace half-patched.
    let created = 0
    let updated = 0
    let deleted = 0
    for (const plan of plans) {
      const absolute = await resolveInside(context.workspace, plan.target)
      if (plan.content === null) {
        await fs.unlink(absolute)
        deleted++
        continue
      }
      const existed = await fs
        .stat(absolute)
        .then((stat) => stat.isFile())
        .catch(() => false)
      await fs.mkdir(path.dirname(absolute), { recursive: true })
      await fs.writeFile(absolute, plan.content, "utf8")
      if (existed) updated++
      else created++
      if (plan.remove) {
        await fs.unlink(await resolveInside(context.workspace, plan.remove))
        deleted++
      }
    }

    return {
      output: `Applied patch: ${created} created, ${updated} updated, ${deleted} deleted`,
      diff: patch,
    }
  },
}

const MAX_SUBAGENT_OUTPUT = 20_000

const subagentInput = z.object({
  description: z
    .string()
    .min(1)
    .max(120)
    .describe("Short 3-5 word label shown to the user"),
  prompt: z.string().min(1).describe("Complete task for the child agent"),
  agent: z
    .string()
    .optional()
    .describe("Agent id for the child session; defaults to the current agent"),
})

export const subagentTool: Tool = {
  name: "subagent",
  description:
    "Run a focused task in a child session and return its final answer. Use for independent research or a self-contained side task; the child cannot spawn another subagent.",
  capability: "execute",
  input: subagentInput,
  async execute(raw, context) {
    const { description, prompt, agent } = subagentInput.parse(raw)
    if (!context.subagent) {
      throw new Error("Subagents are not available in this transport")
    }
    const result = await context.subagent.run({
      description,
      prompt,
      ...(agent === undefined ? {} : { agent }),
    })
    const output =
      result.output.length > MAX_SUBAGENT_OUTPUT
        ? `${result.output.slice(0, MAX_SUBAGENT_OUTPUT)}\n...(truncated)`
        : result.output
    return `Subagent ${description} finished in session ${result.sessionId}.\n\n${output}`
  },
}

const questionInput = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().min(1).describe("The question to ask"),
        header: z
          .string()
          .optional()
          .describe("Short label shown above the question"),
        options: z
          .array(
            z.object({
              label: z.string().min(1),
              description: z.string().optional(),
            }),
          )
          .max(9)
          .optional()
          .describe("Selectable choices; omit for a free-text answer"),
        multiple: z
          .boolean()
          .optional()
          .describe("Allow selecting more than one option"),
      }),
    )
    .min(1)
    .max(5)
    .describe("One or more questions to ask"),
})

export const questionTool: Tool = {
  name: "question",
  description:
    "Ask the user a structured question when a requirement is ambiguous. Prefer options for decisions; omit options for free text. Use sparingly.",
  capability: "read",
  input: questionInput,
  async execute(raw, context) {
    const { questions } = questionInput.parse(raw)
    if (!context.question) {
      throw new Error("Questions are not available in this transport")
    }
    const result = await context.question.ask(questions)
    if (result.cancelled) {
      return "The user dismissed the question. Proceed with the best available judgment and state the assumption you made."
    }
    return questions
      .map(
        (question, index) =>
          `Q: ${question.question}\nA: ${result.answers[index] ?? "(no answer)"}`,
      )
      .join("\n\n")
  },
}

const todoStatus = z.enum(["pending", "in_progress", "completed"])

const todoInput = z.object({
  todos: z
    .array(
      z.object({
        content: z.string().min(1).describe("Imperative task description"),
        status: todoStatus.describe("pending, in_progress, or completed"),
        activeForm: z
          .string()
          .optional()
          .describe("Present-continuous label shown while in progress"),
      }),
    )
    .max(12)
    .describe("The complete task list, in order; replace it on every update"),
})

export const todoTool: Tool = {
  name: "todo",
  description:
    "Maintain a short task list for multi-step work. Call with the complete list whenever a task starts, finishes, or changes. Use three or more meaningful steps; skip it for simple questions. Keep at most one task in_progress.",
  capability: "read",
  input: todoInput,
  async execute(raw) {
    const { todos } = todoInput.parse(raw)
    const active = todos.filter((todo) => todo.status === "in_progress").length
    if (active > 1) {
      throw new Error("Only one todo may be in_progress")
    }

    const done = todos.filter((todo) => todo.status === "completed").length
    return `${done}/${todos.length} complete`
  },
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  )
}

/**
 * Best-effort guard against shell commands that name a protected absolute
 * path. This is defense-in-depth, not an OS sandbox; scripts can still build
 * paths at runtime.
 */
function assertAllowedCommand(
  command: string,
  workspace: string,
  blockedPaths: readonly string[],
): void {
  if (blockedPaths.length === 0) return

  const tokens = new Set<string>()
  const patterns = [
    /[A-Za-z]:[\\/][^"'`\s;&|<>]*/g,
    /\\\\[^"'`\s;&|<>]+/g,
    /(?:^|[\s"'=])(\/[^"'`\s;&|<>]*)/g,
    /(?:^|[\s"'=])(\.\.[\\/][^"'`\s;&|<>]*)/g,
  ]

  for (const pattern of patterns) {
    for (const match of command.matchAll(pattern)) {
      const token = (match[1] ?? match[0]).replace(/[),;]+$/, "")
      if (token) tokens.add(token)
    }
  }

  for (const token of tokens) {
    const candidate = path.isAbsolute(token)
      ? token
      : path.resolve(workspace, token)
    if (inside(workspace, candidate)) continue
    if (blockedPaths.some((blocked) => inside(blocked, candidate))) {
      throw new Error(`Command references a protected path: ${token}`)
    }
  }
}

export const bashTool: Tool = {
  name: "bash",
  description: "Run a shell command inside the workspace and return combined stdout/stderr.",
  capability: "execute",
  input: bashInput,
  async execute(raw, context) {
    const { command, cwd = ".", timeoutMs = 120_000, background = false } =
      bashInput.parse(raw)
    const workdir = await resolveInside(context.workspace, cwd)

    if (context.signal?.aborted) throw new Error("Aborted")
    assertAllowedCommand(command, workdir, context.blockedPaths ?? [])

    if (background) {
      if (!context.background) {
        throw new Error("Background tasks are not available in this transport")
      }
      const task = context.background.start({
        sessionId: context.sessionId,
        command,
        cwd: workdir,
        env: context.env,
        runId: context.runId,
        callId: context.callId,
      })
      return {
        output: `Background task ${task.id} started: ${command}\nUse /tasks to view output or stop it.`,
        backgroundTaskId: task.id,
      }
    }

    if (context.background?.runForeground) {
      return context.background.runForeground({
        sessionId: context.sessionId,
        command,
        cwd: workdir,
        env: context.env,
        runId: context.runId,
        callId: context.callId,
        timeoutMs,
        signal: context.signal,
      })
    }

    const shell = resolveShell(command)
    const maxBytes = MAX_OUTPUT_CHARS * 4

    return await new Promise<ToolOutput>((resolve, reject) => {
      const child = spawn(shell.file, shell.args, {
        cwd: workdir,
        env: {
          ...(context.env ?? process.env),
          OPENCONTINUE_SESSION_ID: context.sessionId,
        },
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      })

      const chunks: Buffer[] = []
      let bytes = 0
      let truncated = false
      let timedOut = false
      let forceTimer: ReturnType<typeof setTimeout> | undefined

      const append = (chunk: Buffer) => {
        if (bytes >= maxBytes) {
          truncated = true
          return
        }
        const take = chunk.subarray(0, maxBytes - bytes)
        chunks.push(take)
        bytes += take.length
        if (take.length < chunk.length) truncated = true
      }

      child.stdout?.on("data", append)
      child.stderr?.on("data", append)

      const stop = () => {
        killProcessTree(child)
        if (process.platform !== "win32") {
          if (forceTimer) clearTimeout(forceTimer)
          forceTimer = setTimeout(() => {
            killProcessTree(child, "SIGKILL")
          }, 2_000)
        }
      }

      const timer = setTimeout(() => {
        timedOut = true
        stop()
      }, timeoutMs)

      const abort = () => stop()
      if (context.signal?.aborted) abort()
      else context.signal?.addEventListener("abort", abort, { once: true })

      const cleanup = () => {
        clearTimeout(timer)
        if (forceTimer) clearTimeout(forceTimer)
        context.signal?.removeEventListener("abort", abort)
      }

      child.on("error", (error) => {
        cleanup()
        reject(error)
      })

      child.on("close", (code) => {
        cleanup()

        let output = decodeOutput(Buffer.concat(chunks))
        if (output.length > MAX_OUTPUT_CHARS) {
          output = output.slice(0, MAX_OUTPUT_CHARS)
          truncated = true
        }
        if (truncated) output = `${output}\n...(truncated)`

        const failed = code !== 0 || timedOut
        resolve({
          output: [
            output.trimEnd(),
            failed
              ? `Exit code ${code ?? "null"}${timedOut ? " (timed out)" : ""}`
              : "",
          ]
            .filter(Boolean)
            .join("\n"),
          failed,
          exitCode: code,
          timedOut,
        })
      })
    })
  },
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>()

  constructor(
    tools: Tool[] = [
      readTool,
      writeTool,
      editTool,
      globTool,
      grepTool,
      bashTool,
      webfetchTool,
      websearchTool,
      patchTool,
      subagentTool,
      questionTool,
      todoTool,
    ],
  ) {
    for (const tool of tools) this.tools.set(tool.name, tool)
  }

  /** Register or replace a tool by name. */
  add(tool: Tool): void {
    this.tools.set(tool.name, tool)
  }

  list(): Tool[] {
    return [...this.tools.values()]
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name)
  }

  definitions(): ToolDefinition[] {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters:
        tool.parameters ??
        zodToJsonSchema(tool.input, { $refStrategy: "none" }),
    }))
  }

  async execute(
    name: string,
    rawArguments: string,
    context: ToolContext,
    gate?: PermissionGate,
  ): Promise<ToolExecution> {
    const tool = this.tools.get(name)
    if (!tool) return { ok: false, error: `Unknown tool: ${name}` }

    let raw: unknown
    try {
      raw = JSON.parse(rawArguments || "{}")
    } catch {
      return { ok: false, error: "Tool arguments must be valid JSON" }
    }

    const parsed = tool.input.safeParse(raw)
    if (!parsed.success) {
      return { ok: false, error: `Invalid arguments: ${parsed.error.message}` }
    }

    let authorization: AuthorizationReason | undefined
    if (gate) {
      const decision = await gate.authorize(tool, parsed.data, context)
      const approved =
        typeof decision === "boolean" ? decision : decision.approved
      if (!approved) return { ok: false, error: "Permission denied" }
      authorization =
        typeof decision === "boolean" ? undefined : decision.reason
    }

    try {
      const result = await tool.execute(parsed.data, context)
      if (typeof result === "string") {
        return {
          ok: true,
          output: result,
          ...(authorization === undefined ? {} : { authorization }),
        }
      }
      return {
        ok: true,
        output: result.output,
        ...(result.diff === undefined ? {} : { diff: result.diff }),
        ...(result.failed ? { failed: true } : {}),
        ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
        ...(result.timedOut ? { timedOut: true } : {}),
        ...(result.backgroundTaskId === undefined
          ? {}
          : { backgroundTaskId: result.backgroundTaskId }),
        ...(authorization === undefined ? {} : { authorization }),
      }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  }
}
