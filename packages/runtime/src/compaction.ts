import type { SessionStore } from "@opencontinue/core"
import type { ChatMessage, ChatProvider } from "@opencontinue/providers"

import { latestCompaction, projectHistory } from "./history.js"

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
  const events = options.store.events(options.sessionId)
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

  const uptoSeq = events.at(-1)?.seq ?? 0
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
