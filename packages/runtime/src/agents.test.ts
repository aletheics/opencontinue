import { describe, expect, it } from "vitest"

import {
  BUILD_AGENT_ID,
  PLAN_AGENT_ID,
  builtinAgents,
  composeSystemPrompt,
  defaultAgent,
  listAgents,
  mergeAgents,
  resolveAgent,
  toPermissionRule,
} from "./agents.js"
import type { AgentConfig } from "./project.js"

function agent(overrides: Partial<AgentConfig> & { id: string }): AgentConfig {
  return {
    name: overrides.id,
    mode: "primary",
    hidden: false,
    permissions: [],
    ...overrides,
  }
}

describe("agents", () => {
  it("ships build and plan, with build as the default", () => {
    const agents = builtinAgents()
    expect(agents.map((item) => item.id)).toEqual([
      BUILD_AGENT_ID,
      PLAN_AGENT_ID,
    ])
    expect(defaultAgent(agents).id).toBe(BUILD_AGENT_ID)
  })

  it("lets a project agent override a built-in by id", () => {
    const merged = mergeAgents([
      agent({
        id: PLAN_AGENT_ID,
        description: "custom plan",
        model: "claude/claude-sonnet-5-5",
        steps: 4,
      }),
    ])
    const plan = merged.find((item) => item.id === PLAN_AGENT_ID)
    expect(plan).toMatchObject({
      description: "custom plan",
      model: "claude/claude-sonnet-5-5",
      steps: 4,
    })
    // The built-in permissions survive when the override defines none.
    expect(plan?.permissions.length).toBeGreaterThan(0)
  })

  it("removes a disabled agent and filters hidden and subagent agents", () => {
    const merged = mergeAgents([
      agent({ id: "hidden", hidden: true }),
      agent({ id: "child", mode: "subagent" }),
      agent({ id: "off", disabled: true }),
    ])
    expect(merged.map((item) => item.id)).toContain("hidden")
    expect(listAgents(merged).map((item) => item.id)).toEqual([
      BUILD_AGENT_ID,
      PLAN_AGENT_ID,
    ])
    expect(merged.some((item) => item.id === "off")).toBe(false)
  })

  it("resolves a missing agent to the fallback", () => {
    const agents = builtinAgents()
    expect(resolveAgent(agents, "missing").id).toBe(BUILD_AGENT_ID)
    expect(resolveAgent(agents, "missing", PLAN_AGENT_ID).id).toBe(PLAN_AGENT_ID)
    expect(resolveAgent(agents, PLAN_AGENT_ID).id).toBe(PLAN_AGENT_ID)
  })

  it("composes the base prompt, agent prompt, and instructions", () => {
    const [, plan] = builtinAgents()
    const prompt = composeSystemPrompt("base", plan, "project rules")
    expect(prompt).toContain("base")
    expect(prompt).toContain("plan")
    expect(prompt).toContain("project rules")
    expect(composeSystemPrompt("base", undefined, "")).toBe("base")
  })

  it("maps rules to the protocol shape", () => {
    expect(
      toPermissionRule({ action: "read", resource: "*.env", effect: "ask" }),
    ).toEqual({ action: "read", resource: "*.env", effect: "ask" })
  })
})
