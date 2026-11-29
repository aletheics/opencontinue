import type { TimelineItem } from "../timeline.js"

export type UsageTotals = {
  input: number
  output: number
  total: number
  calls: number
}

/**
 * Sum provider-reported usage. `runId` scopes the result to one run; omit it
 * for the whole session. A missing total falls back to input + output.
 */
export function usageTotals(
  items: readonly TimelineItem[],
  runId?: string | null,
): UsageTotals {
  let input = 0
  let output = 0
  let total = 0
  let calls = 0

  for (const item of items) {
    if (item.kind !== "usage") continue
    if (runId && item.runId !== runId) continue
    input += item.inputTokens
    output += item.outputTokens
    total += item.totalTokens
    calls++
  }

  return { input, output, total, calls }
}
