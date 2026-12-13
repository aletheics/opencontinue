import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { MemorySessionStore } from "@opencontinue/core"
import type { ChatMessage, ChatProvider } from "@opencontinue/providers"
import { ToolRegistry, type PermissionGate } from "@opencontinue/tools"

import { DEFAULT_SYSTEM_PROMPT, runAgent } from "./agent.js"
import { builtinAgents } from "./agents.js"
import { PermissionBroker } from "./permissions.js"
import { QuestionBroker } from "./questions.js"

const allowAll: PermissionGate = {
  async authorize() {
    return true
  },
}

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(
    temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

async function makeWorkspace(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencontinue-agent-"))
  temporary.push(directory)
  return directory
}

describe("default system prompt", () => {
  it("guides answer structure without forcing headings", () => {
    expect(DEFAULT_SYSTEM_PROMPT).toContain("Shape the answer to the task")
    expect(DEFAULT_SYSTEM_PROMPT).toContain("simple questions directly")
    expect(DEFAULT_SYSTEM_PROMPT).toContain("Do not force headings or tables")
    expect(DEFAULT_SYSTEM_PROMPT).toContain("Answer in the user's language")
  })
})

describe("runAgent", () => {
  it("streams provider text into the session", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "hi" })

    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat() {
        yield { type: "text", text: "Hello" }
        yield { type: "text", text: " world" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
    })

    expect(store.snapshot(session.id)?.messages).toEqual([
      { role: "user", text: "hi" },
      { role: "assistant", text: "Hello world" },
    ])
    const types = store.events(session.id).map((event) => event.type)
    expect(types).toContain("run.started")
    expect(types).toContain("run.completed")
  })

  it("passes signed thinking blocks to the next tool step", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "write a.txt" })

    let step = 0
    const seen: ChatMessage[][] = []
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat(request) {
        seen.push(request.messages)
        step++
        if (step === 1) {
          yield {
            type: "thinking",
            block: { text: "plan the write", signature: "sig-1" },
          }
          yield {
            type: "tool_call",
            call: {
              id: "call_1",
              name: "write",
              arguments: JSON.stringify({ path: "a.txt", content: "hello" }),
            },
          }
          return
        }
        yield { type: "text", text: "done" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
    })

    const assistant = seen[1]!.find(
      (message) => message.role === "assistant" && message.thinking?.length,
    )
    expect(assistant).toMatchObject({
      role: "assistant",
      thinking: [{ text: "plan the write", signature: "sig-1" }],
    })
    expect(
      store
        .events(session.id)
        .find((event) => event.type === "thinking.completed"),
    ).toMatchObject({
      text: "plan the write",
      step: 0,
      durationMs: expect.any(Number),
    })
    await expect(readFile(path.join(workspace, "a.txt"), "utf8")).resolves.toBe("hello")
  })

  it("executes a tool call and continues the conversation", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "write a.txt" })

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
              id: "call_1",
              name: "write",
              arguments: JSON.stringify({ path: "a.txt", content: "hello" }),
            },
          }
          return
        }
        yield { type: "text", text: "done" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
    })

    expect(await readFile(path.join(workspace, "a.txt"), "utf8")).toBe("hello")
    const types = store.events(session.id).map((event) => event.type)
    expect(types).toContain("tool.started")
    expect(types).toContain("tool.completed")
    expect(store.snapshot(session.id)?.messages).toEqual([
      { role: "user", text: "write a.txt" },
      { role: "assistant", text: "done" },
    ])
  })

  it("reconstructs multi-step history across turns", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "write a.txt" })

    const seen: ChatMessage[][] = []
    let step = 0
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat(request) {
        seen.push(structuredClone(request.messages))
        step++
        if (step === 1) {
          yield {
            type: "tool_call",
            call: {
              id: "call_1",
              name: "write",
              arguments: JSON.stringify({ path: "a.txt", content: "hello" }),
            },
          }
          return
        }
        if (step === 2) {
          yield { type: "text", text: "done" }
          return
        }
        yield { type: "text", text: "again done" }
      },
    }

    const run = () =>
      runAgent({
        store,
        sessionId: session.id,
        provider,
        tools: new ToolRegistry(),
        permissions: allowAll,
        workspace,
      })

    await run()
    store.append(session.id, { type: "message.user", text: "again" })
    await run()

    expect(seen.at(-1)).toEqual([
      { role: "user", content: "write a.txt" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_1",
            name: "write",
            arguments: JSON.stringify({ path: "a.txt", content: "hello" }),
          },
        ],
      },
      { role: "tool", toolCallId: "call_1", content: "Wrote 5 characters to a.txt" },
      { role: "assistant", content: "done" },
      { role: "user", content: "again" },
    ])
  })

  it("passes the configured child environment to tools", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "env" })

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
              id: "call_1",
              name: "bash",
              arguments: JSON.stringify({
                command: `node -e "console.log(process.env.TEST_ONLY ?? 'missing')"`,
              }),
            },
          }
          return
        }
        yield { type: "text", text: "done" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
      env: { ...process.env, TEST_ONLY: "agent-env" },
    })

    expect(
      store
        .events(session.id)
        .find((event) => event.type === "tool.completed"),
    ).toMatchObject({ output: "agent-env" })
  })

  it("records a non-zero shell exit as a failed tool inside a completed run", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "fail" })

    const seen: ChatMessage[][] = []
    let step = 0
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat(request) {
        seen.push(structuredClone(request.messages))
        step++
        if (step === 1) {
          yield {
            type: "tool_call",
            call: {
              id: "call_1",
              name: "bash",
              arguments: JSON.stringify({ command: 'node -e "process.exit(3)"' }),
            },
          }
          return
        }
        yield { type: "text", text: "the command failed" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
    })

    const events = store.events(session.id)
    expect(events.find((event) => event.type === "tool.completed")).toMatchObject({
      failed: true,
      exitCode: 3,
    })
    expect(events.some((event) => event.type === "run.completed")).toBe(true)
    expect(events.some((event) => event.type === "run.failed")).toBe(false)
    expect(seen[1]?.find((message) => message.role === "tool")).toMatchObject({
      content: expect.stringContaining("Exit code 3"),
    })
    expect(store.snapshot(session.id)?.messages.at(-1)).toEqual({
      role: "assistant",
      text: "the command failed",
    })
  })

  it("still completes the run after a denied tool and tells the model why", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "run it" })

    const seen: ChatMessage[][] = []
    let step = 0
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat(request) {
        seen.push(structuredClone(request.messages))
        step++
        if (step === 1) {
          yield {
            type: "tool_call",
            call: {
              id: "call_1",
              name: "bash",
              arguments: JSON.stringify({ command: "echo hi" }),
            },
          }
          return
        }
        yield { type: "text", text: "not allowed" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: {
        async authorize() {
          return false
        },
      },
      workspace,
    })

    const events = store.events(session.id)
    expect(events.find((event) => event.type === "tool.failed")).toMatchObject({
      error: "Permission denied",
    })
    expect(events.some((event) => event.type === "run.completed")).toBe(true)
    expect(events.some((event) => event.type === "run.failed")).toBe(false)
    expect(seen[1]?.find((message) => message.role === "tool")).toMatchObject({
      content: "Error: Permission denied",
    })
  })

  it("records the broker authorization reason on completion", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "write a.txt" })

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
              id: "call_1",
              name: "write",
              arguments: JSON.stringify({ path: "a.txt", content: "hello" }),
            },
          }
          return
        }
        yield { type: "text", text: "done" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: {
        async authorize() {
          return { approved: true, reason: "auto" }
        },
      },
      workspace,
    })

    expect(store.events(session.id).find((event) => event.type === "tool.completed")).toMatchObject(
      { authorization: "auto" },
    )
  })

  it("aborts while a permission is pending without running the tool", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "write the marker" })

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
              id: "call_1",
              name: "bash",
              arguments: JSON.stringify({
                command:
                  'node -e "require(\'fs\').writeFileSync(\'marker.txt\',\'x\')"',
              }),
            },
          }
          return
        }
        yield { type: "text", text: "should not continue" }
      },
    }

    const controller = new AbortController()
    const permissions = new PermissionBroker(store, "confirm")
    store.subscribe(session.id, (event) => {
      if (event.type === "permission.requested") controller.abort()
    })

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions,
      workspace,
      signal: controller.signal,
    })

    const events = store.events(session.id)
    const types = events.map((event) => event.type)
    expect(types).toContain("permission.requested")
    expect(types).toContain("permission.resolved")
    expect(types).toContain("run.failed")
    expect(events.find((event) => event.type === "run.failed")).toMatchObject({
      interrupted: true,
    })
    expect(types).not.toContain("tool.completed")
    await expect(readFile(path.join(workspace, "marker.txt"), "utf8")).rejects.toThrow()
  })

  it("asks the user a structured question through the broker", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "set it up" })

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

    const questions = new QuestionBroker(store)
    store.subscribe(session.id, (event) => {
      if (event.type === "question.requested") {
        questions.resolve(event.requestId, { answers: ["pnpm"] }, session.id)
      }
    })

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
      questions,
    })

    expect(
      store
        .events(session.id)
        .find((event) => event.type === "tool.completed"),
    ).toMatchObject({ output: expect.stringContaining("A: pnpm") })
    expect(store.snapshot(session.id)?.messages.at(-1)).toEqual({
      role: "assistant",
      text: "using pnpm",
    })
  })

  it("runs a subagent in a child session and returns its answer", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "delegate" })

    let parentStep = 0
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat(request) {
        const lastUser = [...request.messages]
          .reverse()
          .find((message) => message.role === "user")
        if (lastUser?.content === "child task") {
          yield { type: "text", text: "child result" }
          return
        }
        parentStep++
        if (parentStep === 1) {
          yield {
            type: "tool_call",
            call: {
              id: "call_1",
              name: "subagent",
              arguments: JSON.stringify({
                description: "research",
                prompt: "child task",
              }),
            },
          }
          return
        }
        yield { type: "text", text: "parent done" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
      agent: builtinAgents()[0],
      agents: builtinAgents(),
    })

    const children = store
      .list()
      .filter((item) => item.id !== session.id)
    expect(children).toHaveLength(1)
    const child = store.get(children[0]!.id)!
    expect(child.title).toContain("Subagent: research")
    expect(store.snapshot(child.id)?.messages).toEqual([
      { role: "user", text: "child task" },
      { role: "assistant", text: "child result" },
    ])
    expect(
      store
        .events(session.id)
        .find((event) => event.type === "tool.completed"),
    ).toMatchObject({
      output: expect.stringContaining("child result"),
    })
    expect(store.snapshot(session.id)?.messages.at(-1)).toEqual({
      role: "assistant",
      text: "parent done",
    })
  })

  it("does not let a subagent spawn another subagent", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "delegate" })

    let parentStep = 0
    let childStep = 0
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat(request) {
        const lastUser = [...request.messages]
          .reverse()
          .find((message) => message.role === "user")
        if (lastUser?.content === "child task") {
          childStep++
          if (childStep === 1) {
            yield {
              type: "tool_call",
              call: {
                id: "call_1",
                name: "subagent",
                arguments: JSON.stringify({
                  description: "nested",
                  prompt: "grandchild",
                }),
              },
            }
            return
          }
          yield { type: "text", text: "child done" }
          return
        }
        parentStep++
        if (parentStep === 1) {
          yield {
            type: "tool_call",
            call: {
              id: "call_2",
              name: "subagent",
              arguments: JSON.stringify({
                description: "child",
                prompt: "child task",
              }),
            },
          }
          return
        }
        yield { type: "text", text: "parent done" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
      agent: builtinAgents()[0],
      agents: builtinAgents(),
    })

    const child = store
      .list()
      .find((item) => item.id !== session.id)
    expect(child).toBeDefined()
    expect(
      store
        .events(child!.id)
        .find((event) => event.type === "tool.failed"),
    ).toMatchObject({ error: expect.stringContaining("not available") })
  })

  it("retries a transient provider failure before any output", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "hi" })

    let calls = 0
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat() {
        calls++
        if (calls === 1) throw new Error("Provider request failed (429): rate limited")
        yield { type: "text", text: "recovered" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
      retry: { maxRetries: 2, baseDelayMs: 1 },
    })

    expect(calls).toBe(2)
    expect(
      store
        .events(session.id)
        .find((event) => event.type === "run.retrying"),
    ).toMatchObject({ attempt: 1, error: expect.stringContaining("429") })
    expect(store.snapshot(session.id)?.messages.at(-1)).toEqual({
      role: "assistant",
      text: "recovered",
    })
  })

  it("does not retry authentication failures", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "hi" })

    let calls = 0
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat() {
        calls++
        throw new Error("Provider request failed (401): invalid key")
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
      retry: { maxRetries: 2, baseDelayMs: 1 },
    })

    expect(calls).toBe(1)
    expect(
      store.events(session.id).some((event) => event.type === "run.retrying"),
    ).toBe(false)
    expect(
      store.events(session.id).some((event) => event.type === "run.failed"),
    ).toBe(true)
  })

  it("does not retry after partial output", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "hi" })

    let calls = 0
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat() {
        calls++
        yield { type: "text", text: "partial" }
        throw new Error("Provider request failed (500): stream broke")
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
      retry: { maxRetries: 2, baseDelayMs: 1 },
    })

    expect(calls).toBe(1)
    expect(
      store
        .events(session.id)
        .filter((event) => event.type === "message.assistant.delta"),
    ).toHaveLength(1)
    expect(
      store.events(session.id).some((event) => event.type === "run.retrying"),
    ).toBe(false)
  })

  it("disables tools on the final step and asks for a summary", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "do it" })

    let step = 0
    let finalTools: number | undefined
    let finalPrompt = ""
    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat(request) {
        step++
        if (step === 1) {
          yield {
            type: "tool_call",
            call: {
              id: "call_1",
              name: "bash",
              arguments: JSON.stringify({ command: "echo hi" }),
            },
          }
          return
        }
        finalTools = request.tools?.length
        finalPrompt =
          request.messages.at(-1)?.content ?? ""
        yield { type: "text", text: "summary of the work" }
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
      maxSteps: 2,
    })

    expect(finalTools).toBe(0)
    expect(finalPrompt).toContain("final step")
    expect(store.events(session.id).some((event) => event.type === "run.completed")).toBe(
      true,
    )
    expect(store.events(session.id).some((event) => event.type === "run.failed")).toBe(
      false,
    )
    expect(store.snapshot(session.id)?.messages.at(-1)).toEqual({
      role: "assistant",
      text: "summary of the work",
    })
  })

  it("records a failed run", async () => {
    const workspace = await makeWorkspace()
    const store = new MemorySessionStore()
    const session = store.create()
    store.append(session.id, { type: "message.user", text: "hi" })

    const provider: ChatProvider = {
      id: "fake",
      model: "fake",
      async *streamChat() {
        throw new Error("boom")
      },
    }

    await runAgent({
      store,
      sessionId: session.id,
      provider,
      tools: new ToolRegistry(),
      permissions: allowAll,
      workspace,
    })

    const types = store.events(session.id).map((event) => event.type)
    expect(types).toContain("run.failed")
    expect(store.snapshot(session.id)?.messages.at(-1)?.text).toContain("boom")
  })
})
