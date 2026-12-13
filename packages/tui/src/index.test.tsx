import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"

import {
  loadProviderConfig,
  saveAuthConfig,
  saveProviderConfig,
} from "@opencontinue/config"
import { createSessionStore } from "@opencontinue/core"
import { EchoProvider } from "@opencontinue/providers"
import { closeServer, startServer } from "@opencontinue/server"
import { render } from "ink-testing-library"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { Transcript, TranscriptItem } from "./components/Transcript.js"
import { App } from "./index.js"

let home = ""
let previousHome: string | undefined
let previousInitCwd: string | undefined

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "opencontinue-tui-"))
  previousHome = process.env.OPENCONTINUE_HOME
  previousInitCwd = process.env.INIT_CWD
  process.env.OPENCONTINUE_HOME = home
  process.env.INIT_CWD = home
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.OPENCONTINUE_HOME
  else process.env.OPENCONTINUE_HOME = previousHome
  if (previousInitCwd === undefined) delete process.env.INIT_CWD
  else process.env.INIT_CWD = previousInitCwd
  await rm(home, { recursive: true, force: true })
})

function output(frames: string[]): string {
  return frames.join("\n").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
}

async function ready(lastFrame: () => string | undefined): Promise<void> {
  await vi.waitFor(() => expect(lastFrame()).toContain("Type a message…"), {
    timeout: 5000,
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function fakeProvider(
  models: string[] = ["gpt-6.2"],
  options: { modelsStatus?: number } = {},
): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer((request, response) => {
    if (request.url === "/v1/models") {
      const status = options.modelsStatus ?? 200
      response.writeHead(status, { "content-type": "application/json" })
      response.end(
        status === 200
          ? JSON.stringify({ data: models.map((id) => ({ id })) })
          : JSON.stringify({ error: { message: "Authentication Fails: invalid key" } }),
      )
      return
    }

    if (request.url === "/v1/chat/completions") {
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "hello from tui" } }] })}\n\n`,
      )
      response.end("data: [DONE]\n\n")
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeQuestionProvider(): Promise<{
  server: http.Server
  url: string
}> {
  const server = http.createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url !== "/v1/chat/completions") {
      response.writeHead(404)
      response.end()
      return
    }

    let body = ""
    request.on("data", (chunk) => {
      body += chunk
    })
    request.on("end", () => {
      const parsed = JSON.parse(body || "{}") as {
        messages?: Array<{ role?: string }>
      }
      const answered = (parsed.messages ?? []).some(
        (message) => message.role === "tool",
      )
      response.writeHead(200, { "content-type": "text/event-stream" })
      if (answered) {
        response.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "using pnpm" } }] })}\n\n`,
        )
      } else {
        const args = JSON.stringify({
          questions: [
            {
              header: "Package manager",
              question: "Which package manager should I use?",
              options: [{ label: "npm" }, { label: "pnpm" }],
            },
          ],
        })
        response.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_q",
                      function: { name: "question", arguments: args },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        )
      }
      response.end("data: [DONE]\n\n")
    })
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeBlockingProvider(): Promise<{
  server: http.Server
  url: string
}> {
  const server = http.createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url === "/v1/chat/completions") {
      response.writeHead(200, { "content-type": "text/event-stream" })
      request.on("close", () => {
        if (!response.writableEnded) response.end()
      })
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeSlowProvider(
  delayMs = 500,
): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer(async (request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url === "/v1/chat/completions") {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "slow done" } }] })}\n\n`,
      )
      response.end("data: [DONE]\n\n")
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeLineProvider(
  lines = 30,
): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer(async (request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url === "/v1/chat/completions") {
      response.writeHead(200, { "content-type": "text/event-stream" })
      for (let index = 0; index < lines; index++) {
        response.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: `line ${index}\n\n` } }],
          })}\n\n`,
        )
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      await new Promise((resolve) => setTimeout(resolve, 800))
      response.end("data: [DONE]\n\n")
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeTodoProvider(): Promise<{ server: http.Server; url: string }> {
  let chatCalls = 0
  const server = http.createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url === "/v1/chat/completions") {
      chatCalls++
      response.writeHead(200, { "content-type": "text/event-stream" })
      if (chatCalls === 1) {
        response.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_todo",
                      function: {
                        name: "todo",
                        arguments: JSON.stringify({
                          todos: [
                            {
                              content: "Inspect the parser",
                              status: "completed",
                            },
                            {
                              content: "Fix the bug",
                              status: "in_progress",
                              activeForm: "Fixing the bug",
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        )
      } else {
        response.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "fixed" } }] })}\n\n`,
        )
      }
      response.end("data: [DONE]\n\n")
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeToolProvider(): Promise<{ server: http.Server; url: string }> {
  let chatCalls = 0
  const server = http.createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url === "/v1/chat/completions") {
      chatCalls++
      response.writeHead(200, { "content-type": "text/event-stream" })
      if (chatCalls === 1) {
        response.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: "echo hi" }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        )
      } else {
        response.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "done" } }] })}\n\n`,
        )
      }
      response.end("data: [DONE]\n\n")
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeBackgroundProvider(
  command = `node -e "setTimeout(() => console.log('bg output'), 400)"`,
  options: { background?: boolean } = {},
): Promise<{ server: http.Server; url: string }> {
  let chatCalls = 0
  const server = http.createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url === "/v1/chat/completions") {
      chatCalls++
      response.writeHead(200, { "content-type": "text/event-stream" })
      if (chatCalls === 1) {
        response.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_bg",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({
                          command,
                          ...(options.background === false
                            ? {}
                            : { background: true }),
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        )
      } else {
        response.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "started" } }],
          })}\n\n`,
        )
      }
      response.end("data: [DONE]\n\n")
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeUsageProvider(): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url === "/v1/chat/completions") {
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "used tokens" } }] })}\n\n`,
      )
      response.write(
        `data: ${JSON.stringify({
          choices: [],
          usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
        })}\n\n`,
      )
      response.end("data: [DONE]\n\n")
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeFailingBashProvider(): Promise<{
  server: http.Server
  url: string
}> {
  let chatCalls = 0
  const server = http.createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url === "/v1/chat/completions") {
      chatCalls++
      response.writeHead(200, { "content-type": "text/event-stream" })
      if (chatCalls === 1) {
        response.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({
                          command: 'node -e "process.exit(3)"',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        )
      } else {
        response.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "command failed" } }],
          })}\n\n`,
        )
      }
      response.end("data: [DONE]\n\n")
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

async function fakeWriteProvider(): Promise<{ server: http.Server; url: string }> {
  let chatCalls = 0
  const server = http.createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ data: [{ id: "gpt-6.2" }] }))
      return
    }

    if (request.url === "/v1/chat/completions") {
      chatCalls++
      response.writeHead(200, { "content-type": "text/event-stream" })
      if (chatCalls === 1) {
        response.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      function: {
                        name: "write",
                        arguments: JSON.stringify({ path: "note.txt", content: "hello\n" }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        )
      } else {
        response.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "done" } }] })}\n\n`,
        )
      }
      response.end("data: [DONE]\n\n")
      return
    }

    response.writeHead(404)
    response.end()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}/v1` }
}

describe("TUI", () => {
  it("renders OpenContinue transcript blocks", () => {
    const tool = render(
      <TranscriptItem
        item={{
          kind: "tool",
          id: "tool:1",
          runId: "run:1",
          name: "bash",
          input: { command: "echo hi" },
          status: "done",
          output: Array.from({ length: 8 }, (_, index) => `line ${index}`).join("\n"),
          authorization: "auto",
        }}
        columns={80}
        expanded={false}
        leading={false}
      />,
    )
    const toolFrame = tool.lastFrame() ?? ""
    expect(toolFrame).toContain("● Bash(echo hi)")
    expect(toolFrame).toContain("⎿")
    expect(toolFrame).toContain("ctrl+o to expand")
    expect(toolFrame).toContain("Allowed by auto mode")
    expect(toolFrame).not.toContain("╭")
    tool.unmount()

    const user = render(
      <TranscriptItem
        item={{ kind: "user", id: "user:1", text: "fix the bug" }}
        columns={80}
        expanded={false}
        leading={false}
      />,
    )
    expect(user.lastFrame() ?? "").toContain("> fix the bug")
    user.unmount()

    const assistant = render(
      <TranscriptItem
        item={{ kind: "assistant", id: "a1", runId: "r1", text: "first\n\nsecond" }}
        columns={40}
        expanded={false}
        leading={false}
      />,
    )
    const assistantFrame = assistant.lastFrame() ?? ""
    expect(assistantFrame).toContain("⏺ first")
    expect(assistantFrame).toContain("  second")
    assistant.unmount()

    const empty = render(
      <TranscriptItem
        item={{
          kind: "tool",
          id: "tool:2",
          runId: "run:1",
          name: "bash",
          input: { command: "true" },
          status: "done",
        }}
        columns={80}
        expanded={false}
        leading={false}
        workspace={"D:\\work"}
      />,
    )
    const emptyFrame = empty.lastFrame() ?? ""
    expect(emptyFrame).toContain("(No output)")
    expect(emptyFrame).toContain("(timeout 2m)")
    empty.unmount()
  })

  it("only labels the auto-mode reason recorded by the broker", () => {
    const base = {
      kind: "tool" as const,
      id: "tool:auto",
      runId: "run:1",
      name: "bash",
      input: { command: "echo hi" },
      status: "done" as const,
      output: "hi",
    }

    const auto = render(
      <TranscriptItem
        item={{ ...base, authorization: "auto" }}
        columns={80}
        expanded={false}
        leading={false}
      />,
    )
    expect(auto.lastFrame() ?? "").toContain("Allowed by auto mode")
    auto.unmount()

    const user = render(
      <TranscriptItem
        item={{ ...base, authorization: "user" }}
        columns={80}
        expanded={false}
        leading={false}
      />,
    )
    expect(user.lastFrame() ?? "").not.toContain("Allowed by auto mode")
    user.unmount()
  })

  it("renders the update summary and line-numbered diff", () => {
    const diff = [
      "Index: src/app.ts",
      "===================================================================",
      "--- src/app.ts",
      "+++ src/app.ts",
      "@@ -1,2 +1,2 @@",
      " context",
      "-old",
      "+new",
    ].join("\n")

    const view = render(
      <TranscriptItem
        item={{
          kind: "tool",
          id: "tool:update",
          runId: "run:1",
          name: "edit",
          input: { path: "src/app.ts" },
          status: "done",
          diff,
        }}
        columns={80}
        expanded={false}
        leading={false}
      />,
    )
    const frame = view.lastFrame() ?? ""

    expect(frame).toContain("● Update(src/app.ts)")
    expect(frame).toContain("Added 1 line, removed 1 line")
    expect(frame).toContain("@@ -1,2 +1,2 @@")
    expect(frame).toContain("1 1   context")
    expect(frame).toContain("2    -old")
    expect(frame).toContain("  2  +new")
    expect(frame).not.toContain("--- src/app.ts")
    expect(frame).not.toContain("+++ src/app.ts")
    view.unmount()
  })

  it("clips a long live assistant response to the viewport", () => {
    const text = Array.from({ length: 10 }, (_, index) => `line ${index}`).join(
      "\n\n",
    )
    const view = render(
      <Transcript
        items={[{ kind: "assistant", id: "a1", runId: "r1", text }]}
        columns={40}
        expanded={false}
        leading={false}
        maxLines={4}
      />,
    )
    const frame = view.lastFrame() ?? ""
    expect(frame).toContain("earlier lines")
    expect(frame).toContain("line 9")
    expect(frame).not.toContain("line 1")
    view.unmount()
  })

  it("starts a configured provider without flashing the picker", async () => {
    saveProviderConfig({ provider: "echo", model: "echo" })

    const { lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      expect(output(frames)).not.toContain("Select a provider")
      expect(output(frames)).not.toContain("Select a model")
      expect(output(frames)).toContain("Starting session…")
      expect(lastFrame()).toContain("Echo (offline)")
    } finally {
      unmount()
    }
  }, 20000)

  it("uses provider-reported token usage in /usage", async () => {
    const { server, url } = await fakeUsageProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("count tokens")
      await vi.waitFor(() => expect(lastFrame()).toContain("> count tokens"))
      stdin.write("\r")

      await vi.waitFor(() => expect(output(frames)).toContain("used tokens"), {
        timeout: 5000,
      })

      stdin.write("/usage")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /usage"))
      stdin.write("\r")
      await vi.waitFor(() =>
        expect(output(frames)).toContain("Tokens · 150 total"),
      )
      expect(output(frames)).toContain("input 120 · output 30 · 1 API call")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("stashes and restores the prompt with ctrl+s", async () => {
    saveProviderConfig({ provider: "echo", model: "echo" })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("draft prompt")
      await vi.waitFor(() => expect(lastFrame()).toContain("> draft prompt"))

      stdin.write("\u0013")
      await vi.waitFor(() =>
        expect(output(frames)).toContain("Stashed the current prompt"),
      )
      expect(lastFrame()).not.toContain("> draft prompt")

      stdin.write("\u0013")
      await vi.waitFor(() => expect(lastFrame()).toContain("Stashed prompts (1)"))
      expect(lastFrame()).toContain("draft prompt")

      stdin.write("\r")
      await vi.waitFor(() => expect(lastFrame()).toContain("> draft prompt"))
    } finally {
      unmount()
    }
  }, 20000)

  it("shows providers before asking for a key", () => {
    const { lastFrame, unmount } = render(<App options={{ readonly: true }} />)
    const frame = lastFrame() ?? ""

    expect(frame).toContain("Select a provider")
    expect(frame).toContain("OpenAI (GPT)")
    expect(frame).toContain("DeepSeek")
    expect(frame).toContain("Kimi (Moonshot)")
    expect(frame).toContain("Claude (Anthropic)")
    expect(frame).toContain("OpenRouter")
    expect(frame).not.toContain("API key")

    unmount()
  })

  it("starts chat with a saved model even when model listing is unauthorized", async () => {
    const { server, url } = await fakeProvider(["gpt-6.2"], {
      modelsStatus: 401,
    })
    saveProviderConfig({
      provider: "openai",
      baseUrl: url,
      model: "gpt-6.2",
    })
    saveAuthConfig({ keys: { openai: "stale-key" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)
    try {
      await ready(lastFrame)
      expect(output(frames)).not.toContain("Model list failed")

      stdin.write("hello")
      await vi.waitFor(() => expect(lastFrame()).toContain("> hello"))
      stdin.write("\r")
      await vi.waitFor(
        () => expect(output(frames)).toContain("hello from tui"),
        { timeout: 5000 },
      )
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("lets the user replace a rejected key instead of trapping them", async () => {
    const { server, url } = await fakeProvider(["gpt-6.2"], {
      modelsStatus: 401,
    })
    // No saved model means the provider picker is shown first.
    saveProviderConfig({ provider: "openai", baseUrl: url })
    saveAuthConfig({ keys: { openai: "stale-key" } })

    const { stdin, lastFrame, unmount } = render(<App options={{}} />)
    try {
      await vi.waitFor(() =>
        expect(lastFrame() ?? "").toContain("Select a provider"),
      )
      stdin.write("\r")
      await vi.waitFor(
        () => expect(lastFrame() ?? "").toContain("API key"),
        { timeout: 5000 },
      )
      expect(lastFrame()).toContain("Authentication Fails: invalid key")

      stdin.write("\u001b")
      await vi.waitFor(() =>
        expect(lastFrame() ?? "").toContain("Select a provider"),
      )
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("asks for the selected provider's key", async () => {
    saveProviderConfig({ provider: "deepseek" })
    const { stdin, lastFrame, unmount } = render(<App options={{ readonly: true }} />)

    await vi.waitFor(() => {
      expect(lastFrame()).toContain("❯ DeepSeek")
    })

    stdin.write("\r")

    await vi.waitFor(() => {
      expect(lastFrame()).toContain("DeepSeek API key")
    })

    unmount()
  })

  it("filters providers by typed query", async () => {
    const { stdin, lastFrame, unmount } = render(<App options={{ readonly: true }} />)

    stdin.write("deepinfra")
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("Select a provider · /deepinfra/ (1/1)")
    })
    expect(lastFrame()).toContain("DeepInfra")
    expect(lastFrame()).not.toContain("OpenAI (GPT)")

    stdin.write("\u001b")
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("Select a provider (")
    })
    expect(lastFrame()).toContain("OpenAI (GPT)")

    unmount()
  })

  it("filters models by typed query", async () => {
    const { server, url } = await fakeProvider(["gpt-6.2", "deepseek-chat"])
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, unmount } = render(<App options={{ readonly: true }} />)

    try {
      await ready(lastFrame)
      stdin.write("/model")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /model"))
      stdin.write("\r")
      await vi.waitFor(() => expect(lastFrame()).toContain("Select a provider"))
      stdin.write("\r")
      await vi.waitFor(() => expect(lastFrame()).toContain("Select a model"), {
        timeout: 5000,
      })

      stdin.write("deep")
      await vi.waitFor(() => {
        expect(lastFrame()).toContain("Select a model · OpenAI (GPT) · /deep/ (1/1)")
      })
      expect(lastFrame()).toContain("deepseek-chat")
      expect(lastFrame()).not.toContain("> gpt-6.2")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("resumes a previous session from the slash command", async () => {
    const seed = createSessionStore({ workspace: home })
    const previous = seed.create("Previous work")
    seed.append(previous.id, { type: "message.user", text: "remember this" })
    seed.close()

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ readonly: true }} />,
    )

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("/resume")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /resume"))
      stdin.write("\r")
      await vi.waitFor(() => expect(lastFrame()).toContain("Resume a session"))
      expect(lastFrame()).toContain("Previous work")

      stdin.write("previous")
      await vi.waitFor(() => expect(lastFrame()).toContain("/previous/"))
      stdin.write("\r")
      await vi.waitFor(() => expect(output(frames)).toContain("> remember this"), {
        timeout: 5000,
      })
      expect(output(frames)).toContain("Restored session")
      expect(output(frames)).toContain("1 event")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("renames, archives, and deletes a session from the list", async () => {
    const seed = createSessionStore({ workspace: home })
    const previous = seed.create("Seed title")
    seed.append(previous.id, { type: "message.user", text: "seed work" })
    seed.close()

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ readonly: true }} />,
    )

    try {
      await ready(lastFrame)
      stdin.write("/resume")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /resume"))
      stdin.write("\r")
      await vi.waitFor(() => expect(lastFrame()).toContain("Resume a session"))

      stdin.write("seed")
      await vi.waitFor(() => expect(lastFrame()).toContain("/seed/"))

      stdin.write("\u0012")
      await vi.waitFor(() => expect(lastFrame()).toContain("Rename session"))
      stdin.write(" v2")
      stdin.write("\r")
      await vi.waitFor(() =>
        expect(output(frames)).toContain("Renamed session to “Seed title v2”."),
      )
      await vi.waitFor(() => expect(lastFrame()).toContain("Seed title v2"))

      stdin.write("\u0005")
      await vi.waitFor(() =>
        expect(output(frames)).toContain("Archived session Seed title"),
      )

      stdin.write("\u0001")
      await vi.waitFor(() =>
        expect(lastFrame()).toContain("Seed title v2 — archived"),
      )

      stdin.write("\u0004")
      await vi.waitFor(() => expect(lastFrame()).toContain("Press ctrl+d again"))
      stdin.write("\u0004")
      await vi.waitFor(() =>
        expect(output(frames)).toContain("Deleted session Seed title v2."),
      )
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("runs config-defined slash commands with arguments", async () => {
    await mkdir(path.join(home, ".opencontinue"), { recursive: true })
    await writeFile(
      path.join(home, ".opencontinue", "opencontinue.json"),
      JSON.stringify({
        commands: {
          hello: {
            template: "Greet $ARGUMENTS in one line.",
            description: "Greet from config",
          },
        },
      }),
    )

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)
    try {
      await ready(lastFrame)
      stdin.write("/hello")
      await vi.waitFor(
        () => expect(lastFrame()).toContain("Greet from config"),
        { timeout: 5000 },
      )
      stdin.write(" world")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /hello world"))
      stdin.write("\r")

      await vi.waitFor(
        () => expect(output(frames)).toContain("hello from tui"),
        { timeout: 5000 },
      )
      expect(output(frames)).toContain("> Greet world in one line.")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("labels generic sessions from their first message", async () => {
    const seed = createSessionStore({ workspace: home })
    const previous = seed.create()
    seed.append(previous.id, { type: "message.user", text: "fix the parser" })
    seed.close()

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ readonly: true }} />,
    )

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("/resume")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /resume"))
      stdin.write("\r")
      await vi.waitFor(() => expect(lastFrame()).toContain("Resume a session"))
      expect(lastFrame()).toContain("fix the parser")

      stdin.write("parser")
      await vi.waitFor(() => expect(lastFrame()).toContain("/parser/"))
      stdin.write("\r")
      await vi.waitFor(() => expect(output(frames)).toContain("> fix the parser"), {
        timeout: 5000,
      })
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("previews file diffs in the permission dialog", async () => {
    await writeFile(path.join(home, "note.txt"), "old\n")

    const { server, url } = await fakeWriteProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("change it")
      await vi.waitFor(() => expect(lastFrame()).toContain("> change it"))
      stdin.write("\r")

      await vi.waitFor(() => expect(lastFrame()).toContain("Do you want to proceed?"), {
        timeout: 5000,
      })
      expect(lastFrame()).toContain("note.txt")
      expect(lastFrame()).toContain("-old")
      expect(lastFrame()).toContain("+hello")

      stdin.write("n")
      await vi.waitFor(() => expect(output(frames)).toContain("done"), { timeout: 5000 })
      await expect(readFile(path.join(home, "note.txt"), "utf8")).resolves.toBe("old\n")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("shows a permission dialog and remembers the tool", async () => {
    const { server, url } = await fakeToolProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("run it")
      await vi.waitFor(() => expect(lastFrame()).toContain("> run it"))

      stdin.write("\r")
      await vi.waitFor(() => expect(lastFrame()).toContain("Do you want to proceed?"), {
        timeout: 5000,
      })
      expect(lastFrame()).toContain("echo hi")
      expect(lastFrame()).toContain("Working directory:")
      expect(lastFrame()).toContain(
        "Yes, and don't ask again for this tool in this session",
      )

      stdin.write("a")
      await vi.waitFor(() => expect(output(frames)).toContain("done"), { timeout: 5000 })
      expect(output(frames)).toContain("Bash(echo hi)")
      expect(output(frames)).toContain("hi")
      expect(output(frames)).toContain("1 command")
      expect(output(frames)).toContain("◆ Checkpoint saved")

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("/checkpoints")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /checkpoints"))
      stdin.write("\r")
      await vi.waitFor(() =>
        expect(output(frames)).toContain("◆ Checkpoints · 1"),
      )
      expect(output(frames)).toContain("completed")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("runs a direct shell command with !", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({
      provider: "openai",
      baseUrl: url,
      model: "gpt-6.2",
      permissionMode: "auto",
    })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("!echo shell-hi")
      await vi.waitFor(() => expect(lastFrame()).toContain("> !echo shell-hi"))
      stdin.write("\r")

      await vi.waitFor(
        () => expect(output(frames)).toContain("shell-hi"),
        { timeout: 5000 },
      )
      expect(output(frames)).toContain("Bash(echo shell-hi)")
      await vi.waitFor(
        () => expect(output(frames)).toContain("Worked for"),
        { timeout: 5000 },
      )
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("backgrounds a running command with ctrl+b", async () => {
    const command = `node -e "require('fs').writeFileSync('fg-marker','started'); console.log('fg-start'); setTimeout(() => console.log('fg-end'), 1500)"`
    const { server, url } = await fakeBackgroundProvider(command, {
      background: false,
    })
    saveProviderConfig({
      provider: "openai",
      baseUrl: url,
      model: "gpt-6.2",
      permissionMode: "auto",
    })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("run it")
      await vi.waitFor(() => expect(lastFrame()).toContain("> run it"))
      stdin.write("\r")

      await vi.waitFor(
        async () => {
          await access(path.join(home, "fg-marker"))
        },
        { timeout: 5000 },
      )
      stdin.write("\u0002")

      await vi.waitFor(
        () => expect(output(frames)).toContain("Moved to background task"),
        { timeout: 5000 },
      )
      await vi.waitFor(
        () => expect(output(frames)).toContain("◆ Background task completed"),
        { timeout: 8000 },
      )

      stdin.write("\u0002")
      await vi.waitFor(() => expect(lastFrame()).toContain("◆ Tasks"))
      expect(lastFrame()).toContain("fg-end")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 25000)

  it("lists and notifies a completed background task", async () => {
    const { server, url } = await fakeBackgroundProvider()
    saveProviderConfig({
      provider: "openai",
      baseUrl: url,
      model: "gpt-6.2",
      permissionMode: "auto",
    })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("start it")
      await vi.waitFor(() => expect(lastFrame()).toContain("> start it"))
      stdin.write("\r")

      await vi.waitFor(
        () => expect(output(frames)).toContain("Background task"),
        { timeout: 5000 },
      )
      await vi.waitFor(
        () => expect(output(frames)).toContain("◆ Background task completed"),
        { timeout: 5000 },
      )

      stdin.write("\u0002")
      await vi.waitFor(() => expect(lastFrame()).toContain("◆ Tasks"))
      expect(lastFrame()).toContain("completed")
      expect(lastFrame()).toContain("bg output")

      stdin.write("\u001b")
      await vi.waitFor(() => expect(lastFrame()).not.toContain("◆ Tasks"))
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("stops a background task from the task list", async () => {
    const { server, url } = await fakeBackgroundProvider(
      `node -e "require('fs').writeFileSync('bg-marker','started'); setTimeout(() => {}, 60000)"`,
    )
    saveProviderConfig({
      provider: "openai",
      baseUrl: url,
      model: "gpt-6.2",
      permissionMode: "auto",
    })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("start it")
      await vi.waitFor(() => expect(lastFrame()).toContain("> start it"))
      stdin.write("\r")

      await vi.waitFor(
        () => expect(output(frames)).toContain("Background task"),
        { timeout: 5000 },
      )
      // Stop only once the command is running so the kill reaches the whole
      // tree instead of racing the shell that is still spawning it.
      await vi.waitFor(
        async () => {
          await access(path.join(home, "bg-marker"))
        },
        { timeout: 5000 },
      )
      stdin.write("\u0002")
      await vi.waitFor(() => expect(lastFrame()).toContain("◆ Tasks"))
      expect(lastFrame()).toContain("running")

      stdin.write("s")
      await vi.waitFor(
        () => expect(lastFrame()).toContain("stopped"),
        { timeout: 10000 },
      )
      await vi.waitFor(
        () => expect(output(frames)).toContain("■ Background task stopped"),
        { timeout: 5000 },
      )
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("shows a failed command inside a completed run", async () => {
    const { server, url } = await fakeFailingBashProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("fail")
      await vi.waitFor(() => expect(lastFrame()).toContain("> fail"))
      stdin.write("\r")

      await vi.waitFor(() => expect(lastFrame()).toContain("Do you want to proceed?"), {
        timeout: 5000,
      })
      stdin.write("y")

      await vi.waitFor(() => expect(output(frames)).toContain("command failed"), {
        timeout: 5000,
      })
      await vi.waitFor(() => expect(output(frames)).toContain("Worked for"), {
        timeout: 5000,
      })
      expect(output(frames)).toContain("Exit code 3")
      expect(output(frames)).toContain("1 command (1 failed)")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("shows the auto-mode reason recorded by the broker", async () => {
    const { server, url } = await fakeToolProvider()
    saveProviderConfig({
      provider: "openai",
      baseUrl: url,
      model: "gpt-6.2",
      permissionMode: "auto",
    })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      expect(lastFrame()).toContain("▸▸ auto mode on")

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("run it")
      await vi.waitFor(() => expect(lastFrame()).toContain("> run it"))
      stdin.write("\r")

      await vi.waitFor(
        () => expect(output(frames)).toContain("Allowed by auto mode"),
        { timeout: 5000 },
      )
      await vi.waitFor(
        () => expect(output(frames)).toContain("Worked for"),
        { timeout: 5000 },
      )
      expect(output(frames)).toContain("Bash(echo hi)")
      expect(output(frames)).not.toContain("Do you want to proceed?")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("filters and completes slash commands", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, unmount } = render(<App options={{ readonly: true }} />)

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("/re")
      await vi.waitFor(() => {
        expect(lastFrame()).toContain("/resume")
      })
      expect(lastFrame()).not.toContain("show commands")

      stdin.write("\t")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /resume"))

      stdin.write("\u001b")
      await ready(lastFrame)
      expect(lastFrame()).not.toContain("/resume — resume a session")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("shows the workspace and git branch in the status line", async () => {
    await mkdir(path.join(home, ".git"), { recursive: true })
    await writeFile(path.join(home, ".git", "HEAD"), "ref: refs/heads/main\n")

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, unmount } = render(<App options={{ readonly: true }} />)

    try {
      await ready(lastFrame)
      expect(lastFrame()).toContain(path.basename(home))
      expect(lastFrame()).toContain("main")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("runs project slash commands as prompts", async () => {
    await mkdir(path.join(home, ".opencontinue", "command"), { recursive: true })
    await writeFile(
      path.join(home, ".opencontinue", "command", "hello.md"),
      "---\ndescription: Greet from a command\n---\n\nGreet $ARGUMENTS in one line.",
    )

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))

      stdin.write("/hello")
      await vi.waitFor(
        () => expect(lastFrame()).toContain("Greet from a command"),
        { timeout: 5000 },
      )

      stdin.write(" world")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /hello world"))
      stdin.write("\r")

      await vi.waitFor(
        () => expect(output(frames)).toContain("hello from tui"),
        { timeout: 5000 },
      )
      expect(output(frames)).toContain("> Greet world in one line.")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("completes @file mentions", async () => {
    await mkdir(path.join(home, "src"), { recursive: true })
    await writeFile(path.join(home, "src", "app.ts"), "export const app = 1\n")

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, unmount } = render(<App options={{ readonly: true }} />)

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("look @ap")
      await vi.waitFor(() => expect(lastFrame()).toContain("+ src/app.ts"), {
        timeout: 5000,
      })

      stdin.write("\t")
      await vi.waitFor(() =>
        expect(lastFrame()).toContain("> look @src/app.ts"),
      )
      expect(lastFrame()).not.toContain("+ src/app.ts")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("shows directories in @file completion", async () => {
    await mkdir(path.join(home, "src"), { recursive: true })
    await writeFile(path.join(home, "src", "app.ts"), "export const app = 1\n")

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, unmount } = render(<App options={{ readonly: true }} />)

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("@")
      await vi.waitFor(() =>
        expect(lastFrame()).toContain(`+ src${path.sep}`),
      )

      stdin.write("\t")
      await vi.waitFor(() => expect(lastFrame()).toContain("> @src/"))
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("persists the selected mode across launches", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const first = render(<App options={{}} />)
    try {
      await ready(first.lastFrame)
      expect(first.lastFrame()).toContain("▸▸ manual mode")

      first.stdin.write("/mode")
      await vi.waitFor(() => expect(first.lastFrame()).toContain("> /mode"))
      first.stdin.write("\r")
      await vi.waitFor(() => expect(first.lastFrame()).toContain("▸▸ auto mode on"))
    } finally {
      first.unmount()
    }

    const second = render(<App options={{}} />)
    try {
      await ready(second.lastFrame)
      expect(second.lastFrame()).toContain("▸▸ auto mode on")
    } finally {
      second.unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("shows the model's todo list above the prompt", async () => {
    const { server, url } = await fakeTodoProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("fix it")
      await vi.waitFor(() => expect(lastFrame()).toContain("> fix it"))
      stdin.write("\r")

      await vi.waitFor(() => expect(lastFrame()).toContain("Tasks · 1/2"), {
        timeout: 5000,
      })
      expect(lastFrame()).toContain("✓ Inspect the parser")
      expect(lastFrame()).toContain("▸ Fixing the bug")
      expect(output(frames)).not.toContain("Todo(")

      await vi.waitFor(() => expect(output(frames)).toContain("fixed"), {
        timeout: 5000,
      })
      expect(lastFrame()).toContain("Tasks · 1/2")

      stdin.write("\u0014")
      await vi.waitFor(() =>
        expect(lastFrame()).toContain("Tasks 1/2 · ctrl+t to show"),
      )
      expect(lastFrame()).not.toContain("Inspect the parser")

      stdin.write("\u0014")
      await vi.waitFor(() => expect(lastFrame()).toContain("Tasks · 1/2"))
      expect(lastFrame()).toContain("Inspect the parser")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("shows the effective permission rules with /permissions", async () => {
    await mkdir(path.join(home, ".opencontinue"), { recursive: true })
    await writeFile(
      path.join(home, ".opencontinue", "opencontinue.json"),
      JSON.stringify({
        permissions: {
          mode: "confirm",
          allow: ["read", "glob"],
          ask: ["write", "bash"],
          deny: ["rm"],
        },
      }),
    )

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("/permissions")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /permissions"))
      stdin.write("\r")

      await vi.waitFor(() =>
        expect(output(frames)).toContain("◈ Permissions"),
      )
      expect(output(frames)).toContain("Mode    Manual")
      expect(output(frames)).toContain("Allow   read, glob")
      expect(output(frames)).toContain("Ask     write, bash")
      expect(output(frames)).toContain("Deny    rm")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("lists skills with /skills", async () => {
    await mkdir(path.join(home, ".opencontinue", "skills", "checks"), {
      recursive: true,
    })
    await writeFile(
      path.join(home, ".opencontinue", "skills", "checks", "SKILL.md"),
      "---\nname: checks\ndescription: Use when running checks.\n---\n\nRun checks.",
    )
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)
    try {
      await ready(lastFrame)
      stdin.write("/skills")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /skills"))
      stdin.write("\r")
      await vi.waitFor(
        () => expect(output(frames)).toContain("checks — Use when running checks."),
        { timeout: 5000 },
      )
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("asks a structured question and sends the answer", async () => {
    const { server, url } = await fakeQuestionProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)
    try {
      await ready(lastFrame)
      stdin.write("set it up")
      await vi.waitFor(() => expect(lastFrame()).toContain("> set it up"))
      stdin.write("\r")

      await vi.waitFor(
        () => expect(output(frames)).toContain("Which package manager should I use?"),
        { timeout: 5000 },
      )
      expect(output(frames)).toContain("1. npm")
      expect(output(frames)).toContain("2. pnpm")

      // Number keys answer a single-choice question and submit it.
      stdin.write("2")
      await vi.waitFor(
        () => expect(output(frames)).toContain("using pnpm"),
        { timeout: 5000 },
      )
      await vi.waitFor(() =>
        expect(lastFrame() ?? "").toContain("Type a message…"),
      )
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("restores the last prompt with /undo", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)
    try {
      await ready(lastFrame)
      stdin.write("hello")
      await vi.waitFor(() => expect(lastFrame()).toContain("> hello"))
      stdin.write("\r")
      await vi.waitFor(
        () => expect(output(frames)).toContain("hello from tui"),
        { timeout: 5000 },
      )
      await vi.waitFor(
        () => expect(output(frames)).toContain("Worked for"),
        { timeout: 5000 },
      )

      stdin.write("/undo")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /undo"))
      stdin.write("\r")
      await vi.waitFor(
        () => expect(output(frames)).toContain("Reverted to your last prompt"),
        { timeout: 5000 },
      )
      expect(lastFrame()).toContain("> hello")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("compacts the conversation with /compact", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      stdin.write("hello")
      await vi.waitFor(() => expect(lastFrame()).toContain("> hello"))
      stdin.write("\r")
      await vi.waitFor(
        () => expect(output(frames)).toContain("hello from tui"),
        { timeout: 5000 },
      )
      await vi.waitFor(
        () => expect(output(frames)).toContain("Worked for"),
        { timeout: 5000 },
      )

      stdin.write("/compact")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /compact"))
      stdin.write("\r")
      await vi.waitFor(
        () => expect(output(frames)).toContain("Compacted through event"),
        { timeout: 5000 },
      )
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("labels an interrupted run separately from failure", async () => {
    const { server, url } = await fakeBlockingProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("block")
      await vi.waitFor(() => expect(lastFrame()).toContain("> block"))
      stdin.write("\r")

      await vi.waitFor(() =>
        expect(lastFrame()).toContain("Continuing…"),
      )
      stdin.write("\u001b")

      await vi.waitFor(() => expect(output(frames)).toContain("Interrupted"), {
        timeout: 5000,
      })
      expect(output(frames)).not.toContain("Failed")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("runs the fullscreen renderer and switches back with /tui", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ fullscreen: true }} />,
    )

    try {
      await ready(lastFrame)
      expect(lastFrame()).toContain("◈ OpenContinue")
      expect(lastFrame()).toContain("Type a message…")

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("hi")
      await vi.waitFor(() => expect(lastFrame()).toContain("> hi"))
      stdin.write("\r")
      await vi.waitFor(() => expect(output(frames)).toContain("hello from tui"), {
        timeout: 5000,
      })

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("/tui default")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /tui default"))
      stdin.write("\r")
      await vi.waitFor(() =>
        expect(output(frames)).toContain("Inline renderer enabled."),
      )
      await vi.waitFor(() => expect(lastFrame()).toContain("hello from tui"))

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("/tui fullscreen")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /tui fullscreen"))
      stdin.write("\r")
      await vi.waitFor(() =>
        expect(output(frames)).toContain("Fullscreen renderer enabled"),
      )
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 25000)

  it("scrolls the fullscreen transcript with PgUp and PgDn", async () => {
    const { server, url } = await fakeLineProvider(30)
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ fullscreen: true }} />,
    )

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("stream")
      await vi.waitFor(() => expect(lastFrame()).toContain("> stream"))
      stdin.write("\r")

      await vi.waitFor(() => expect(output(frames)).toContain("line 29"), {
        timeout: 5000,
      })
      await vi.waitFor(() => expect(output(frames)).toContain("Worked for"), {
        timeout: 5000,
      })
      expect(lastFrame()).toContain("line 29")

      stdin.write("\u001b[5~")
      await vi.waitFor(() => expect(lastFrame()).not.toContain("line 29"))
      expect(lastFrame()).toMatch(/line [0-9]+/)

      stdin.write("\u001b[6~")
      await vi.waitFor(() => expect(lastFrame()).toContain("line 29"))
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 25000)

  it("does not label a long model wait as failed", async () => {
    const { server, url } = await fakeSlowProvider(2_000)
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })
    process.env.OPENCONTINUE_DELAYED_MS = "80"
    process.env.OPENCONTINUE_STALLED_MS = "150"

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("wait")
      await vi.waitFor(() => expect(lastFrame()).toContain("> wait"))
      stdin.write("\r")

      await vi.waitFor(
        () =>
          expect(lastFrame()).toContain(
            "Still waiting — no recent activity",
          ),
        { timeout: 5000 },
      )
      expect(output(frames)).not.toContain("Failed")

      await vi.waitFor(() => expect(output(frames)).toContain("slow done"), {
        timeout: 5000,
      })
      await vi.waitFor(() => expect(output(frames)).toContain("Worked for"), {
        timeout: 5000,
      })
      expect(output(frames)).not.toContain("Failed")
    } finally {
      delete process.env.OPENCONTINUE_DELAYED_MS
      delete process.env.OPENCONTINUE_STALLED_MS
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("forks the conversation from a checkpoint with /rewind", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("hi")
      await vi.waitFor(() => expect(lastFrame()).toContain("> hi"))
      stdin.write("\r")
      await vi.waitFor(() => expect(output(frames)).toContain("hello from tui"), {
        timeout: 5000,
      })
      await vi.waitFor(() => expect(output(frames)).toContain("Checkpoint saved"))

      stdin.write("/rewind")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /rewind"))
      stdin.write("\r")
      await vi.waitFor(() =>
        expect(lastFrame()).toContain("Fork from a checkpoint"),
      )
      stdin.write("\r")

      await vi.waitFor(() =>
        expect(output(frames)).toContain("Forked session"),
      )
      expect(output(frames)).toContain("working tree unchanged")
      await vi.waitFor(() => expect(lastFrame()).toContain("hello from tui"))
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 25000)

  it("shows working tree changes with /diff", async () => {
    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: home, stdio: "ignore" })
    git(["init"])
    await writeFile(path.join(home, "note.txt"), "old\n")
    git(["add", "note.txt"])
    git([
      "-c",
      "user.email=test@example.com",
      "-c",
      "user.name=Test",
      "commit",
      "-m",
      "init",
    ])
    await writeFile(path.join(home, "note.txt"), "new\n")

    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("/diff")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /diff"))
      stdin.write("\r")

      await vi.waitFor(() => expect(output(frames)).toContain("◆ Diff"), {
        timeout: 5000,
      })
      expect(lastFrame()).toContain("M note.txt")
      expect(lastFrame()).toContain("+1")
      expect(lastFrame()).toContain("-1")
      expect(lastFrame()).toContain("-old")
      expect(lastFrame()).toContain("+new")

      stdin.write("\u001b")
      await vi.waitFor(() => expect(lastFrame()).not.toContain("◆ Diff"))
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("cycles and persists reasoning effort when supported", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const first = render(<App options={{}} />)
    try {
      await ready(first.lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(first.lastFrame()).not.toContain("Reasoning effort:")

      for (const expected of ["Low", "Medium", "High", "Auto", "Low"]) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        first.stdin.write("/reasoning")
        await vi.waitFor(() => expect(first.lastFrame()).toContain("> /reasoning"))
        first.stdin.write("\r")
        await vi.waitFor(() =>
          expect(first.lastFrame()).toContain(`Reasoning effort: ${expected}`),
        )
      }
    } finally {
      first.unmount()
    }

    const second = render(<App options={{}} />)
    try {
      await ready(second.lastFrame)
      await vi.waitFor(() =>
        expect(second.lastFrame()).toContain(
          "gpt-6.2 with low effort · OpenAI (GPT)",
        ),
      )
    } finally {
      second.unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 25000)

  it("commits streamed lines to scrollback instead of hiding them", async () => {
    const { server, url } = await fakeLineProvider(30)
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ readonly: true }} />,
    )

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("stream")
      await vi.waitFor(() => expect(lastFrame()).toContain("> stream"))
      stdin.write("\r")

      await vi.waitFor(() => expect(lastFrame()).toContain("⏺ line 0"), {
        timeout: 5000,
      })
      expect(output(frames)).not.toContain("Worked for")
      expect(lastFrame()).not.toContain("⏺ line 1")

      await vi.waitFor(() => expect(output(frames)).toContain("line 29"), {
        timeout: 5000,
      })
      await vi.waitFor(() => expect(output(frames)).toContain("Worked for"), {
        timeout: 5000,
      })
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("cycles Plan, Manual, and Auto and shows the active mode", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)

    try {
      await ready(lastFrame)
      expect(lastFrame()).toContain("▸▸ manual mode")

      for (const expected of ["▸▸ auto mode on", "▸▸ plan mode", "▸▸ manual mode"]) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        stdin.write("/mode")
        await vi.waitFor(() => expect(lastFrame()).toContain("> /mode"))
        stdin.write("\r")
        await vi.waitFor(() => expect(lastFrame()).toContain(expected))
      }

      stdin.write("?")
      await vi.waitFor(() => expect(output(frames)).toContain("show commands"))
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("switches and persists the theme", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(<App options={{}} />)
    try {
      await ready(lastFrame)
      stdin.write("/theme light")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /theme light"))
      stdin.write("\r")
      await vi.waitFor(() => expect(output(frames)).toContain("Theme: light."))

      stdin.write("/status")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /status"))
      stdin.write("\r")
      await vi.waitFor(() => expect(output(frames)).toContain("theme: light"))

      stdin.write("/theme dark")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /theme dark"))
      stdin.write("\r")
      await vi.waitFor(() => expect(output(frames)).toContain("Theme: dark."))
      expect(loadProviderConfig().theme).toBe("dark")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("searches input history with ctrl+r", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ readonly: true }} />,
    )

    try {
      await ready(lastFrame)

      for (const [index, text] of ["alpha", "beta"].entries()) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        stdin.write(text)
        await vi.waitFor(() => expect(lastFrame()).toContain(`> ${text}`))
        stdin.write("\r")
        await vi.waitFor(() => {
          const count = output(frames).match(/hello from tui/g)?.length ?? 0
          expect(count).toBeGreaterThanOrEqual(index + 1)
        }, { timeout: 5000 })
      }

      await vi.waitFor(() => {
        const count = output(frames).match(/Worked for/g)?.length ?? 0
        expect(count).toBeGreaterThanOrEqual(2)
      })

      stdin.write("\u0012")
      await vi.waitFor(() => expect(lastFrame()).toContain("History"))
      expect(lastFrame()).toContain("beta")

      stdin.write("bet")
      await vi.waitFor(() => expect(lastFrame()).toContain("History · /bet/"))
      stdin.write("\r")
      await vi.waitFor(() => expect(lastFrame()).not.toContain("History · /bet/"))

      stdin.write("!")
      await vi.waitFor(() => expect(lastFrame()).toContain("> beta!"))
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("runs the provider -> model -> chat loop", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ readonly: true }} />,
    )

    try {
      await ready(lastFrame)
      expect(output(frames)).toContain("◈ OpenContinue")
      expect(output(frames)).toContain("v0.0.1")
      expect(output(frames)).toContain("gpt-6.2 · OpenAI (GPT)")
      expect(output(frames)).toContain(path.basename(home))
      expect(output(frames)).not.toContain("Model")
      expect(lastFrame()).toContain("▸▸ plan mode")

      stdin.write("hi")
      await vi.waitFor(() => {
        expect(lastFrame()).toContain("> hi")
      })

      stdin.write("\r")
      await vi.waitFor(
        () => {
          expect(output(frames)).toContain("hello from tui")
        },
        { timeout: 5000 },
      )

      const frame = lastFrame() ?? ""
      expect(frame).toContain("Type a message…")
      expect(frame).toContain("▸▸ plan mode")
      expect(frame.split("\n").length).toBeLessThanOrEqual(24)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("/help")
      await vi.waitFor(() => {
        expect(lastFrame()).toContain("> /help")
      })
      stdin.write("\r")
      await vi.waitFor(() => {
        expect(output(frames)).toContain("show commands")
      })
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("opens the expanded transcript with ctrl+o", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ readonly: true }} />,
    )

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("hello")
      await vi.waitFor(() => expect(lastFrame()).toContain("> hello"))
      stdin.write("\r")
      await vi.waitFor(() => expect(output(frames)).toContain("hello from tui"), {
        timeout: 5000,
      })

      stdin.write("\u000f")
      await vi.waitFor(() => expect(lastFrame()).toContain("Transcript ·"))
      stdin.write("\u000f")
      await vi.waitFor(() => expect(lastFrame()).not.toContain("Transcript ·"))
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)

  it("runs against a remote server with --url", async () => {
    const store = createSessionStore({ workspace: home })
    const running = startServer({
      store,
      provider: new EchoProvider(),
      port: 0,
      workspace: home,
      permissionMode: "plan",
    })
    const server = running.server as unknown as http.Server
    if (!server.listening) await once(server, "listening")
    const address = server.address() as AddressInfo

    const { stdin, lastFrame, frames, unmount } = render(
      <App
        options={{
          url: `http://127.0.0.1:${address.port}`,
          token: running.token,
        }}
      />,
    )

    try {
      await ready(lastFrame)

      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("hello")
      await vi.waitFor(() => expect(lastFrame()).toContain("> hello"))
      stdin.write("\r")
      await vi.waitFor(() => expect(output(frames)).toContain("Echo: hello"), {
        timeout: 5000,
      })

      stdin.write("/model")
      await vi.waitFor(() => expect(lastFrame()).toContain("> /model"))
      stdin.write("\r")
      await vi.waitFor(
        () => expect(output(frames)).toContain("Usage: /model provider/model"),
        { timeout: 5000 },
      )

      stdin.write("/model echo/echo")
      await vi.waitFor(() =>
        expect(lastFrame()).toContain("> /model echo/echo"),
      )
      stdin.write("\r")
      await vi.waitFor(
        () => expect(output(frames)).toContain("Model: echo/echo"),
        { timeout: 5000 },
      )
    } finally {
      unmount()
      await closeServer(running.server)
      store.close()
    }
  }, 20000)

  it("loads @file completion from the remote workspace", async () => {
    const remote = await mkdtemp(path.join(os.tmpdir(), "opencontinue-remote-"))
    await writeFile(path.join(remote, "remote-note.ts"), "export {}\n")

    const store = createSessionStore({ workspace: remote })
    const running = startServer({
      store,
      provider: new EchoProvider(),
      port: 0,
      workspace: remote,
      permissionMode: "plan",
    })
    const server = running.server as unknown as http.Server
    if (!server.listening) await once(server, "listening")
    const address = server.address() as AddressInfo

    const { stdin, lastFrame, unmount } = render(
      <App
        options={{
          url: `http://127.0.0.1:${address.port}`,
          token: running.token,
        }}
      />,
    )

    try {
      await ready(lastFrame)
      await new Promise((resolve) => setTimeout(resolve, 0))
      stdin.write("look @remote")
      await vi.waitFor(
        () => expect(lastFrame()).toContain("+ remote-note.ts"),
        { timeout: 5000 },
      )
    } finally {
      unmount()
      await closeServer(running.server)
      store.close()
      await rm(remote, { recursive: true, force: true })
    }
  }, 20000)

  it("does not garble repeated help output", async () => {
    const { server, url } = await fakeProvider()
    saveProviderConfig({ provider: "openai", baseUrl: url, model: "gpt-6.2" })
    saveAuthConfig({ keys: { openai: "test" } })

    const { stdin, lastFrame, frames, unmount } = render(
      <App options={{ readonly: true }} />,
    )

    try {
      await ready(lastFrame)

      for (let index = 0; index < 5; index++) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        stdin.write("/help")
        await vi.waitFor(() => expect(lastFrame()).toContain("> /help"))
        stdin.write("\r")
        await vi.waitFor(() => {
          const count = output(frames).match(/show commands/g)?.length ?? 0
          expect(count).toBeGreaterThanOrEqual(index + 1)
        })
      }

      const frame = lastFrame() ?? ""
      expect(frame).toContain("Type a message…")
      expect(output(frames)).not.toContain("/help/help")
      expect(output(frames)).not.toContain("> /help/help")
    } finally {
      unmount()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20000)
})
