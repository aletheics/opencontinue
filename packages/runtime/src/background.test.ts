import { describe, expect, it, vi } from "vitest"

import { MemorySessionStore } from "@opencontinue/core"
import { ToolRegistry } from "@opencontinue/tools"

import { BackgroundTaskManager } from "./background.js"

const cwd = process.cwd()

describe("background tasks", () => {
  it("records start, output, and completion", async () => {
    const store = new MemorySessionStore()
    const session = store.create("background")
    const manager = new BackgroundTaskManager(store)

    try {
      const { id } = manager.start({
        sessionId: session.id,
        command: `node -e "console.log('background hi')"`,
        cwd,
      })

      await vi.waitFor(
        () => expect(manager.get(session.id, id)?.status).toBe("completed"),
        { timeout: 15_000 },
      )

      const task = manager.get(session.id, id)
      expect(task?.output).toContain("background hi")
      const events = store.events(session.id)
      expect(events.some((event) => event.type === "task.started")).toBe(true)
      expect(events.some((event) => event.type === "task.output")).toBe(true)
      expect(events.some((event) => event.type === "task.completed")).toBe(true)
    } finally {
      manager.close()
    }
  }, 20_000)

  it("stops a running task", async () => {
    const store = new MemorySessionStore()
    const session = store.create("background")
    const manager = new BackgroundTaskManager(store)

    try {
      const { id } = manager.start({
        sessionId: session.id,
        command: `node -e "setTimeout(() => {}, 10000)"`,
        cwd,
      })

      await vi.waitFor(
        () => expect(manager.get(session.id, id)?.status).toBe("running"),
      )
      expect(manager.stop(session.id, id)).toBe(true)
      await vi.waitFor(
        () => expect(manager.get(session.id, id)?.status).toBe("stopped"),
        { timeout: 15_000 },
      )
    } finally {
      manager.close()
    }
  }, 20_000)

  it("promotes a foreground command without restarting it", async () => {
    const store = new MemorySessionStore()
    const session = store.create("background")
    const manager = new BackgroundTaskManager(store)

    try {
      const running = manager.runForeground({
        sessionId: session.id,
        command: `node -e "console.log('before'); setTimeout(() => console.log('after'), 400)"`,
        cwd,
        timeoutMs: 10_000,
      })

      expect(manager.promote(session.id)).toBe(true)
      const result = await running
      expect(typeof result).toBe("object")
      if (typeof result === "string") return
      const taskId = result.backgroundTaskId
      expect(taskId).toBeTruthy()

      await vi.waitFor(
        () => expect(manager.get(session.id, taskId!)?.status).toBe("completed"),
        { timeout: 15_000 },
      )
      const task = manager.get(session.id, taskId!)
      expect(task?.output).toContain("before")
      expect(task?.output).toContain("after")
    } finally {
      manager.close()
    }
  }, 20_000)

  it("starts a task through the bash tool", async () => {
    const store = new MemorySessionStore()
    const session = store.create("background")
    const manager = new BackgroundTaskManager(store)
    const tools = new ToolRegistry()

    try {
      const result = await tools.execute(
        "bash",
        JSON.stringify({
          command: `node -e "console.log('tool background')"`,
          background: true,
        }),
        {
          workspace: cwd,
          sessionId: session.id,
          background: manager,
        },
      )

      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.backgroundTaskId).toBeTruthy()
      expect(result.output).toContain("Background task")

      await vi.waitFor(
        () =>
          expect(manager.get(session.id, result.backgroundTaskId!)?.status).toBe(
            "completed",
          ),
        { timeout: 15_000 },
      )
      expect(manager.get(session.id, result.backgroundTaskId!)?.output).toContain(
        "tool background",
      )
    } finally {
      manager.close()
    }
  }, 20_000)
})
