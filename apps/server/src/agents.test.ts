import { randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it, vi } from "vitest"

import { MemorySessionStore } from "@opencontinue/core"
import { EchoProvider, type ChatProvider } from "@opencontinue/providers"
import {
  BackgroundTaskManager,
  mergeAgents,
  PermissionBroker,
  QuestionBroker,
} from "@opencontinue/runtime"
import { ToolRegistry, writeTool } from "@opencontinue/tools"

import { closeServer, createApp, startServer } from "./index.js"

const headers = {
  authorization: "Bearer test-token",
  "content-type": "application/json",
}

function setup() {
  const store = new MemorySessionStore()
  const tasks = new BackgroundTaskManager(store)
  const permissions = new PermissionBroker(store, "confirm")
  const agents = mergeAgents([
    {
      id: "review",
      name: "review",
      description: "Review a diff",
      mode: "primary",
      hidden: false,
      permissions: [{ action: "edit", resource: "*", effect: "deny" }],
    },
  ])
  const app = createApp(
    store,
    new EchoProvider(),
    "",
    new ToolRegistry(),
    permissions,
    process.cwd(),
    tasks,
    { effort: "auto" },
    { token: "test-token" },
    { agents, defaultAgentId: "build" },
  )
  return { app, store, tasks, permissions, agents }
}

