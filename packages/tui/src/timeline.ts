import type { AuthorizationReason, SessionEvent } from "@opencontinue/protocol"

export type UserTimelineItem = {
  kind: "user"
  id: string
  text: string
}

export type AssistantTimelineItem = {
  kind: "assistant"
  id: string
  runId: string
  text: string
  /** Render as a continuation of the previous assistant block (no dot/margin). */
  continuation?: boolean
}

export type ThinkingTimelineItem = {
  kind: "thinking"
  id: string
  runId: string
  step: number
  text: string
  /** Measured only once the thought block completes. */
  durationMs?: number
  status: "running" | "done"
}

export type ToolTimelineItem = {
  kind: "tool"
  id: string
  runId: string
  name: string
  input: unknown
  status: "running" | "done" | "failed"
  /** ISO timestamp of tool.started, used for real activity timing. */
  startedAt?: string
  output?: string
  error?: string
  diff?: string
  /** Non-zero shell exit or timeout; the tool ran, so output stays available. */
  exitCode?: number | null
  timedOut?: boolean
  /** Why the broker allowed the tool without prompting. */
  authorization?: AuthorizationReason
}

export type UsageTimelineItem = {
  kind: "usage"
  id: string
  runId?: string
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

export type SystemTimelineItem = {
  kind: "system"
  id: string
  text: string
}

export type MetaTimelineItem = {
  kind: "meta"
  id: string
  text: string
}

export type BannerTimelineItem = {
  kind: "banner"
  id: string
  version: string
  model: string
  provider: string
  /** Non-default reasoning effort captured when the session starts. */
  effort?: string
  workspace: string
}

export type TimelineItem =
  | UserTimelineItem
  | AssistantTimelineItem
  | ThinkingTimelineItem
  | ToolTimelineItem
  | UsageTimelineItem
  | SystemTimelineItem
  | MetaTimelineItem
  | BannerTimelineItem

export function reduceTimeline(items: TimelineItem[], event: SessionEvent): TimelineItem[] {
  if (event.type === "message.user") {
    return [...items, { kind: "user", id: `user:${event.seq}`, text: event.text }]
  }

  if (event.type === "run.started") {
    return [
      ...items,
      {
        kind: "assistant",
        id: `assistant:${event.runId}:${event.seq}`,
        runId: event.runId,
        text: "",
      },
    ]
  }

  if (event.type === "message.assistant.delta") {
    const last = items.at(-1)
    if (last?.kind === "assistant" && last.runId === event.runId) {
      return [...items.slice(0, -1), { ...last, text: last.text + event.text }]
    }
    return [
      ...items,
      {
        kind: "assistant",
        id: `assistant:${event.runId}:${event.seq}`,
        runId: event.runId,
        text: event.text,
      },
    ]
  }

  if (event.type === "thinking.started") {
    const id = `thinking:${event.runId}:${event.step}`
    if (items.some((item) => item.kind === "thinking" && item.id === id)) {
      return items
    }
    return [
      ...items,
      {
        kind: "thinking",
        id,
        runId: event.runId,
        step: event.step,
        text: "",
        status: "running",
      },
    ]
  }

  if (event.type === "thinking.completed") {
    const id = `thinking:${event.runId}:${event.step}`
    const exists = items.some((item) => item.kind === "thinking" && item.id === id)
    const item: ThinkingTimelineItem = {
      kind: "thinking",
      id,
      runId: event.runId,
      step: event.step,
      text: event.text,
      durationMs: event.durationMs,
      status: "done",
    }
    return exists
      ? items.map((current) =>
          current.kind === "thinking" && current.id === id ? item : current,
        )
      : [...items, item]
  }

  if (event.type === "tool.started") {
    return [
      ...items,
      {
        kind: "tool",
        id: `tool:${event.callId}`,
        runId: event.runId,
        name: event.name,
        input: event.input,
        status: "running",
        startedAt: event.at,
      },
    ]
  }

  if (event.type === "tool.completed") {
    return items.map((item) =>
      item.kind === "tool" && item.id === `tool:${event.callId}`
        ? {
            ...item,
            status: event.failed ? "failed" : "done",
            output: event.output,
            diff: event.diff,
            exitCode: event.exitCode,
            timedOut: event.timedOut,
            authorization: event.authorization,
          }
        : item,
    )
  }

  if (event.type === "tool.failed") {
    return items.map((item) =>
      item.kind === "tool" && item.id === `tool:${event.callId}`
        ? { ...item, status: "failed", error: event.error }
        : item,
    )
  }

  if (event.type === "run.retrying") {
    const seconds = Math.max(1, Math.round(event.delayMs / 1_000))
    return [
      ...items,
      {
        kind: "meta",
        id: `retry:${event.runId}:${event.attempt}`,
        text: `⟳ Retrying in ${seconds}s (attempt ${event.attempt}): ${event.error}`,
      },
    ]
  }

  if (event.type === "run.failed") {
    const label = event.interrupted ? "Run interrupted" : "Run failed"
    return [
      ...items,
      {
        kind: "assistant",
        id: `assistant:${event.runId}:error:${event.seq}`,
        runId: event.runId,
        text: `${label}: ${event.error}`,
      },
    ]
  }

  if (event.type === "usage") {
    return [
      ...items,
      {
        kind: "usage",
        id: `usage:${event.seq}`,
        runId: event.runId,
        inputTokens: event.inputTokens ?? 0,
        outputTokens: event.outputTokens ?? 0,
        totalTokens: event.totalTokens ?? (event.inputTokens ?? 0) + (event.outputTokens ?? 0),
      },
    ]
  }

  return items
}

export function timelineFromEvents(events: SessionEvent[]): TimelineItem[] {
  return events.reduce(reduceTimeline, [] as TimelineItem[])
}

export function toolLabel(item: ToolTimelineItem): string {
  const input =
    typeof item.input === "object" && item.input !== null
      ? (item.input as Record<string, unknown>)
      : {}
  const path = typeof input.path === "string" ? input.path : undefined
  const command = typeof input.command === "string" ? input.command : undefined
  const pattern = typeof input.pattern === "string" ? input.pattern : undefined

  switch (item.name) {
    case "read":
      return `Read ${path ?? ""}`.trim()
    case "write":
      return `Write ${path ?? ""}`.trim()
    case "edit":
      return `Edit ${path ?? ""}`.trim()
    case "bash":
      return `Bash ${command ?? ""}`.trim()
    case "grep":
      return `Grep ${pattern ?? ""}`.trim()
    case "glob":
      return `Glob ${pattern ?? ""}`.trim()
    default:
      return item.name
  }
}
