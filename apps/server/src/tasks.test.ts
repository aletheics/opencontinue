import { describe, expect, it, vi } from "vitest"

import { MemorySessionStore } from "@opencontinue/core"
import { EchoProvider } from "@opencontinue/providers"
import {
  BackgroundTaskManager,
  PermissionBroker,
} from "@opencontinue/runtime"
import { ToolRegistry } from "@opencontinue/tools"

import { createApp } from "./index.js"

describe("background task API", () => {
  it("runs a direct shell command through the same session log", async () => {
    const store = new MemorySessionStore()
    const session = store.create("shell")
    const tasks = new BackgroundTaskManager(store)
    const app = createApp(
      store,
      new EchoProvider(),
      "",
      new ToolRegistry(),
      new PermissionBroker(store, "auto"),
      process.cwd(),
      tasks,
      { effort: "auto" },
      { token: "test-token" },
    )

    try {
      const response = await app.request(`/v1/sessions/${session.id}/shell`, {
        method: "POST",
        headers: {
          authorization: "Bearer test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          command: `node -e "console.log('server shell')"`,
        }),
      })
      expect(response.status).toBe(202)

      await vi.waitFor(
        () =>
          expect(store.events(session.id).at(-1)?.type).toBe("run.completed"),
        { timeout: 15_000 },
      )
      expect(
        store
          .events(session.id)
          .find((event) => event.type === "tool.completed"),
      ).toMatchObject({ output: expect.stringContaining("server shell") })
    } finally {
      tasks.close()
    }
  }, 20_000)

  it("promotes a foreground command through the background route", async () => {
    const store = new MemorySessionStore()
    const session = store.create("shell")
    const tasks = new BackgroundTaskManager(store)
    const app = createApp(
      store,
      new EchoProvider(),
      "",
      new ToolRegistry(),
      new PermissionBroker(store, "auto"),
      process.cwd(),
      tasks,
      { effort: "auto" },
      { token: "test-token" },
    )
    const headers = { authorization: "Bearer test-token" }

    try {
      const running = tasks.runForeground({
        sessionId: session.id,
        command: `node -e "setTimeout(() => {}, 10000)"`,
        cwd: process.cwd(),
        timeoutMs: 20_000,
      })

      const response = await app.request(
        `/v1/sessions/${session.id}/background`,
        { method: "POST", headers },
      )
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ backgrounded: true })

      const result = await running
      expect(typeof result).toBe("object")
      if (typeof result === "string") return
      const taskId = result.backgroundTaskId
      expect(taskId).toBeTruthy()

      const stop = await app.request(
        `/v1/sessions/${session.id}/tasks/${taskId}/stop`,
        { method: "POST", headers },
      )
      await expect(stop.json()).resolves.toEqual({ stopped: true })
      await vi.waitFor(
        () => expect(tasks.get(session.id, taskId!)?.status).toBe("stopped"),
        { timeout: 15_000 },
      )
    } finally {
      tasks.close()
    }
  }, 20_000)

  it("lists and stops a task for its session", async () => {
    const store = new MemorySessionStore()
    const session = store.create("tasks")
    const tasks = new BackgroundTaskManager(store)
    const app = createApp(
      store,
      new EchoProvider(),
      "",
      new ToolRegistry(),
      new PermissionBroker(store, "auto"),
      process.cwd(),
      tasks,
      { effort: "auto" },
      { token: "test-token" },
    )
    const headers = { authorization: "Bearer test-token" }

    try {
      const { id } = tasks.start({
        sessionId: session.id,
        command: `node -e "setTimeout(() => {}, 10000)"`,
        cwd: process.cwd(),
      })

      await vi.waitFor(() =>
        expect(tasks.get(session.id, id)?.status).toBe("running"),
      )

      const listed = await app.request(`/v1/sessions/${session.id}/tasks`, {
        headers,
      })
      expect(listed.status).toBe(200)
      const body = (await listed.json()) as {
        tasks: Array<{ id: string; status: string; command: string }>
      }
      expect(body.tasks).toContainEqual(
        expect.objectContaining({ id, status: "running" }),
      )

      const stopped = await app.request(
        `/v1/sessions/${session.id}/tasks/${id}/stop`,
        { method: "POST", headers },
      )
      expect(stopped.status).toBe(200)
      await expect(stopped.json()).resolves.toEqual({ stopped: true })

      await vi.waitFor(
        () => expect(tasks.get(session.id, id)?.status).toBe("stopped"),
        { timeout: 15_000 },
      )
    } finally {
      tasks.close()
    }
  }, 20_000)
})