describe("agent API", () => {
  it("lists agents with the default first", async () => {
    const { app, tasks } = setup()
    try {
      const response = await app.request("/v1/agents", { headers })
      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        default: string
        agents: Array<{ id: string }>
      }
      expect(body.default).toBe("build")
      expect(body.agents.map((agent) => agent.id)).toEqual([
        "build",
        "plan",
        "review",
      ])
    } finally {
      tasks.close()
    }
  })

  it("stores explicit agent and model selection on create", async () => {
    const { app, tasks } = setup()
    try {
      const response = await app.request("/v1/sessions", {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "agents",
          agent: "review",
          model: "claude/claude-sonnet-5-5",
        }),
      })
      expect(response.status).toBe(201)
      expect(await response.json()).toMatchObject({
        agent: "review",
        model: "claude/claude-sonnet-5-5",
      })
    } finally {
      tasks.close()
    }
  })

  it("rejects an unknown agent and records a valid switch", async () => {
    const { app, store, tasks } = setup()
    try {
      const created = await app.request("/v1/sessions", {
        method: "POST",
        headers,
        body: "{}",
      })
      const session = (await created.json()) as { id: string }

      const invalid = await app.request(`/v1/sessions/${session.id}/agent`, {
        method: "POST",
        headers,
        body: JSON.stringify({ agent: "missing" }),
      })
      expect(invalid.status).toBe(400)

      const valid = await app.request(`/v1/sessions/${session.id}/agent`, {
        method: "POST",
        headers,
        body: JSON.stringify({ agent: "plan" }),
      })
      expect(valid.status).toBe(200)
      expect(
        store.events(session.id).find((event) => event.type === "agent.selected"),
      ).toMatchObject({ agent: "plan" })
    } finally {
      tasks.close()
    }
  })

  it("runs a prompt with the selected agent", async () => {
    const { app, store, tasks } = setup()
    try {
      const created = await app.request("/v1/sessions", {
        method: "POST",
        headers,
        body: "{}",
      })
      const session = (await created.json()) as { id: string }

      const response = await app.request(`/v1/sessions/${session.id}/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "hello", agent: "plan" }),
      })
      expect(response.status).toBe(202)

      await vi.waitFor(
        () =>
          expect(
            store.events(session.id).some((event) => event.type === "run.completed"),
          ).toBe(true),
        { timeout: 5_000 },
      )
      expect(
        store
          .events(session.id)
          .find((event) => event.type === "run.started"),
      ).toMatchObject({ agent: "plan" })
    } finally {
      tasks.close()
    }
  })

  it("renames, archives, lists, and deletes sessions", async () => {
    const { app, tasks } = setup()
    try {
      const created = await app.request("/v1/sessions", {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "before" }),
      })
      const session = (await created.json()) as { id: string }

      const renamed = await app.request(`/v1/sessions/${session.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ title: "after" }),
      })
      expect(renamed.status).toBe(200)
      expect(await renamed.json()).toMatchObject({ title: "after" })

      const archived = await app.request(`/v1/sessions/${session.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ archived: true }),
      })
      expect(archived.status).toBe(200)

      const visible = await app.request("/v1/sessions", { headers })
      expect(await visible.json()).toEqual([])
      const all = await app.request("/v1/sessions?archived=1", { headers })
      expect(await all.json()).toMatchObject([
        { id: session.id, title: "after", archived: true },
      ])

      const removed = await app.request(`/v1/sessions/${session.id}`, {
        method: "DELETE",
        headers,
      })
      expect(removed.status).toBe(204)
      const missing = await app.request(`/v1/sessions/${session.id}`, {
        headers,
      })
      expect(missing.status).toBe(404)
    } finally {
      tasks.close()
    }
  })

  it("exports a session and imports it under a new id", async () => {
    const { app, store, tasks } = setup()
    try {
      const created = await app.request("/v1/sessions", {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "exported" }),
      })
      const session = (await created.json()) as { id: string }
      await app.request(`/v1/sessions/${session.id}/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "hello" }),
      })
      await vi.waitFor(
        () =>
          expect(
            store
              .events(session.id)
              .some((event) => event.type === "run.completed"),
          ).toBe(true),
        { timeout: 5_000 },
      )

      const exported = await app.request(`/v1/sessions/${session.id}/export`, {
        headers,
      })
      expect(exported.status).toBe(200)
      const data = (await exported.json()) as {
        version: number
        session: { id: string; title: string }
        events: unknown[]
      }
      expect(data.version).toBe(1)
      expect(data.session.title).toBe("exported")

      const importedId = randomUUID()
      const imported = await app.request("/v1/sessions/import", {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...data,
          session: { ...data.session, id: importedId, title: "imported" },
        }),
      })
      expect(imported.status).toBe(201)
      expect(await imported.json()).toMatchObject({
        id: importedId,
        title: "imported",
        messages: [
          { role: "user", text: "hello" },
          { role: "assistant", text: "Echo: hello" },
        ],
      })

      const duplicate = await app.request("/v1/sessions/import", {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...data,
          session: { ...data.session, id: importedId, title: "imported" },
        }),
      })
      expect(duplicate.status).toBe(409)
    } finally {
      tasks.close()
    }
  })

  it("lists project commands with templates", async () => {
    const store = new MemorySessionStore()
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
      {
        commands: [
          {
            name: "review",
            description: "Review a diff",
            template: "Review $ARGUMENTS.",
            agent: "plan",
            source: "config",
          },
        ],
      },
    )
    try {
      const response = await app.request("/v1/commands", { headers })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        commands: [
          {
            name: "review",
            description: "Review a diff",
            template: "Review $ARGUMENTS.",
            agent: "plan",
            source: "config",
          },
        ],
      })
    } finally {
      tasks.close()
    }
  })

  it("lists provider models", async () => {
    const { app, tasks } = setup()
    try {
      const response = await app.request("/v1/models", { headers })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ models: ["echo"] })
    } finally {
      tasks.close()
    }
  })

  it("registers local MCP tools at startup", async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), "opencontinue-mcp-"))
    const fixture = fileURLToPath(
      new URL(
        "../../../packages/runtime/src/fixtures/mcp-server.mjs",
        import.meta.url,
      ),
    )
    await writeFile(
      path.join(workspace, "opencontinue.json"),
      JSON.stringify({
        mcp: {
          servers: {
            fixture: { command: [process.execPath, fixture] },
          },
        },
      }),
    )

    const running = startServer({
      provider: new EchoProvider(),
      port: 0,
      workspace,
      permissionMode: "auto",
    })
    try {
      await running.mcp.start()
      const response = await running.app.request("/health", {
        headers: { authorization: `Bearer ${running.token}` },
      })
      expect(await response.json()).toMatchObject({
        mcp: {
          tools: [
            "mcp__fixture__echo",
            "mcp__fixture__list_resources",
            "mcp__fixture__read_resource",
            "mcp__fixture__list_prompts",
            "mcp__fixture__get_prompt",
          ],
          errors: [],
        },
      })
    } finally {
      await closeServer(running.server)
      running.store.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it("answers a structured question through the HTTP route", async () => {
    const store = new MemorySessionStore()
    const tasks = new BackgroundTaskManager(store)
    const questions = new QuestionBroker(store)
    let step = 0
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat() {
        step++
        if (step === 1) {
          yield {
            type: "tool_call",
            call: {
              id: "call_q",
              name: "question",
              arguments: JSON.stringify({
                questions: [
                  {
                    question: "Which package manager?",
                    options: [{ label: "npm" }, { label: "pnpm" }],
                  },
                ],
              }),
            },
          }
          return
        }
        yield { type: "text", text: "using pnpm" }
      },
    }
    const app = createApp(
      store,
      provider,
      "",
      new ToolRegistry(),
      new PermissionBroker(store, "auto"),
      process.cwd(),
      tasks,
      { effort: "auto" },
      { token: "test-token" },
      { questions },
    )

    try {
      const created = await app.request("/v1/sessions", {
        method: "POST",
        headers,
        body: "{}",
      })
      const session = (await created.json()) as { id: string }
      await app.request(`/v1/sessions/${session.id}/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "set it up" }),
      })

      let requestId = ""
      await vi.waitFor(() => {
        const request = store
          .events(session.id)
          .find((event) => event.type === "question.requested")
        if (request?.type !== "question.requested") throw new Error("pending")
        requestId = request.requestId
      })

      const answered = await app.request(
        `/v1/sessions/${session.id}/questions/${requestId}`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ answers: ["pnpm"] }),
        },
      )
      expect(answered.status).toBe(200)

      await vi.waitFor(
        () =>
          expect(
            store
              .events(session.id)
              .some((event) => event.type === "run.completed"),
          ).toBe(true),
        { timeout: 5_000 },
      )
      expect(
        store
          .events(session.id)
          .find((event) => event.type === "tool.completed"),
      ).toMatchObject({ output: expect.stringContaining("A: pnpm") })
    } finally {
      tasks.close()
    }
  })

  it("reverts the last turn and hides it from the snapshot", async () => {
    const { app, store, tasks } = setup()
    try {
      const created = await app.request("/v1/sessions", {
        method: "POST",
        headers,
        body: "{}",
      })
      const session = (await created.json()) as { id: string }

      for (const text of ["hello", "again"]) {
        await app.request(`/v1/sessions/${session.id}/messages`, {
          method: "POST",
          headers,
          body: JSON.stringify({ text }),
        })
        await vi.waitFor(
          () =>
            expect(
              store
                .events(session.id)
                .filter((event) => event.type === "run.completed").length,
            ).toBe(text === "hello" ? 1 : 2),
          { timeout: 5_000 },
        )
      }

      const reverted = await app.request(`/v1/sessions/${session.id}/revert`, {
        method: "POST",
        headers,
        body: "{}",
      })
      expect(reverted.status).toBe(200)
      expect(await reverted.json()).toMatchObject({ restored: "again" })

      const snapshot = await app.request(`/v1/sessions/${session.id}`, {
        headers,
      })
      expect(await snapshot.json()).toMatchObject({
        messages: [
          { role: "user", text: "hello" },
          { role: "assistant", text: "Echo: hello" },
        ],
      })
    } finally {
      tasks.close()
    }
  })

  it("lists discovered skills", async () => {
    const store = new MemorySessionStore()
    const tasks = new BackgroundTaskManager(store)
    const app = createApp(
      store,
      new EchoProvider(),
      "",
      new ToolRegistry(),
      new PermissionBroker(store, "confirm"),
      process.cwd(),
      tasks,
      { effort: "auto" },
      { token: "test-token" },
      {
        skills: [
          {
            id: "checks",
            name: "checks",
            description: "Use when running checks.",
            body: "Run checks.",
            file: ".opencontinue/skills/checks/SKILL.md",
            files: ["SKILL.md"],
          },
        ],
      },
    )
    try {
      const response = await app.request("/v1/skills", { headers })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        skills: [
          {
            id: "checks",
            name: "checks",
            description: "Use when running checks.",
            file: ".opencontinue/skills/checks/SKILL.md",
            files: ["SKILL.md"],
          },
        ],
      })
    } finally {
      tasks.close()
    }
  })

  it("compacts a completed session", async () => {
    const { app, store, tasks } = setup()
    try {
      const created = await app.request("/v1/sessions", {
        method: "POST",
        headers,
        body: "{}",
      })
      const session = (await created.json()) as { id: string }

      const prompted = await app.request(`/v1/sessions/${session.id}/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "hello" }),
      })
      expect(prompted.status).toBe(202)
      await vi.waitFor(
        () =>
          expect(
            store
              .events(session.id)
              .some((event) => event.type === "run.completed"),
          ).toBe(true),
        { timeout: 5_000 },
      )

      const compacted = await app.request(
        `/v1/sessions/${session.id}/compact`,
        { method: "POST", headers, body: "{}" },
      )
      expect(compacted.status).toBe(200)
      const body = (await compacted.json()) as {
        summary: string
        uptoSeq: number
      }
      expect(body.summary).toContain("Echo: hello")
      expect(
        store
          .events(session.id)
          .find((event) => event.type === "compaction.completed"),
      ).toMatchObject({ summary: body.summary, uptoSeq: body.uptoSeq })
    } finally {
      tasks.close()
    }
  })

  it("resolves a permission reply with always", async () => {
    const { app, store, contextless, tasks, permissions } = (() => {
      const created = setup()
      return { ...created, contextless: created.store.create() }
    })()
    try {
      const pending = permissions.authorize(
        writeTool,
        { path: "a.txt" },
        { workspace: process.cwd(), sessionId: contextless.id },
      )
      await vi.waitFor(() =>
        expect(
          store
            .events(contextless.id)
            .some((event) => event.type === "permission.requested"),
        ).toBe(true),
      )
      const request = store
        .events(contextless.id)
        .find((event) => event.type === "permission.requested")
      if (request?.type !== "permission.requested") throw new Error("request missing")

      const response = await app.request(
        `/v1/sessions/${contextless.id}/permissions/${request.requestId}`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ decision: "always" }),
        },
      )
      expect(response.status).toBe(200)
      await expect(pending).resolves.toMatchObject({ approved: true })

      await expect(
        permissions.authorize(writeTool, { path: "b.txt" }, {
          workspace: process.cwd(),
          sessionId: contextless.id,
        }),
      ).resolves.toMatchObject({ approved: true, reason: "allow" })
    } finally {
      tasks.close()
    }
  })
})
