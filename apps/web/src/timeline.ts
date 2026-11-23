import type { SessionEvent } from "@opencontinue/protocol"

export type WebToolItem = {
  kind: "tool"
  id: string
  name: string
  input: unknown
  status: "running" | "done" | "failed"
  output?: string
  error?: string
  diff?: string
  exitCode?: number | null
  timedOut?: boolean
}

export type WebItem =
  | { kind: "user"; id: string; text: string }
  | { kind: "assistant"; id: string; runId: string; text: string }
  | WebToolItem
  | { kind: "notice"; id: string; text: string; tone: "info" | "error" | "warning" }
  | { kind: "usage"; id: string; totalTokens: number }

function toolId(callId: string): string {
  return `tool:${callId}`
}

export function reduceWebTimeline(
  items: WebItem[],
  event: SessionEvent,
): WebItem[] {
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

  if (event.type === "tool.started") {
    if (event.name === "todo") return items
    return [
      ...items,
      {
        kind: "tool",
        id: toolId(event.callId),
        name: event.name,
        input: event.input,
        status: "running",
      },
    ]
  }

  if (event.type === "tool.completed") {
    return items.map((item) =>
      item.kind === "tool" && item.id === toolId(event.callId)
        ? {
            ...item,
            status: event.failed ? "failed" : "done",
            output: event.output,
            diff: event.diff,
            exitCode: event.exitCode,
            timedOut: event.timedOut,
          }
        : item,
    )
  }

  if (event.type === "tool.failed") {
    return items.map((item) =>
      item.kind === "tool" && item.id === toolId(event.callId)
        ? { ...item, status: "failed", error: event.error }
        : item,
    )
  }

  if (event.type === "permission.requested") {
    return [
      ...items,
      {
        kind: "notice",
        id: `permission:${event.requestId}`,
        tone: "warning",
        text: `Permission required: ${event.tool}${event.detail ? ` · ${event.detail}` : ""} — approve it in the TUI.`,
      },
    ]
  }

  if (event.type === "permission.resolved") {
    return [
      ...items,
      {
        kind: "notice",
        id: `permission-resolved:${event.seq}`,
        tone: "info",
        text: `Permission ${event.approved ? "approved" : "denied"}.`,
      },
    ]
  }

  if (event.type === "run.failed") {
    return [
      ...items,
      {
        kind: "notice",
        id: `run:${event.runId}:${event.seq}`,
        tone: "error",
        text: `${event.interrupted ? "Run interrupted" : "Run failed"}: ${event.error}`,
      },
    ]
  }

  if (event.type === "usage") {
    return [
      ...items,
      {
        kind: "usage",
        id: `usage:${event.seq}`,
        totalTokens:
          event.totalTokens ??
          (event.inputTokens ?? 0) + (event.outputTokens ?? 0),
      },
    ]
  }

  return items
}

export function webTimeline(events: SessionEvent[]): WebItem[] {
  return events.reduce(reduceWebTimeline, [] as WebItem[])
}

export function toolArgument(item: WebToolItem): string {
  const input =
    typeof item.input === "object" && item.input !== null
      ? (item.input as Record<string, unknown>)
      : {}
  const text = (key: string): string | undefined =>
    typeof input[key] === "string" ? (input[key] as string) : undefined

  const value =
    item.name === "bash"
      ? text("command")
      : ["read", "write", "edit"].includes(item.name)
        ? text("path")
        : item.name === "grep" || item.name === "glob"
          ? text("pattern")
          : JSON.stringify(item.input)

  return (value ?? "").trim()
}

export function toolDisplayName(name: string): string {
  if (name === "edit") return "Update"
  return name.length > 0 ? name.charAt(0).toUpperCase() + name.slice(1) : name
}
