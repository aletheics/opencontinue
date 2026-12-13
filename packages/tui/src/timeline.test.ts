import type { SessionEvent } from "@opencontinue/protocol"
import { describe, expect, it } from "vitest"

import { timelineLines } from "./transcript/format/lines.js"
import { timelineFromEvents, toolLabel, type ToolTimelineItem } from "./timeline.js"

const base = { sessionId: "session", at: "2026-01-01T00:00:00.000Z" }

describe("timeline", () => {
  it("interleaves assistant text, tools, and later assistant text", () => {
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

    const timeline = timelineFromEvents(events)
    expect(timeline.map((item) => item.kind)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ])
    expect(timeline[2]).toMatchObject({ status: "done", output: "12 passed" })
    expect(timeline[3]).toMatchObject({ text: "All green." })
  })

  it("records a thought block before its tool calls", () => {
    const events: SessionEvent[] = [
      { ...base, seq: 1, type: "message.user", text: "fix it" },
      { ...base, seq: 2, type: "run.started", runId: "r1" },
      { ...base, seq: 3, type: "thinking.started", runId: "r1", step: 0 },
      {
        ...base,
        seq: 4,
        type: "thinking.completed",
        runId: "r1",
        step: 0,
        text: "Read the failing test first.",
        durationMs: 3000,
      },
      {
        ...base,
        seq: 5,
        type: "tool.started",
        runId: "r1",
        callId: "c1",
        name: "read",
        input: { path: "a.test.ts" },
      },
    ]

    const timeline = timelineFromEvents(events)
    expect(timeline.map((item) => item.kind)).toEqual([
      "user",
      "assistant",
      "thinking",
      "tool",
    ])
    expect(timeline.find((item) => item.kind === "thinking")).toMatchObject({
      status: "done",
      durationMs: 3000,
      text: "Read the failing test first.",
    })

    const collapsed = timelineLines(timeline, 80, false)
    expect(collapsed.some((line) => line.text.includes("Thought for 3s"))).toBe(
      true,
    )
    expect(
      collapsed.some((line) => line.text.includes("Read the failing test")),
    ).toBe(false)

    const expanded = timelineLines(timeline, 80, true)
    expect(
      expanded.some((line) => line.text.includes("Read the failing test first.")),
    ).toBe(true)
  })

  it("shows a retry notice", () => {
    const events: SessionEvent[] = [
      { ...base, seq: 1, type: "message.user", text: "go" },
      { ...base, seq: 2, type: "run.started", runId: "r1" },
      {
        ...base,
        seq: 3,
        type: "run.retrying",
        runId: "r1",
        attempt: 1,
        delayMs: 2000,
        error: "Provider request failed (429): rate limited",
      },
      { ...base, seq: 4, type: "run.completed", runId: "r1" },
    ]

    const timeline = timelineFromEvents(events)
    expect(timeline.find((item) => item.kind === "meta")?.text).toContain(
      "Retrying in 2s (attempt 1)",
    )
  })

  it("keeps tool diffs and token usage", () => {
    const events: SessionEvent[] = [
      { ...base, seq: 1, type: "run.started", runId: "r1" },
      {
        ...base,
        seq: 2,
        type: "tool.started",
        runId: "r1",
        callId: "c1",
        name: "edit",
        input: { path: "a.ts" },
      },
      {
        ...base,
        seq: 3,
        type: "tool.completed",
        runId: "r1",
        callId: "c1",
        output: "Replaced 1",
        diff: "+const a = 2",
      },
      {
        ...base,
        seq: 4,
        type: "usage",
        runId: "r1",
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
      },
    ]

    const timeline = timelineFromEvents(events)
    expect(timeline.find((item) => item.kind === "tool")).toMatchObject({
      diff: "+const a = 2",
    })
    expect(timeline.find((item) => item.kind === "usage")).toMatchObject({
      totalTokens: 15,
    })
  })

  it("marks a non-zero shell exit as a failed tool", () => {
    const events: SessionEvent[] = [
      { ...base, seq: 1, type: "run.started", runId: "r1" },
      {
        ...base,
        seq: 2,
        type: "tool.started",
        runId: "r1",
        callId: "c1",
        name: "bash",
        input: { command: "npm test" },
      },
      {
        ...base,
        seq: 3,
        type: "tool.completed",
        runId: "r1",
        callId: "c1",
        output: "1 failed\nExit code 1",
        failed: true,
        exitCode: 1,
        timedOut: false,
        authorization: "auto",
      },
    ]

    const item = timelineFromEvents(events).find(
      (entry): entry is ToolTimelineItem => entry.kind === "tool",
    )
    expect(item).toMatchObject({
      status: "failed",
      output: "1 failed\nExit code 1",
      exitCode: 1,
      timedOut: false,
      authorization: "auto",
    })
  })

  it("labels an interrupted run separately from a failure", () => {
    const events: SessionEvent[] = [
      { ...base, seq: 1, type: "run.started", runId: "r1" },
      {
        ...base,
        seq: 2,
        type: "run.failed",
        runId: "r1",
        error: "stopped by user",
        interrupted: true,
      },
    ]

    const item = timelineFromEvents(events).find(
      (entry) => entry.kind === "assistant" && entry.text.startsWith("Run"),
    )
    expect(item).toMatchObject({ text: "Run interrupted: stopped by user" })
  })

  it("labels common tools with their arguments", () => {
    const item: ToolTimelineItem = {
      kind: "tool",
      id: "tool:c1",
      runId: "r1",
      name: "bash",
      input: { command: "npm test" },
      status: "running",
    }
    expect(toolLabel(item)).toBe("Bash npm test")
  })
})
