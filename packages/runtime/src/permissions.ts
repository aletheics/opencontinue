import { randomUUID } from "node:crypto"

import type { SessionStore } from "@opencontinue/core"
import type {
  PermissionEffect,
  PermissionMode,
  PermissionPolicy,
  PermissionRule,
} from "@opencontinue/protocol"
import type {
  PermissionDecision,
  PermissionGate,
  Tool,
  ToolContext,
} from "@opencontinue/tools"

export type { PermissionMode, PermissionPolicy }

export const PERMISSION_MODES: readonly PermissionMode[] = [
  "plan",
  "confirm",
  "auto",
]

/**
 * Canonical modes are plan, confirm, and auto. Config files written before
 * the rename used readonly and ask; map them so existing projects keep working.
 */
export function normalizePermissionMode(value: unknown): PermissionMode | undefined {
  if (value === "plan" || value === "readonly") return "plan"
  if (value === "confirm" || value === "ask") return "confirm"
  if (value === "auto") return "auto"
  return undefined
}

const EMPTY_POLICY: PermissionPolicy = { allow: [], ask: [], deny: [] }

type PermissionReply = "once" | "always" | "reject"

type Pending = {
  /** Session whose transcript shows the request (the parent for a child run). */
  sessionId: string
  /** Child session that made the request, when it was linked to a parent. */
  childSessionId?: string
  tool: string
  action: string
  settle: (approved: boolean, reply?: PermissionReply, message?: string) => void
}

export type PermissionBrokerOptions = {
  /** Project-level rules, evaluated before the mode defaults. */
  rules?: readonly PermissionRule[]
  /** Rules that depend on the session's selected agent. */
  rulesForSession?: (sessionId: string) => readonly PermissionRule[]
}

const HIGH_RISK_COMMAND: RegExp[] = [
  /(^|[;&|]\s*)(rm|rmdir|del|erase|unlink|shred)\s/i,
  /\b(mkfs(?:\.\w+)?|dd)\s/i,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  /\b(taskkill|pkill|killall)\b/i,
  /\b(sudo|doas|runas)\b/i,
  /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s+\.)/i,
  /\bgit\s+push\b[\s\S]*--force/i,
  /\b(chmod|chown)\s+-R\b/i,
  /\|\s*(sh|bash|zsh|pwsh|powershell|cmd)(\s|$)/i,
  /\b(curl|wget|iwr|Invoke-WebRequest)\b[\s\S]*\|\s*(sh|bash|iex|Invoke-Expression)\b/i,
  /\b(Invoke-Expression|iex)\b/i,
  /\bRemove-Item\b/i,
  /\bformat\s+[a-z]:/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
]

/** Conservative shell-command risk check used by Auto mode. */
export function isHighRiskCommand(command: string): boolean {
  return HIGH_RISK_COMMAND.some((pattern) => pattern.test(command))
}

function commandOf(input: unknown): string {
  if (typeof input !== "object" || input === null) return ""
  const command = (input as Record<string, unknown>).command
  return typeof command === "string" ? command : ""
}

export function permissionDetail(name: string, input: unknown): string {
  const value =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}
  const text = (key: string): string | undefined =>
    typeof value[key] === "string" ? (value[key] as string) : undefined

  const detail =
    name === "bash"
      ? text("command")
      : text("path") ?? text("pattern") ?? text("query") ?? JSON.stringify(input)

  return (detail ?? "").replace(/\s+/g, " ").trim()
}

/** The canonical rule action for a tool. Write and edit share `edit`. */
export function permissionActionForTool(name: string): string {
  return name === "write" || name === "edit" ? "edit" : name
}

/** Aliases checked against rules, so legacy and OpenCode names both work. */
export function permissionActionAliases(name: string): string[] {
  const primary = permissionActionForTool(name)
  if (name.startsWith("mcp__")) return ["mcp", name]
  if (primary === "edit") return ["edit", "write"]
  if (name === "patch") return ["patch", "edit"]
  if (name === "bash") return ["bash", "shell"]
  if (name === "shell") return ["shell", "bash"]
  return [primary]
}

/**
 * The resources a rule is evaluated against. Unknown tools have no resource;
 * only action-wide (`*`) rules apply to them.
 */
export function permissionResources(name: string, input: unknown): string[] {
  const value =
    typeof input === "object" && input !== null
      ? (input as Record<string, unknown>)
      : {}
  const text = (key: string): string | undefined =>
    typeof value[key] === "string" ? (value[key] as string) : undefined
  if (name === "patch") return patchResources(text("patch"))
  if (name === "subagent") return [text("agent") ?? "default"]
  if (name.startsWith("mcp__")) {
    const [, server, ...rest] = name.split("__")
    return [`${server}:${rest.join("__")}`]
  }
  const resource =
    name === "bash" || name === "shell"
      ? text("command")
      : name === "read" || name === "write" || name === "edit"
        ? text("path")
        : name === "glob" || name === "grep"
          ? text("pattern")
          : name === "webfetch"
            ? text("url")
            : name === "websearch"
              ? text("query")
              : undefined
  return resource ? [resource.replace(/\s+/g, " ").trim()] : []
}

