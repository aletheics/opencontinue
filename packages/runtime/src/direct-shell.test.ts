import { describe, expect, it } from "vitest"

import { MemorySessionStore } from "@opencontinue/core"
import { ToolRegistry, type PermissionGate } from "@opencontinue/tools"

import { runDirectShell } from "./direct-shell.js"

const allowAll: PermissionGate = {
  async authorize() {
    return true
  },
}

const denyAll: PermissionGate = {
  async authorize() {
    return false
  },
}

describe("direct shell", () => {
  it("records a user-visible command run without a model", async () => {
    const store = new MemorySessionStore()
    const session = store.create("shell")

    await runDirectShell({
      store,
      sessionId: session.id,
      command: `node -e "console.log('direct hi')"`,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace: process.cwd(),
    })

    const events = store.events(session.id)
    expect(events.find((event) => event.type === "message.user")).toMatchObject({
      text: `!node -e "console.log('direct hi')"`,
    })
    expect(
      events.find((event) => event.type === "tool.completed"),
    ).toMatchObject({ output: expect.stringContaining("direct hi") })
    expect(events.at(-1)?.type).toBe("run.completed")
  }, 20_000)

  it("records a denied command as a failed tool inside a completed run", async () => {
    const store = new MemorySessionStore()
    const session = store.create("shell")

    await runDirectShell({
      store,
      sessionId: session.id,
      command: "echo no",
      tools: new ToolRegistry(),
      permissions: denyAll,
      workspace: process.cwd(),
    })

    const events = store.events(session.id)
    expect(events.find((event) => event.type === "tool.failed")).toMatchObject({
      error: "Permission denied",
    })
    expect(events.at(-1)?.type).toBe("run.completed")
  })
})
