import type { SessionEvent } from "@opencontinue/protocol"

export type StatsBucket = {
  runs: number
  tokens: number
}

export type ToolStats = {
  calls: number
  failures: number
}

export type SessionStats = {
  sessions: number
  prompts: number
  runs: number
  runFailures: number
  toolCalls: number
  toolFailures: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  averageRunMs?: number
  firstAt?: string
  lastAt?: string
  byModel: Record<string, StatsBucket>
  byAgent: Record<string, StatsBucket>
  tools: Record<string, ToolStats>
}

export type AggregateOptions = {
  /** Only count events at or after this epoch-millisecond timestamp. */
  since?: number
}

function bucket(
  buckets: Record<string, StatsBucket>,
  key: string,
): StatsBucket {
  buckets[key] ??= { runs: 0, tokens: 0 }
  return buckets[key]!
}

function toolBucket(
  tools: Record<string, ToolStats>,
  name: string,
): ToolStats {
  tools[name] ??= { calls: 0, failures: 0 }
  return tools[name]!
}

/**
 * Aggregate durable session events into usage statistics. Tokens are provider
 * usage totals summed per call; run durations come from the event timestamps.
 */
export function aggregateStats(
  sessions: Iterable<readonly SessionEvent[]>,
  options: AggregateOptions = {},
): SessionStats {
  const since = options.since
  const stats: SessionStats = {
    sessions: 0,
    prompts: 0,
    runs: 0,
    runFailures: 0,
    toolCalls: 0,
    toolFailures: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    byModel: {},
    byAgent: {},
    tools: {},
  }
  let durationSum = 0
  let durationCount = 0

  for (const events of sessions) {
    const visible = events.filter((event) => {
      if (since === undefined) return true
      const at = Date.parse(event.at)
      return Number.isFinite(at) && at >= since
    })
    if (visible.length === 0) continue
    stats.sessions++

    const runModel = new Map<string, string>()
    const runAgent = new Map<string, string>()
    const runStart = new Map<string, number>()
    const runTokens = new Map<string, number>()
    const callNames = new Map<string, string>()

    for (const event of visible) {
      const at = Date.parse(event.at)
      if (Number.isFinite(at)) {
        if (stats.firstAt === undefined || event.at < stats.firstAt) {
          stats.firstAt = event.at
        }
        if (stats.lastAt === undefined || event.at > stats.lastAt) {
          stats.lastAt = event.at
        }
      }

      if (event.type === "message.user") {
        stats.prompts++
      } else if (event.type === "run.started") {
        stats.runs++
        if (Number.isFinite(at)) runStart.set(event.runId, at)
        const model = event.model ?? "unknown"
        const agent = event.agent ?? "unknown"
        runModel.set(event.runId, model)
        runAgent.set(event.runId, agent)
        bucket(stats.byModel, model).runs++
        bucket(stats.byAgent, agent).runs++
      } else if (event.type === "run.failed") {
        stats.runFailures++
        if (Number.isFinite(at)) {
          const started = runStart.get(event.runId)
          if (started !== undefined && at >= started) {
            durationSum += at - started
            durationCount++
          }
        }
      } else if (event.type === "run.completed") {
        if (Number.isFinite(at)) {
          const started = runStart.get(event.runId)
          if (started !== undefined && at >= started) {
            durationSum += at - started
            durationCount++
          }
        }
      } else if (event.type === "usage") {
        const input = event.inputTokens ?? 0
        const output = event.outputTokens ?? 0
        const total = event.totalTokens ?? input + output
        stats.inputTokens += input
        stats.outputTokens += output
        stats.totalTokens += total
        runTokens.set(event.runId, (runTokens.get(event.runId) ?? 0) + total)
      } else if (event.type === "tool.started") {
        stats.toolCalls++
        callNames.set(event.callId, event.name)
        toolBucket(stats.tools, event.name).calls++
      } else if (event.type === "tool.failed") {
        stats.toolFailures++
        toolBucket(
          stats.tools,
          callNames.get(event.callId) ?? "unknown",
        ).failures++
      } else if (event.type === "tool.completed" && event.failed) {
        stats.toolFailures++
        toolBucket(
          stats.tools,
          callNames.get(event.callId) ?? "unknown",
        ).failures++
      }
    }

    for (const [runId, tokens] of runTokens) {
      const model = runModel.get(runId) ?? "unknown"
      const agent = runAgent.get(runId) ?? "unknown"
      bucket(stats.byModel, model).tokens += tokens
      bucket(stats.byAgent, agent).tokens += tokens
    }
  }

  if (durationCount > 0) {
    stats.averageRunMs = Math.round(durationSum / durationCount)
  }
  return stats
}

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

function duration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1_000)
  return `${minutes}m ${seconds}s`
}

function rows(
  buckets: Record<string, { runs: number; tokens: number }>,
): string[] {
  return Object.entries(buckets)
    .sort((left, right) => right[1].tokens - left[1].tokens)
    .map(
      ([key, value]) =>
        `  ${key.padEnd(28)} runs ${String(value.runs).padStart(4)}  tokens ${compact(value.tokens)}`,
    )
}

export function formatStats(
  stats: SessionStats,
  options: { models?: boolean; tools?: boolean } = {},
): string {
  if (stats.sessions === 0) return "No sessions yet."
  const success =
    stats.toolCalls === 0
      ? 100
      : Math.round(
          ((stats.toolCalls - stats.toolFailures) / stats.toolCalls) * 100,
        )
  const lines = [
    `Sessions  ${stats.sessions}`,
    `Prompts   ${stats.prompts}`,
    `Runs      ${stats.runs}${stats.runFailures > 0 ? ` (${stats.runFailures} failed)` : ""}`,
    `Tools     ${stats.toolCalls} calls · ${success}% success${
      stats.toolFailures > 0 ? ` · ${stats.toolFailures} failed` : ""
    }`,
    `Tokens    ${compact(stats.totalTokens)} total · in ${compact(stats.inputTokens)} · out ${compact(stats.outputTokens)}`,
  ]
  if (stats.averageRunMs !== undefined) {
    lines.push(`Avg run   ${duration(stats.averageRunMs)}`)
  }
  if (stats.firstAt && stats.lastAt) {
    lines.push(`Range     ${stats.firstAt.slice(0, 10)} → ${stats.lastAt.slice(0, 10)}`)
  }

  if (options.models) {
    const modelRows = rows(stats.byModel)
    if (modelRows.length > 0) lines.push("", "By model", ...modelRows)
    const agentRows = rows(stats.byAgent)
    if (agentRows.length > 0) lines.push("", "By agent", ...agentRows)
  }

  if (options.tools) {
    const toolRows = Object.entries(stats.tools)
      .sort((left, right) => right[1].calls - left[1].calls)
      .map(
        ([name, value]) =>
          `  ${name.padEnd(24)} ${String(value.calls).padStart(4)} calls${
            value.failures > 0 ? ` · ${value.failures} failed` : ""
          }`,
      )
    if (toolRows.length > 0) lines.push("", "Tools", ...toolRows)
  }

  return lines.join("\n")
}
