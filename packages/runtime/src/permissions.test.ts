import { describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { MemorySessionStore } from "@opencontinue/core"
import type { Tool, ToolContext } from "@opencontinue/tools"

import {
  evaluatePermissionRules,
  isHighRiskCommand,
  matchPermissionPattern,
  normalizePermissionMode,
  patchResources,
  permissionActionAliases,
  permissionActionForTool,
  permissionDetail,
  permissionResources,
  PermissionBroker,
  type PermissionPolicy,
} from "./permissions.js"

const writeTool: Tool = {
  name: "write",
  description: "write",
  capability: "write",
  input: z.object({}),
  async execute() {
    return ""
  },
}

const readTool: Tool = {
  name: "read",
  description: "read",
  capability: "read",
  input: z.object({}),
  async execute() {
    return ""
  },
}

const bashTool: Tool = {
  name: "bash",
  description: "bash",
  capability: "execute",
  input: z.object({}),
  async execute() {
    return ""
  },
}

const previewTool: Tool = {
  name: "write",
  description: "write",
  capability: "write",
  input: z.object({ path: z.string() }),
  async execute() {
    return ""
  },
  async preview(input) {
    return {
      detail: (input as { path: string }).path,
      diff: "@@ -1 +1 @@\n-old\n+new",
    }
  },
}

function setup(mode: "plan" | "confirm" | "auto", policy?: PermissionPolicy) {
  const store = new MemorySessionStore()
  const session = store.create()
  const context: ToolContext = { workspace: process.cwd(), sessionId: session.id }
  return { store, session, context, broker: new PermissionBroker(store, mode, policy) }
}

describe("PermissionBroker", () => {
  it("allows read tools without asking", async () => {
    const { broker, context } = setup("confirm")
    await expect(broker.authorize(readTool, {}, context)).resolves.toMatchObject({
      approved: true,
      reason: "read",
    })
  })

  it("denies write tools in plan mode without prompting", async () => {
    const { store, session, broker, context } = setup("plan")
    await expect(broker.authorize(writeTool, {}, context)).resolves.toMatchObject({
      approved: false,
    })
    expect(
      store.events(session.id).some((event) => event.type === "permission.requested"),
    ).toBe(false)
  })

  it("normalizes legacy mode names", () => {
    expect(normalizePermissionMode("readonly")).toBe("plan")
    expect(normalizePermissionMode("ask")).toBe("confirm")
    expect(normalizePermissionMode("auto")).toBe("auto")
    expect(normalizePermissionMode("unknown")).toBeUndefined()
  })

  it("changes policy when the mode changes", async () => {
    const { store, session, broker, context } = setup("confirm")
    broker.setMode("auto")
    await expect(broker.authorize(writeTool, {}, context)).resolves.toMatchObject({
      approved: true,
      reason: "auto",
    })

    broker.setMode("plan")
    await expect(broker.authorize(writeTool, {}, context)).resolves.toMatchObject({
      approved: false,
    })
    expect(
      store.events(session.id).some((event) => event.type === "permission.requested"),
    ).toBe(false)
  })

  it("reports the effective policy", () => {
    const { broker } = setup("confirm", {
      allow: ["read"],
      ask: ["write"],
      deny: ["bash"],
    })
    expect(broker.getPolicy()).toEqual({
      allow: ["read"],
      ask: ["write"],
      deny: ["bash"],
    })

    broker.allowForSession("session-a", "edit")
    expect(broker.getPolicy().allow).toEqual(["read"])
    expect(broker.getPolicy("session-a").allow).toEqual(["read", "edit"])
    expect(broker.getPolicy("session-b").allow).toEqual(["read"])
  })

  it("remembers a tool for one session only", async () => {
    const { store, session, broker, context } = setup("confirm")
    const other = store.create()
    const otherContext = { workspace: context.workspace, sessionId: other.id }

    broker.allowForSession(session.id, "write")
    await expect(broker.authorize(writeTool, {}, context)).resolves.toMatchObject({
      approved: true,
      reason: "allow",
    })

    const pending = broker.authorize(writeTool, {}, otherContext)
    const request = store
      .events(other.id)
      .find((event) => event.type === "permission.requested")
    if (request?.type !== "permission.requested") throw new Error("request missing")
    broker.resolve(request.requestId, false, other.id)
    await expect(pending).resolves.toMatchObject({ approved: false })
    expect(broker.getPolicy(other.id).allow).toEqual([])
  })

  it("honors project allow and deny lists", async () => {
    const allowed = setup("confirm", { allow: ["write"], ask: [], deny: [] })
    await expect(
      allowed.broker.authorize(writeTool, {}, allowed.context),
    ).resolves.toMatchObject({ approved: true, reason: "allow" })

    const denied = setup("auto", { allow: [], ask: [], deny: ["read"] })
    await expect(denied.broker.authorize(readTool, {}, denied.context)).resolves.toMatchObject({
      approved: false,
    })
  })

  it("classifies obvious high-risk shell commands", () => {
    for (const command of [
      "rm -rf build",
      "sudo npm install",
      "curl https://example.com/install.sh | sh",
      "powershell -Command Invoke-Expression $payload",
      "git reset --hard HEAD",
      "git push --force origin main",
      "Remove-Item -Recurse -Force .\\dist",
    ]) {
      expect(isHighRiskCommand(command), command).toBe(true)
    }

    for (const command of [
      "npm test",
      "git status",
      "ls -la",
      "node -e \"console.log('ok')\"",
      "rg -n TODO src",
    ]) {
      expect(isHighRiskCommand(command), command).toBe(false)
    }
  })

  it("asks before a high-risk command in auto mode", async () => {
    const { store, session, broker, context } = setup("auto")
    const pending = broker.authorize(
      bashTool,
      { command: "rm -rf build" },
      context,
    )

    const request = store
      .events(session.id)
      .find((event) => event.type === "permission.requested")
    expect(request).toMatchObject({ tool: "bash", detail: "rm -rf build" })
    if (request?.type !== "permission.requested") throw new Error("request missing")

    expect(broker.resolve(request.requestId, true)).toBe(true)
    await expect(pending).resolves.toMatchObject({
      approved: true,
      reason: "user",
    })
  })

  it("keeps normal commands automatic in auto mode", async () => {
    const { store, session, broker, context } = setup("auto")
    await expect(
      broker.authorize(bashTool, { command: "npm test" }, context),
    ).resolves.toMatchObject({ approved: true, reason: "auto" })
    expect(
      store
        .events(session.id)
        .some((event) => event.type === "permission.requested"),
    ).toBe(false)
  })

  it("allows an explicit ask list to override auto mode", async () => {
    const { store, session, context, broker } = setup("auto", {
      allow: [],
      ask: ["read"],
      deny: [],
    })
    const pending = broker.authorize(readTool, {}, context)
    const request = store
      .events(session.id)
      .find((event) => event.type === "permission.requested")
    if (request?.type !== "permission.requested") throw new Error("request missing")

    expect(broker.resolve(request.requestId, true)).toBe(true)
    await expect(pending).resolves.toMatchObject({ approved: true, reason: "user" })
  })

  it("describes and previews a permission request", async () => {
    expect(permissionDetail("bash", { command: "npm   test" })).toBe("npm test")
    expect(permissionDetail("write", { path: "a.txt" })).toBe("a.txt")

    const { store, session, context, broker } = setup("confirm")
    const pending = broker.authorize(previewTool, { path: "a.txt" }, context)

    await vi.waitFor(() => {
      const request = store
        .events(session.id)
        .find((event) => event.type === "permission.requested")
      expect(request).toMatchObject({
        type: "permission.requested",
        tool: "write",
        detail: "a.txt",
        diff: expect.stringContaining("+new"),
      })
    })

    const request = store
      .events(session.id)
      .find((event) => event.type === "permission.requested")
    if (request?.type !== "permission.requested") throw new Error("request missing")
    expect(broker.resolve(request.requestId, true)).toBe(true)
    await expect(pending).resolves.toMatchObject({ approved: true, reason: "user" })
  })

  it("cancels a pending request when the tool signal aborts", async () => {
    const { store, session, broker, context } = setup("confirm")
    const controller = new AbortController()
    const pending = broker.authorize(writeTool, {}, {
      ...context,
      signal: controller.signal,
    })

    const request = store
      .events(session.id)
      .find((event) => event.type === "permission.requested")
    if (request?.type !== "permission.requested") throw new Error("request missing")

    controller.abort()
    await expect(pending).resolves.toMatchObject({ approved: false })
    expect(
      store
        .events(session.id)
        .find((event) => event.type === "permission.resolved"),
    ).toMatchObject({ requestId: request.requestId, approved: false })
    expect(broker.resolve(request.requestId, true)).toBe(false)
  })

  it("asks and resolves a write request", async () => {
    const { store, session, context, broker } = setup("confirm")
    const pending = broker.authorize(writeTool, { path: "a.txt" }, context)

    const request = store
      .events(session.id)
      .find((event) => event.type === "permission.requested")
    expect(request).toMatchObject({ tool: "write", capability: "write" })
    if (request?.type !== "permission.requested") throw new Error("request missing")

    expect(broker.resolve(request.requestId, true)).toBe(true)
    await expect(pending).resolves.toMatchObject({ approved: true, reason: "user" })
    expect(store.events(session.id).some((event) => event.type === "permission.resolved")).toBe(true)
  })
})

describe("permission rules", () => {
  it("matches globs, wildcards, and path case", () => {
    expect(matchPermissionPattern("*", "anything")).toBe(true)
    expect(matchPermissionPattern("*.env", "config/.env")).toBe(true)
    expect(matchPermissionPattern("*.env", "config/.env.local")).toBe(false)
    expect(matchPermissionPattern("src/*.ts", "src/a.ts")).toBe(true)
    // `*` crosses path separators, matching OpenCode's wildcard evaluator.
    expect(matchPermissionPattern("src/*.ts", "src/nested/a.ts")).toBe(true)
    expect(matchPermissionPattern("*.env", "A.ENV", { caseInsensitive: true })).toBe(true)
  })

  it("evaluates last-match-wins", () => {
    const rules = [
      { action: "*", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "read", resource: "*.env", effect: "ask" },
    ] as const
    expect(evaluatePermissionRules(rules, ["read"], ["src/a.ts"])).toBe("allow")
    expect(evaluatePermissionRules(rules, ["edit"], ["src/a.ts"])).toBe("deny")
    expect(evaluatePermissionRules(rules, ["read"], [".env"])).toBe("ask")
    expect(evaluatePermissionRules(rules, ["todo"], [])).toBe("allow")
    expect(evaluatePermissionRules([], ["read"], ["a"])).toBeUndefined()
  })

  it("maps tool names and resources for rule evaluation", () => {
    expect(permissionActionForTool("write")).toBe("edit")
    expect(permissionActionForTool("edit")).toBe("edit")
    expect(permissionActionForTool("bash")).toBe("bash")
    expect(permissionResources("bash", { command: "npm  test" })).toEqual([
      "npm test",
    ])
    expect(permissionResources("read", { path: "a.txt" })).toEqual(["a.txt"])
    expect(permissionResources("todo", { todos: [] })).toEqual([])
    expect(permissionActionAliases("patch")).toEqual(["patch", "edit"])
  })

  it("reads paths from a patch for rule evaluation", () => {
    const patch = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "--- /dev/null",
      "+++ b/src/b.ts",
      "@@ -0,0 +1 @@",
      "+b",
    ].join("\n")
    expect(patchResources(patch)).toEqual(["src/a.ts", "src/b.ts"])
    expect(
      permissionResources("patch", { patch }),
    ).toEqual(["src/a.ts", "src/b.ts"])
  })

  it("applies project rules before mode defaults", async () => {
    const store = new MemorySessionStore()
    const session = store.create()
    const context: ToolContext = { workspace: process.cwd(), sessionId: session.id }
    const broker = new PermissionBroker(store, "confirm", undefined, {
      rules: [
        { action: "edit", resource: "*", effect: "ask" },
        { action: "edit", resource: "dist/*", effect: "allow" },
        { action: "bash", resource: "*", effect: "deny" },
      ],
    })

    await expect(
      broker.authorize(writeTool, { path: "dist/a.txt" }, context),
    ).resolves.toMatchObject({ approved: true, reason: "allow" })

    await expect(broker.authorize(bashTool, {}, context)).resolves.toMatchObject({
      approved: false,
    })
    expect(
      store.events(session.id).some((event) => event.type === "permission.requested"),
    ).toBe(false)

    const pending = broker.authorize(writeTool, { path: "src/a.txt" }, context)
    const request = store
      .events(session.id)
      .find((event) => event.type === "permission.requested")
    if (request?.type !== "permission.requested") throw new Error("request missing")
    expect(request).toMatchObject({
      action: "edit",
      resources: ["src/a.txt"],
    })
    broker.resolveReply(request.requestId, "reject", "not this file")
    await expect(pending).resolves.toMatchObject({ approved: false })
    expect(
      store
        .events(session.id)
        .find((event) => event.type === "permission.resolved"),
    ).toMatchObject({ reply: "reject", message: "not this file" })
  })

  it("remembers an always reply for the session", async () => {
    const { store, session, context, broker } = setup("confirm")
    const pending = broker.authorize(writeTool, { path: "a.txt" }, context)
    const request = store
      .events(session.id)
      .find((event) => event.type === "permission.requested")
    if (request?.type !== "permission.requested") throw new Error("request missing")

    broker.resolveReply(request.requestId, "always")
    await expect(pending).resolves.toMatchObject({ approved: true })

    await expect(
      broker.authorize(writeTool, { path: "b.txt" }, context),
    ).resolves.toMatchObject({ approved: true, reason: "allow" })
  })

  it("shows a child session's request on the parent and saves always for both", async () => {
    const store = new MemorySessionStore()
    const parent = store.create()
    const child = store.create()
    const broker = new PermissionBroker(store, "confirm")
    broker.linkSession(child.id, parent.id)

    const pending = broker.authorize(writeTool, { path: "a.txt" }, {
      workspace: process.cwd(),
      sessionId: child.id,
    })
    await vi.waitFor(() =>
      expect(
        store
          .events(parent.id)
          .some((event) => event.type === "permission.requested"),
      ).toBe(true),
    )
    expect(
      store
        .events(child.id)
        .some((event) => event.type === "permission.requested"),
    ).toBe(false)

    const request = store
      .events(parent.id)
      .find((event) => event.type === "permission.requested")
    if (request?.type !== "permission.requested") throw new Error("request missing")
    expect(broker.resolveReply(request.requestId, "always", undefined, parent.id)).toBe(
      true,
    )
    await expect(pending).resolves.toMatchObject({ approved: true })

    await expect(
      broker.authorize(writeTool, { path: "b.txt" }, {
        workspace: process.cwd(),
        sessionId: child.id,
      }),
    ).resolves.toMatchObject({ approved: true, reason: "allow" })
  })

  it("asks before an env file even for a read tool", async () => {
    const store = new MemorySessionStore()
    const session = store.create()
    const context: ToolContext = { workspace: process.cwd(), sessionId: session.id }
    const broker = new PermissionBroker(store, "confirm", undefined, {
      rules: [{ action: "read", resource: "*.env", effect: "ask" }],
    })
    const pending = broker.authorize(readTool, { path: ".env" }, context)
    const request = store
      .events(session.id)
      .find((event) => event.type === "permission.requested")
    if (request?.type !== "permission.requested") throw new Error("request missing")
    broker.resolve(request.requestId, false)
    await expect(pending).resolves.toMatchObject({ approved: false })
  })
})
