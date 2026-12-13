import type { AgentSummary, PermissionRule } from "@opencontinue/protocol"

import type { AgentConfig, PermissionRuleConfig } from "./project.js"

export const BUILD_AGENT_ID = "build"
export const PLAN_AGENT_ID = "plan"

const BUILD_PROMPT =
  "You are the build agent. Complete the user's task end to end: inspect the workspace, make the smallest correct changes, run the relevant tests, and report what changed and what you verified."

const PLAN_PROMPT =
  "You are the plan agent. Investigate the workspace and produce a concrete, ordered plan. Do not modify files, create files, or run commands that change state. End with the exact files to change and the verification steps."

/**
 * Default agent rules. Only secrets are special-cased; the session permission
 * mode still decides whether protected tools ask or run automatically.
 */
const DEFAULT_PERMISSIONS: PermissionRuleConfig[] = [
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
  { action: "webfetch", resource: "*", effect: "ask" },
  { action: "websearch", resource: "*", effect: "ask" },
]

/** Read-only plan rules. More specific denies come last so they win. */
const PLAN_PERMISSIONS: PermissionRuleConfig[] = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
  { action: "webfetch", resource: "*", effect: "ask" },
  { action: "websearch", resource: "*", effect: "ask" },
  { action: "edit", resource: "*", effect: "deny" },
  { action: "write", resource: "*", effect: "deny" },
  { action: "bash", resource: "*", effect: "deny" },
  { action: "shell", resource: "*", effect: "deny" },
]

export type AgentDefinition = AgentConfig

export function builtinAgents(): AgentDefinition[] {
  return [
    {
      id: BUILD_AGENT_ID,
      name: "build",
      description: "Implement changes and run tools.",
      prompt: BUILD_PROMPT,
      mode: "primary",
      hidden: false,
      permissions: DEFAULT_PERMISSIONS.map((rule) => ({ ...rule })),
    },
    {
      id: PLAN_AGENT_ID,
      name: "plan",
      description: "Read, investigate, and propose a plan without changing files.",
      prompt: PLAN_PROMPT,
      mode: "primary",
      hidden: false,
      permissions: PLAN_PERMISSIONS.map((rule) => ({ ...rule })),
    },
  ]
}

/**
 * Built-ins first, then project agents. A project agent with a built-in id
 * overrides it, which matches OpenCode's "named built-in overrides" behavior.
 */
export function mergeAgents(configured: AgentConfig[]): AgentDefinition[] {
  const merged = new Map<string, AgentDefinition>()
  for (const agent of builtinAgents()) merged.set(agent.id, agent)
  for (const agent of configured) {
    if (agent.disabled) {
      merged.delete(agent.id)
      continue
    }
    const base = merged.get(agent.id)
    merged.set(agent.id, {
      ...base,
      ...agent,
      permissions:
        agent.permissions.length > 0
          ? agent.permissions
          : (base?.permissions ?? []),
    })
  }
  return [...merged.values()]
}

/** The preferred agent when visible, otherwise build, then the first primary. */
export function defaultAgent(
  agents: readonly AgentDefinition[],
  preferred?: string,
): AgentDefinition {
  const selectable = (agent: AgentDefinition) =>
    agent.mode !== "subagent" && !agent.hidden

  if (preferred) {
    const agent = agents.find((item) => item.id === preferred)
    if (agent && selectable(agent)) return agent
  }

  const build = agents.find((item) => item.id === BUILD_AGENT_ID)
  if (build && selectable(build)) return build

  const primary = agents.find(selectable)
  if (primary) return primary

  return agents[0] ?? builtinAgents()[0]!
}

export function resolveAgent(
  agents: readonly AgentDefinition[],
  id: string | undefined,
  fallback?: string,
): AgentDefinition {
  if (id) {
    const agent = agents.find((item) => item.id === id)
    if (agent) return agent
  }
  return defaultAgent(agents, fallback)
}

/** Visible agents for pickers and the HTTP endpoint, default first. */
export function listAgents(
  agents: readonly AgentDefinition[],
  preferred?: string,
): AgentSummary[] {
  const selected = defaultAgent(agents, preferred)
  const visible = agents.filter(
    (agent) => agent.mode !== "subagent" && !agent.hidden,
  )
  const ordered = [
    selected,
    ...visible.filter((agent) => agent.id !== selected.id),
  ]
  return ordered.map(toAgentSummary)
}

export function toAgentSummary(agent: AgentDefinition): AgentSummary {
  return {
    id: agent.id,
    name: agent.name,
    ...(agent.description === undefined
      ? {}
      : { description: agent.description }),
    ...(agent.model === undefined ? {} : { model: agent.model }),
    mode: agent.mode,
    hidden: agent.hidden,
    ...(agent.steps === undefined ? {} : { steps: agent.steps }),
    permissions: agent.permissions.map(toPermissionRule),
  }
}

export function toPermissionRule(rule: PermissionRuleConfig): PermissionRule {
  return {
    action: rule.action,
    resource: rule.resource,
    effect: rule.effect,
  }
}

/** Composes the system prompt from the base prompt, agent prompt, and project instructions. */
export function composeSystemPrompt(
  base: string,
  agent: AgentDefinition | undefined,
  instructions: string,
): string {
  return [base, agent?.prompt, instructions]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join("\n\n")
}
