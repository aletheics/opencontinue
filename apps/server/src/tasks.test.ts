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
