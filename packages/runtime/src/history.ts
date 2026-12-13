import { visibleEvents } from "@opencontinue/core"
import type { SessionEvent } from "@opencontinue/protocol"
import type { ChatMessage, ToolCall } from "@opencontinue/providers"

type AssistantMessage = Extract<ChatMessage, { role: "assistant" }>
type CompactionEvent = Extract<SessionEvent, { type: "compaction.completed" }>

/** The last compaction marker, if the session has been compacted. */
export function latestCompaction(
  events: SessionEvent[],
): CompactionEvent | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!
    if (event.type === "compaction.completed") return event
  }
  return undefined
}

/**
 * Rebuild the model-visible conversation from the durable event log.
 * A tool completion closes the current assistant step; text after it belongs
 * to the next assistant message. A compaction replaces everything through
 * `uptoSeq` with its summary.
 */
export function projectHistory(input: SessionEvent[]): ChatMessage[] {
  const events = visibleEvents(input)
  const messages: ChatMessage[] = []
  const current = new Map<string, AssistantMessage>()
  const compaction = latestCompaction(events)

  if (compaction) {
    messages.push({
      role: "system",
      content: `Conversation summary through an earlier checkpoint:\n${compaction.summary}`,
    })
  }

  const assistantFor = (runId: string): AssistantMessage => {
    let assistant = current.get(runId)
    if (!assistant) {
      assistant = { role: "assistant", content: "" }
      current.set(runId, assistant)
      messages.push(assistant)
    }
    return assistant
  }

  for (const event of events) {
    if (compaction && event.seq <= compaction.uptoSeq) continue
    if (event.type === "message.user") {
      messages.push({ role: "user", content: event.text })
      continue
    }
    if (event.type === "run.started") {
      current.delete(event.runId)
      assistantFor(event.runId)
      continue
    }
    if (event.type === "message.assistant.delta") {
      assistantFor(event.runId).content += event.text
      continue
    }
    if (event.type === "tool.started") {
      const call: ToolCall = {
        id: event.callId,
        name: event.name,
        arguments: JSON.stringify(event.input),
      }
      const assistant = assistantFor(event.runId)
      assistant.toolCalls ??= []
      assistant.toolCalls.push(call)
      continue
    }
    if (event.type === "tool.completed") {
      messages.push({ role: "tool", toolCallId: event.callId, content: event.output })
      current.delete(event.runId)
      continue
    }
    if (event.type === "tool.failed") {
      messages.push({ role: "tool", toolCallId: event.callId, content: `Error: ${event.error}` })
      current.delete(event.runId)
    }
  }

  return messages.filter(
    (message) =>
      !(message.role === "assistant" && message.content === "" && (message.toolCalls?.length ?? 0) === 0),
  )
}