/** File paths named by a unified diff patch. */
export function patchResources(patch: string | undefined): string[] {
  if (!patch) return []
  const paths = new Set<string>()
  for (const line of patch.split(/\r?\n/)) {
    const match = /^(?:\+\+\+|---) (?:[ab]\/)?(.+)$/.exec(line)
    if (!match) continue
    const value = match[1]!.trim().replace(/^"(.*)"$/, "$1").replace(/^[ab]\//, "")
    if (!value || value === "/dev/null") continue
    paths.add(value)
  }
  return [...paths]
}

/** Converts a rule glob (`*`, `?`) into an anchored regular expression. */
export function matchPermissionPattern(
  pattern: string,
  value: string,
  options: { caseInsensitive?: boolean } = {},
): boolean {
  if (pattern === "*") return true
  let source = ""
  for (const character of pattern) {
    if (character === "*") source += ".*"
    else if (character === "?") source += "."
    else source += character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  }
  try {
    return new RegExp(`^${source}$`, options.caseInsensitive ? "i" : "").test(value)
  } catch {
    return false
  }
}

const PATH_ACTIONS = new Set(["read", "edit", "write", "glob", "grep"])

/**
 * Last-match-wins rule evaluation, as OpenCode's rulesets behave. Deny wins
 * only because callers place narrow denies after broad allows.
 */
export function evaluatePermissionRules(
  rules: readonly PermissionRule[],
  actions: readonly string[],
  resources: readonly string[],
  options: { caseInsensitive?: boolean } = {},
): PermissionEffect | undefined {
  let effect: PermissionEffect | undefined
  const insensitive = options.caseInsensitive === true
  for (const rule of rules) {
    const actionMatches =
      rule.action === "*" || actions.includes(rule.action)
    if (!actionMatches) continue
    const resourceMatches =
      resources.length === 0
        ? rule.resource === "*"
        : resources.some((resource) =>
            matchPermissionPattern(rule.resource, resource, {
              caseInsensitive: insensitive,
            }),
          )
    if (resourceMatches) effect = rule.effect
  }
  return effect
}

/**
 * Server-side permission broker.
 *
 * Precedence: deny > allow > explicit ask > capability/mode defaults.
 * `plan` is a hard read-only policy with no prompts. `confirm` emits a
 * durable `permission.requested` event for protected tools. `auto` allows
 * them unless the project explicitly asks.
 */
export class PermissionBroker implements PermissionGate {
  private readonly pending = new Map<string, Pending>()
  private readonly sessionAllow = new Map<string, Set<string>>()
  private readonly savedRules = new Map<string, PermissionRule[]>()
  private readonly parents = new Map<string, string>()
  private readonly rules: PermissionRule[]
  private readonly rulesForSession:
    | ((sessionId: string) => readonly PermissionRule[])
    | undefined
  private mode: PermissionMode
  private policy: PermissionPolicy

  constructor(
    private readonly store: SessionStore,
    mode: PermissionMode,
    policy: PermissionPolicy = EMPTY_POLICY,
    options: PermissionBrokerOptions = {},
  ) {
    this.mode = mode
    this.policy = { ...policy }
    this.rules = [...(options.rules ?? [])]
    this.rulesForSession = options.rulesForSession
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode
  }

  getMode(): PermissionMode {
    return this.mode
  }

  getPolicy(sessionId?: string): PermissionPolicy {
    const allow = [...this.policy.allow]
    if (sessionId) {
      for (const tool of this.sessionAllow.get(sessionId) ?? []) {
        if (!allow.includes(tool)) allow.push(tool)
      }
    }
    return {
      allow,
      ask: [...this.policy.ask],
      deny: [...this.policy.deny],
    }
  }

  /** Effective rules for a session, for display and debugging. */
  getRules(sessionId?: string): PermissionRule[] {
    return [...this.rulesFor(sessionId ?? "")]
  }

  private rulesFor(sessionId: string): readonly PermissionRule[] {
    return [
      ...this.rules,
      ...(this.rulesForSession?.(sessionId) ?? []),
      ...(this.savedRules.get(sessionId) ?? []),
    ]
  }

  /** Remember a tool for one session only. */
  allowForSession(sessionId: string, tool: string): void {
    const allowed = this.sessionAllow.get(sessionId) ?? new Set<string>()
    allowed.add(tool)
    this.sessionAllow.set(sessionId, allowed)
    this.allowActionForSession(sessionId, permissionActionForTool(tool))
  }

  /**
   * Show a child session's permission requests on its parent's card, so a
   * blocking subagent run can still be approved from the visible session.
   */
  linkSession(childSessionId: string, parentSessionId: string): void {
    this.parents.set(childSessionId, parentSessionId)
  }

  /** Remember one action for one session, as "Allow always" does. */
  allowActionForSession(sessionId: string, action: string): void {
    const saved = this.savedRules.get(sessionId) ?? []
    if (
      saved.some((rule) => rule.action === action && rule.resource === "*")
    ) {
      return
    }
    this.savedRules.set(sessionId, [
      ...saved,
      { action, resource: "*", effect: "allow" },
    ])
  }

  private allowedFor(sessionId: string, tool: string): boolean {
    return (
      this.policy.allow.includes(tool) ||
      this.sessionAllow.get(sessionId)?.has(tool) === true
    )
  }

  async authorize(
    tool: Tool,
    input: unknown,
    context: ToolContext,
  ): Promise<PermissionDecision> {
    if (context.signal?.aborted) return { approved: false }
    if (this.policy.deny.includes(tool.name)) return { approved: false }

    if (this.mode === "plan") {
      const approved =
        tool.capability === "read" && !this.policy.ask.includes(tool.name)
      return approved ? { approved, reason: "read" } : { approved: false }
    }

    if (this.allowedFor(context.sessionId, tool.name)) {
      return { approved: true, reason: "allow" }
    }

    const actions = permissionActionAliases(tool.name)
    const resources = permissionResources(tool.name, input)
    const pathAction = actions.some((action) => PATH_ACTIONS.has(action))
    const effect = evaluatePermissionRules(
      this.rulesFor(context.sessionId),
      actions,
      resources,
      {
        caseInsensitive: pathAction && process.platform === "win32",
      },
    )

    if (effect === "deny") return { approved: false }
    if (effect === "allow") return { approved: true, reason: "allow" }
    if (effect === "ask") {
      const approved = await this.request(tool, input, context)
      return approved ? { approved: true, reason: "user" } : { approved: false }
    }

    const explicitAsk = this.policy.ask.includes(tool.name)
    if (!explicitAsk && tool.capability === "read") {
      return { approved: true, reason: "read" }
    }
    if (this.mode === "auto" && !explicitAsk) {
      const highRisk =
        tool.name === "bash" && isHighRiskCommand(commandOf(input))
      if (!highRisk) return { approved: true, reason: "auto" }

      const approved = await this.request(tool, input, context)
      return approved ? { approved: true, reason: "user" } : { approved: false }
    }

    const approved = await this.request(tool, input, context)
    return approved ? { approved: true, reason: "user" } : { approved: false }
  }

  private async request(tool: Tool, input: unknown, context: ToolContext): Promise<boolean> {
    if (context.signal?.aborted) return false

    let detail = permissionDetail(tool.name, input)
    let diff: string | undefined
    if (tool.preview) {
      try {
        const preview = await tool.preview(input, context)
        if (preview.detail) detail = preview.detail
        diff = preview.diff
      } catch {
        // Keep the basic detail when a preview cannot be computed.
      }
    }
    if (context.signal?.aborted) return false

    const requestId = randomUUID()
    const action = permissionActionForTool(tool.name)
    const resources = permissionResources(tool.name, input)
    const targetSession = this.parents.get(context.sessionId) ?? context.sessionId
    this.store.append(targetSession, {
      type: "permission.requested",
      requestId,
      tool: tool.name,
      capability: tool.capability,
      input,
      detail,
      ...(diff === undefined ? {} : { diff }),
      action,
      ...(resources.length ? { resources } : {}),
    })

    return await new Promise<boolean>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const onAbort = () => settle(false, "reject")
      const settle = (
        approved: boolean,
        reply: PermissionReply = approved ? "once" : "reject",
        message?: string,
      ) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        context.signal?.removeEventListener("abort", onAbort)
        this.pending.delete(requestId)
        this.store.append(targetSession, {
          type: "permission.resolved",
          requestId,
          approved,
          reply,
          ...(message === undefined ? {} : { message }),
        })
        resolve(approved)
      }

      timer = setTimeout(() => settle(false, "reject"), 5 * 60_000)
      this.pending.set(requestId, {
        sessionId: targetSession,
        ...(targetSession === context.sessionId
          ? {}
          : { childSessionId: context.sessionId }),
        tool: tool.name,
        action,
        settle,
      })

      if (context.signal?.aborted) {
        settle(false, "reject")
        return
      }
      context.signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  resolve(requestId: string, approved: boolean, sessionId?: string): boolean {
    const pending = this.pending.get(requestId)
    if (!pending) return false
    if (!this.matches(pending, sessionId)) return false

    pending.settle(approved)
    return true
  }

  private matches(pending: Pending, sessionId?: string): boolean {
    if (!sessionId) return true
    return (
      pending.sessionId === sessionId || pending.childSessionId === sessionId
    )
  }

  /** Resolve a pending request with OpenCode's once / always / reject replies. */
  resolveReply(
    requestId: string,
    reply: PermissionReply,
    message?: string,
    sessionId?: string,
  ): boolean {
    const pending = this.pending.get(requestId)
    if (!pending) return false
    if (!this.matches(pending, sessionId)) return false

    if (reply === "always") {
      this.allowActionForSession(pending.sessionId, pending.action)
      if (pending.childSessionId) {
        this.allowActionForSession(pending.childSessionId, pending.action)
      }
    }
    pending.settle(reply !== "reject", reply, message)
    return true
  }
}
