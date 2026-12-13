import type { SessionEvent, SessionMessage, SessionSnapshot, SessionSummary } from "@opencontinue/protocol"

import type { SessionRecord } from "./types.js"

type RevertEvent = Extract<SessionEvent, { type: "revert.completed" }>

/** The last revert marker, if a turn was undone. */
export function latestRevert(events: SessionEvent[]): RevertEvent | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!
    if (event.type === "revert.completed") return event
  }
  return undefined
}

/**
 * Events visible to the transcript and the model. A revert keeps everything
 * before its boundary and everything after the revert marker, hiding the
 * restored turn and its outputs.
 */
export function visibleEvents(events: SessionEvent[]): SessionEvent[] {
  const revert = latestRevert(events)
  if (!revert) return events
  return events.filter(
    (event) => event.seq <= revert.uptoSeq || event.seq > revert.seq,
  )
}

export function projectMessages(events: SessionEvent[]): SessionMessage[] {
  const messages: SessionMessage[] = []
  const assistants = new Map<string, SessionMessage>()

  for (const event of visibleEvents(events)) {
    if (event.type === "message.user") {
      messages.push({ role: "user", text: event.text })
      continue
    }
    if (event.type === "run.started") {
      const message: SessionMessage = { role: "assistant", text: "" }
      assistants.set(event.runId, message)
      messages.push(message)
      continue
    }
    if (event.type === "message.assistant.delta") {
      const message = assistants.get(event.runId)
      if (message) message.text += event.text
      continue
    }
    if (event.type === "run.failed") {
      const label = event.interrupted ? "run interrupted" : "run failed"
      const message = assistants.get(event.runId)
      if (message) message.text += `\n[${label}: ${event.error}]`
      else messages.push({ role: "assistant", text: `[${label}: ${event.error}]` })
    }
  }

  return messages
}

export function summarize(session: SessionRecord): SessionSummary {
  const last = session.events.at(-1)
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastSeq: last?.seq ?? -1,
    ...(session.archived === true ? { archived: true } : {}),
  }
}

/** Last agent and model selected in the session, in event order. */
export function selectionOf(events: SessionEvent[]): {
  agent?: string
  model?: string
} {
  let agent: string | undefined
  let model: string | undefined
  for (const event of events) {
    if (event.type === "agent.selected") agent = event.agent
    else if (event.type === "model.selected") model = event.model
    else if (event.type === "run.started") {
      if (event.agent !== undefined) agent = event.agent
      if (event.model !== undefined) model = event.model
    }
  }
  return {
    ...(agent === undefined ? {} : { agent }),
    ...(model === undefined ? {} : { model }),
  }
}

export function snapshotOf(session: SessionRecord): SessionSnapshot {
  const selection = selectionOf(session.events)
  return {
    ...summarize(session),
    ...selection,
    messages: projectMessages(session.events),
  }
}
