import { describe, expect, it } from "vitest"

import type { TimelineItem } from "../timeline.js"
import { usageTotals } from "./usage.js"

const items: TimelineItem[] = [
  {
    kind: "usage",
    id: "usage:1",
    runId: "run-1",
    inputTokens: 100,
    outputTokens: 20,
    totalTokens: 120,
  },
  {
    kind: "usage",
    id: "usage:2",
    runId: "run-1",
    inputTokens: 150,
    outputTokens: 30,
    totalTokens: 180,
  },
  {
    kind: "usage",
    id: "usage:3",
    runId: "run-2",
    inputTokens: 80,
    outputTokens: 10,
    totalTokens: 90,
  },
]

describe("usage totals", () => {
  it("sums the whole session", () => {
    expect(usageTotals(items)).toEqual({
      input: 330,
      output: 60,
      total: 390,
      calls: 3,
    })
  })

  it("scopes to one run", () => {
    expect(usageTotals(items, "run-1")).toEqual({
      input: 250,
      output: 50,
      total: 300,
      calls: 2,
    })
    expect(usageTotals(items, "missing")).toEqual({
      input: 0,
      output: 0,
      total: 0,
      calls: 0,
    })
  })
})
