import type { SessionEvent } from "@opencontinue/protocol"
import { describe, expect, it } from "vitest"

import { reduceWebTimeline, webTimeline, type WebItem } from "./timeline.js"

const base = { sessionId: "session", at: "2026-01-01T00:00:00.000Z" }

describe("web timeline", () => {
  it("interleaves user, assistant, and tool events", () => {
    const events: SessionEvent[] = [
      { ...base, seq: 1, type: "message.user", text: "run tests" },
      { ...base, seq: 2, type: "run.started", runId: "r1" },
      { ...base, seq: 3, type: "message.assistant.delta", runId: "r1", text: "Checking." },
      {
        ...base,
        seq: 4,
        type: "tool.started",
        runId: "r1",
        callId: "c1",
        name: "bash",
        input: { command: "npm test" },
      },
      {
        ...base,
        seq: 5,
        type: "tool.completed",
        runId: "r1",
        callId: "c1",
        output: "12 passed",
      },
      { ...base, seq: 6, type: "message.assistant.delta", runId: "r1", text: "All green." },
      { ...base, seq: 7, type: "run.completed", runId: "r1" },
    ]

    const items = webTimeline(events)
    expect(items.map((item) => item.kind)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ])
    expect(items[2]).toMatchObject({ status: "done", output: "12 passed" })
    expect(items[3]).toMatchObject({ text: "All green." })
  })

  it("marks failed tools and interrupted runs", () => {
    const events: SessionEvent[] = [
      { ...base, seq: 1, type: "run.started", runId: "r1" },
      {
        ...base,
        seq: 2,
        type: "tool.started",
        runId: "r1",
        callId: "c1",
        name: "bash",
        input: { command: "exit 1" },
      },
      {
        ...base,
        seq: 3,
        type: "tool.completed",
        runId: "r1",
        callId: "c1",
        output: "Exit code 1",
        failed: true,
        exitCode: 1,
      },
      {
        ...base,
        seq: 4,
        type: "run.failed",
        runId: "r1",
        error: "stopped",
        interrupted: true,
      },
    ]

    const items = webTimeline(events)
    expect(items.find((item) => item.kind === "tool")).toMatchObject({
      status: "failed",
      exitCode: 1,
    })
    expect(items.find((item) => item.kind === "notice")).toMatchObject({
      tone: "error",
      text: "Run interrupted: stopped",
    })
  })

  it("shows permission and usage notices", () => {
    let items: WebItem[] = []
    items = reduceWebTimeline(items, {
      ...base,
      seq: 1,
      type: "permission.requested",
      requestId: "p1",
      tool: "bash",
      capability: "execute",
      input: { command: "npm test" },
      detail: "npm test",
    })
    items = reduceWebTimeline(items, {
      ...base,
      seq: 2,
      type: "usage",
      runId: "r1",
      totalTokens: 15,
    })

    expect(items[0]).toMatchObject({ kind: "notice", tone: "warning" })
    expect(items[1]).toMatchObject({ kind: "usage", totalTokens: 15 })
  })
})
