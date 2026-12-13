import type { SessionEvent } from "@opencontinue/protocol"
import { describe, expect, it } from "vitest"

import { aggregateStats, formatStats } from "./stats.js"

function at(offsetMs: number, base = "2026-01-01T00:00:00.000Z"): string {
  return new Date(Date.parse(base) + offsetMs).toISOString()
}

const sessionOne: SessionEvent[] = [
  { type: "session.created", sessionId: "s1", seq: 0, at: at(0), title: "first" },
  { type: "message.user", sessionId: "s1", seq: 1, at: at(0), text: "hi" },
  {
    type: "run.started",
    sessionId: "s1",
    seq: 2,
    at: at(1_000),
    runId: "r1",
    agent: "build",
    model: "m1",
  },
  {
    type: "tool.started",
    sessionId: "s1",
    seq: 3,
    at: at(2_000),
    runId: "r1",
    callId: "c1",
    name: "bash",
    input: {},
  },
  {
    type: "tool.completed",
    sessionId: "s1",
    seq: 4,
    at: at(3_000),
    runId: "r1",
    callId: "c1",
    output: "ok",
  },
  {
    type: "usage",
    sessionId: "s1",
    seq: 5,
    at: at(3_000),
    runId: "r1",
    inputTokens: 100,
    outputTokens: 20,
    totalTokens: 120,
  },
  { type: "run.completed", sessionId: "s1", seq: 6, at: at(11_000), runId: "r1" },
]

const sessionTwo: SessionEvent[] = [
  {
    type: "session.created",
    sessionId: "s2",
    seq: 0,
    at: at(0, "2026-02-01T00:00:00.000Z"),
    title: "second",
  },
  {
    type: "message.user",
    sessionId: "s2",
    seq: 1,
    at: at(0, "2026-02-01T00:00:00.000Z"),
    text: "again",
  },
  {
    type: "run.started",
    sessionId: "s2",
    seq: 2,
    at: at(0, "2026-02-01T00:00:00.000Z"),
    runId: "r2",
    agent: "plan",
  },
  {
    type: "tool.started",
    sessionId: "s2",
    seq: 3,
    at: at(1_000, "2026-02-01T00:00:00.000Z"),
    runId: "r2",
    callId: "c2",
    name: "read",
    input: {},
  },
  {
    type: "tool.failed",
    sessionId: "s2",
    seq: 4,
    at: at(2_000, "2026-02-01T00:00:00.000Z"),
    runId: "r2",
    callId: "c2",
    error: "nope",
  },
  {
    type: "usage",
    sessionId: "s2",
    seq: 5,
    at: at(2_000, "2026-02-01T00:00:00.000Z"),
    runId: "r2",
    inputTokens: 50,
    outputTokens: 10,
    totalTokens: 60,
  },
  {
    type: "run.failed",
    sessionId: "s2",
    seq: 6,
    at: at(5_000, "2026-02-01T00:00:00.000Z"),
    runId: "r2",
    error: "boom",
  },
]

describe("stats", () => {
  it("aggregates sessions, tokens, runs, and tools", () => {
    const stats = aggregateStats([sessionOne, sessionTwo])
    expect(stats).toMatchObject({
      sessions: 2,
      prompts: 2,
      runs: 2,
      runFailures: 1,
      toolCalls: 2,
      toolFailures: 1,
      inputTokens: 150,
      outputTokens: 30,
      totalTokens: 180,
      averageRunMs: 7_500,
    })
    expect(stats.byModel).toEqual({
      m1: { runs: 1, tokens: 120 },
      unknown: { runs: 1, tokens: 60 },
    })
    expect(stats.byAgent).toEqual({
      build: { runs: 1, tokens: 120 },
      plan: { runs: 1, tokens: 60 },
    })
    expect(stats.tools).toEqual({
      bash: { calls: 1, failures: 0 },
      read: { calls: 1, failures: 1 },
    })
  })

  it("filters by time", () => {
    const stats = aggregateStats([sessionOne, sessionTwo], {
      since: Date.parse("2026-01-15T00:00:00.000Z"),
    })
    expect(stats.sessions).toBe(1)
    expect(stats.prompts).toBe(1)
    expect(stats.totalTokens).toBe(60)
  })

  it("formats a readable summary", () => {
    const text = formatStats(aggregateStats([sessionOne, sessionTwo]), {
      models: true,
      tools: true,
    })
    expect(text).toContain("Sessions  2")
    expect(text).toContain("Tools     2 calls · 50% success · 1 failed")
    expect(text).toContain("m1")
    expect(text).toContain("bash")
    expect(formatStats(aggregateStats([]))).toBe("No sessions yet.")
  })
})
