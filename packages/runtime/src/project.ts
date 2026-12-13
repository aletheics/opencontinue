import { existsSync, globSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

import { normalizePermissionMode, type PermissionMode } from "./permissions.js"

export type PermissionEffect = "allow" | "ask" | "deny"

/** One rule in the OpenCode permission model. */
export type PermissionRuleConfig = {
  action: string
  resource: string
  effect: PermissionEffect
}

export type AgentModeConfig = "primary" | "subagent" | "all"

/** A named agent from `opencontinue.json` or an agent Markdown file. */
export type AgentConfig = {
  id: string
  name: string
  description?: string
  model?: string
  prompt?: string
  mode: AgentModeConfig
  hidden: boolean
  steps?: number
  permissions: PermissionRuleConfig[]
  disabled?: boolean
}

export type CommandConfig = {
  name: string
  description: string
  template: string
  agent?: string
  model?: string
}

export type McpServerConfig = {
  name: string
  /** Inferred from `url`: HTTP (or SSE when configured), stdio otherwise. */
  transport?: "stdio" | "http" | "sse"
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  /** Streamable HTTP endpoint for remote servers. */
  url?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

export type ProjectConfig = {
  permissionMode?: PermissionMode
  /** Legacy tool-name lists, kept for projects written before rule sets. */
  allow: string[]
  ask: string[]
  deny: string[]
  /** OpenCode-style rules; evaluated last-match-wins. */
  rules: PermissionRuleConfig[]
  instructions: string
  instructionsFiles: string[]
  /** Default model reference, `provider/model`. */
  model?: string
  /** Default primary agent id. */
  agent?: string
  agents: AgentConfig[]
  /** Local stdio MCP servers. Remote servers are not supported yet. */
  mcp: McpServerConfig[]
  /** Automatic context compaction after a run crosses the threshold. */
  compaction: { auto: boolean; threshold: number }
  /** Named slash commands from the `commands` config object. */
  commands: CommandConfig[]
}

const MAX_INSTRUCTION_BYTES = 20_000
const DEFAULT_INSTRUCTIONS = [".opencontinue/AGENTS.md", "AGENTS.md"]
const CONFIG_CANDIDATES = [
  ".opencontinue/opencontinue.json",
  "opencontinue.json",
]

const MODES: readonly AgentModeConfig[] = ["primary", "subagent", "all"]

/**
 * Reads project configuration and instruction files. Missing or malformed
 * files are ignored; the server still starts.
 */
export function loadProjectConfig(workspace: string): ProjectConfig {
  const root = path.resolve(workspace)
  const parsed = readProjectJson(root)

  const permissions = parsed.permissions
  const permissionMode = normalizePermissionMode(
    isRecord(permissions) ? permissions.mode : undefined,
  )
  const allow = isRecord(permissions) ? stringList(permissions.allow) : []
  const ask = isRecord(permissions) ? stringList(permissions.ask) : []
  const deny = isRecord(permissions) ? stringList(permissions.deny) : []

  const rules = parseRules(permissions)

  const listed = instructionList(parsed.instructions)
  const instructionsFiles = expandInstructions(root, listed)
  const instructions = instructionsFiles
    .map((file) => {
      const text = readFileSync(file, "utf8")
      const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
      return clean.slice(0, MAX_INSTRUCTION_BYTES).trim()
    })
    .filter(Boolean)
    .join("\n\n")

  const agents = [
    ...parseConfigAgents(parsed.agents),
    ...loadAgentFiles(root),
  ]

  return {
    permissionMode,
    allow,
    ask,
    deny,
    rules,
    instructions,
    instructionsFiles,
    ...(typeof parsed.model === "string" && parsed.model.trim()
      ? { model: parsed.model.trim() }
      : {}),
    ...(typeof parsed.agent === "string" && parsed.agent.trim()
      ? { agent: parsed.agent.trim() }
      : {}),
    agents,
    mcp: parseMcp(parsed.mcp),
    compaction: parseCompaction(parsed.compaction),
    commands: parseConfigCommands(parsed.commands),
  }
}

/** `commands: { name: { template, description?, agent?, model? } }` */
function parseConfigCommands(value: unknown): CommandConfig[] {
  if (!isRecord(value)) return []
  const commands: CommandConfig[] = []
  for (const [name, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue
    if (entry.disabled === true) continue
    if (!/^[A-Za-z0-9_-]+$/.test(name)) continue
    const template =
      typeof entry.template === "string"
        ? entry.template
        : typeof entry.prompt === "string"
          ? entry.prompt
          : undefined
    if (!template?.trim()) continue
    commands.push({
      name,
      description:
        typeof entry.description === "string" && entry.description.trim()
          ? entry.description.trim()
          : "project command",
      template,
      ...(typeof entry.agent === "string" ? { agent: entry.agent } : {}),
      ...(typeof entry.model === "string" ? { model: entry.model } : {}),
    })
  }
  return commands
}

const DEFAULT_COMPACT_THRESHOLD = 100_000

function parseCompaction(value: unknown): {
  auto: boolean
  threshold: number
} {
  const record = isRecord(value) ? value : {}
  return {
    auto: record.auto !== false,
    threshold: positiveInt(record.threshold) ?? DEFAULT_COMPACT_THRESHOLD,
  }
}

/** Accepts `{ servers: { name: {...} } }` and a bare `{ name: {...} }` map. */
function parseMcp(value: unknown): McpServerConfig[] {
  if (!isRecord(value)) return []
  const record = isRecord(value.servers) ? value.servers : value
  const servers: McpServerConfig[] = []

  for (const [name, entry] of Object.entries(record)) {
    if (!isRecord(entry)) continue
    if (entry.enabled === false || entry.disabled === true) continue
    const timeoutMs = positiveInt(entry.timeout)
    const url = typeof entry.url === "string" ? entry.url : undefined

    if (url) {
      const headers = isRecord(entry.headers)
        ? Object.fromEntries(
            Object.entries(entry.headers).filter(
              (item): item is [string, string] => typeof item[1] === "string",
            ),
          )
        : {}
      servers.push({
        name,
        transport: entry.type === "sse" ? "sse" : "http",
        url,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
      continue
    }

    if (
      typeof entry.type === "string" &&
      entry.type !== "local" &&
      entry.type !== "stdio"
    ) {
      continue
    }

    let command: string | undefined
    let args: string[] = []
    if (Array.isArray(entry.command)) {
      const [first, ...rest] = entry.command
      command = typeof first === "string" ? first : undefined
      args = rest.filter((item): item is string => typeof item === "string")
    } else if (typeof entry.command === "string") {
      command = entry.command
      args = stringList(entry.args)
    }
    if (!command) continue

    const environment = isRecord(entry.environment)
      ? entry.environment
      : isRecord(entry.env)
        ? entry.env
        : {}
    const env: Record<string, string> = {}
    for (const [key, item] of Object.entries(environment)) {
      if (typeof item === "string") env[key] = item
    }

    servers.push({
      name,
      transport: "stdio",
      command,
      args,
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(typeof entry.cwd === "string" ? { cwd: entry.cwd } : {}),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    })
  }

  return servers
}

function readProjectJson(root: string): Record<string, unknown> {
  for (const candidate of CONFIG_CANDIDATES) {
    const file = path.join(root, candidate)
    if (!existsSync(file)) continue
    try {
      const text = readFileSync(file, "utf8")
      const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
      const value = JSON.parse(clean) as unknown
      if (isRecord(value)) return value
    } catch {
      // Try the next candidate.
    }
  }
  return {}
}

/** Rules may be an array of `{action, resource, effect}` or an object shorthand. */
function parseRules(value: unknown): PermissionRuleConfig[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (!isRecord(item)) return []
      const action = typeof item.action === "string" ? item.action : undefined
      const resource = typeof item.resource === "string" ? item.resource : undefined
      const effect = normalizeEffect(item.effect)
      if (!action || !resource || !effect) return []
      return [{ action, resource, effect }]
    })
  }
  if (!isRecord(value)) return []
  // `{ bash: "ask", edit: "deny" }` shorthand.
  return Object.entries(value).flatMap(([action, effect]) => {
    const normalized = normalizeEffect(effect)
    return normalized ? [{ action, resource: "*", effect: normalized }] : []
  })
}

function normalizeEffect(value: unknown): PermissionEffect | undefined {
  return value === "allow" || value === "ask" || value === "deny"
    ? value
    : undefined
}

function instructionList(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (!Array.isArray(value)) return DEFAULT_INSTRUCTIONS
  const items = value.filter((item): item is string => typeof item === "string")
  return items.length > 0 ? items : DEFAULT_INSTRUCTIONS
}

/** Expands workspace-relative globs, dropping paths that escape the workspace. */
function expandInstructions(root: string, listed: string[]): string[] {
  const files: string[] = []
  for (const entry of listed) {
    const pattern = entry.replace(/\\/g, "/")
    if (pattern.includes("*") || pattern.includes("?")) {
      const matched = globSync(pattern, { cwd: root })
        .map((item) => path.resolve(root, String(item)))
        .sort()
      for (const file of matched) {
        if (inside(root, file) && isFile(file)) files.push(file)
      }
      continue
    }
    const file = path.resolve(root, entry)
    if (inside(root, file) && isFile(file)) files.push(file)
  }
  return [...new Set(files)]
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

function parseConfigAgents(value: unknown): AgentConfig[] {
  if (!isRecord(value)) return []
  const agents: AgentConfig[] = []
  for (const [id, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue
    const mode = MODES.find((item) => item === entry.mode) ?? "all"
    const steps = positiveInt(entry.steps)
    const disabled = entry.disabled === true
    agents.push({
      id,
      name:
        typeof entry.name === "string" && entry.name.trim()
          ? entry.name.trim()
          : id,
      ...(typeof entry.description === "string"
        ? { description: entry.description }
        : {}),
      ...(typeof entry.model === "string" ? { model: entry.model } : {}),
      ...(typeof entry.prompt === "string"
        ? { prompt: entry.prompt }
        : typeof entry.system === "string"
          ? { prompt: entry.system }
          : {}),
      mode,
      hidden: entry.hidden === true,
      ...(steps === undefined ? {} : { steps }),
      permissions: parseRules(entry.permissions),
      ...(disabled ? { disabled } : {}),
    })
  }
  return agents
}

/**
 * Reads `.opencontinue/agent/*.md` files. The frontmatter supplies id,
 * description, mode, model, steps, and hidden; the body is the prompt.
 */
function loadAgentFiles(root: string): AgentConfig[] {
  const directory = path.join(root, ".opencontinue", "agent")
  if (!existsSync(directory)) return []
  const files = globSync("*.md", { cwd: directory }).map((item) =>
    path.resolve(directory, String(item)),
  )
  const agents: AgentConfig[] = []
  for (const file of files) {
    const text = readFileSync(file, "utf8")
    const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
    const parsed = parseFrontmatter(clean)
    const id = path.basename(file, path.extname(file))
    const mode = MODES.find((item) => item === parsed.meta.mode) ?? "subagent"
    const steps = positiveInt(parsed.meta.steps)
    agents.push({
      id,
      name:
        typeof parsed.meta.name === "string" && parsed.meta.name.trim()
          ? parsed.meta.name.trim()
          : id,
      ...(typeof parsed.meta.description === "string"
        ? { description: parsed.meta.description }
        : {}),
      ...(typeof parsed.meta.model === "string"
        ? { model: parsed.meta.model }
        : {}),
      ...(parsed.body ? { prompt: parsed.body } : {}),
      mode,
      hidden: parsed.meta.hidden === true || parsed.meta.hidden === "true",
      ...(steps === undefined ? {} : { steps }),
      permissions: parseRules(parsed.meta.permissions),
    })
  }
  return agents
}

type Frontmatter = {
  meta: Record<string, unknown>
  body: string
}

/** A small frontmatter reader: `key: value` lines plus `key: [a, b]` lists. */
export function parseFrontmatter(text: string): Frontmatter {
  const normalized = text.replace(/\r\n/g, "\n")
  if (!normalized.startsWith("---\n")) return { meta: {}, body: text.trim() }
  const end = normalized.indexOf("\n---", 4)
  if (end < 0) return { meta: {}, body: text.trim() }

  const meta: Record<string, unknown> = {}
  for (const line of normalized.slice(4, end).split("\n")) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim())
    if (!match) continue
    const key = match[1]!
    const raw = match[2]!.trim()
    if (!raw) continue
    if (raw.startsWith("[") && raw.endsWith("]")) {
      meta[key] = raw
        .slice(1, -1)
        .split(",")
        .map((item) => item.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean)
    } else if (raw === "true" || raw === "false") {
      meta[key] = raw === "true"
    } else if (/^\d+$/.test(raw)) {
      meta[key] = Number(raw)
    } else {
      meta[key] = raw.replace(/^["']|["']$/g, "")
    }
  }

  const body = normalized.slice(end + 4).replace(/^-+\s*/, "").trim()
  return { meta, body }
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value)
    return parsed > 0 ? parsed : undefined
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : []
}

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file)
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
}
