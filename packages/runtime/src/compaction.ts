import type { SessionStore } from "@opencontinue/core"
import type { ChatMessage, ChatProvider } from "@opencontinue/providers"

import { latestCompaction, projectHistory } from "./history.js"
import type { ProjectConfig } from "./project.js"

export const COMPACTION_PROMPT = [
  "Summarize this coding session for another agent that will continue the work.",
  "Keep the goal, decisions and their reasons, files changed with paths, commands and tests with results, open problems, and the next concrete steps.",
  "Be concise and concrete. Do not call tools. Write only the summary.",
].join(" ")

export type CompactSessionOptions = {
  store: SessionStore
  sessionId: string
  provider: ChatProvider
  signal?: AbortSignal
  /** Summarize only events through this sequence (a safe detached boundary). */
  atSeq?: number
}

export type CompactionResult = {
  summary: string
  uptoSeq: number
}

/**
 * Summarizes everything through the latest event and appends a durable
 * `compaction.completed` marker. Later runs replace the summarized events
 * with this summary. The transcript itself is never rewritten.
 */
export async function compactSession(
  options: CompactSessionOptions,
): Promise<CompactionResult> {
  const all = options.store.events(options.sessionId)
  const boundary = options.atSeq ?? all.at(-1)?.seq ?? 0
  const events = all.filter((event) => event.seq <= boundary)
  const history = projectHistory(events)
  if (!history.some((message) => message.role !== "system")) {
    throw new Error("Nothing to compact yet")
  }

  const messages: ChatMessage[] = [
    { role: "system", content: COMPACTION_PROMPT },
    ...history,
  ]

  let summary = ""
  for await (const event of options.provider.streamChat({
    model: options.provider.model,
    messages,
    tools: [],
    signal: options.signal,
  })) {
    if (event.type === "text") summary += event.text
  }
  summary = summary.trim()
  if (!summary) throw new Error("The provider returned an empty summary")

  const uptoSeq = boundary
  const previous = latestCompaction(events)
  const tokensBefore = events
    .filter(
      (event) =>
        event.type === "usage" &&
        (previous === undefined || event.seq > previous.uptoSeq),
    )
    .reduce((total, event) => {
      if (event.type !== "usage") return total
      return total + (event.totalTokens ?? 0)
    }, 0)

  options.store.append(options.sessionId, {
    type: "compaction.completed",
    uptoSeq,
    summary,
    ...(tokensBefore > 0 ? { tokensBefore } : {}),
  })

  return { summary, uptoSeq }
}

export type AutoCompactOptions = CompactSessionOptions & {
  config?: ProjectConfig["compaction"]
}

/**
 * Compacts after a run when the most recent provider usage crossed the
 * configured threshold. Only usage since the last compaction counts, so a
 * compacted session is not summarized again until it grows.
 */
export async function maybeAutoCompact(
  options: AutoCompactOptions,
): Promise<CompactionResult | undefined> {
  const disabled = process.env.OPENCONTINUE_AUTO_COMPACT === "0"
  const configured = options.config ?? { auto: true, threshold: 100_000 }
  if (disabled || !configured.auto) return undefined

  const fromEnv = Number(process.env.OPENCONTINUE_COMPACT_THRESHOLD)
  const threshold =
    Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : configured.threshold
  if (threshold <= 0) return undefined

  const all = options.store.events(options.sessionId)
  const boundary = options.atSeq ?? all.at(-1)?.seq
  if (boundary === undefined) return undefined
  const events = all.filter((event) => event.seq <= boundary)
  const previous = latestCompaction(events)
  const usage = events.filter(
    (event) =>
      event.type === "usage" &&
      (previous === undefined || event.seq > previous.seq),
  )
  const last = usage.at(-1)
  if (!last || last.type !== "usage") return undefined
  const tokens =
    last.totalTokens ?? (last.inputTokens ?? 0) + (last.outputTokens ?? 0)
  if (tokens < threshold) return undefined

  const hasPrompt = events.some(
    (event) =>
      event.type === "message.user" &&
      (previous === undefined || event.seq > previous.seq),
  )
  if (!hasPrompt) return undefined

  return compactSession({ ...options, atSeq: boundary })
}
