import { visibleEvents, type SessionStore } from "@opencontinue/core"

export type RevertSessionOptions = {
  store: SessionStore
  sessionId: string
  /** Sequence of the user message to restore; defaults to the latest one. */
  atSeq?: number
}

export type RevertResult = {
  restored: string
  uptoSeq: number
  atSeq: number
}

/**
 * Restore a user message to the composer and hide it, plus everything that
 * followed it, from the transcript and the model. The event log keeps the
 * hidden events; a later revert marker can change the visible boundary.
 */
export function revertSession(options: RevertSessionOptions): RevertResult {
  const events = visibleEvents(options.store.events(options.sessionId))
  const users = events.filter(
    (event): event is Extract<typeof event, { type: "message.user" }> =>
      event.type === "message.user",
  )
  if (users.length === 0) throw new Error("Nothing to revert yet")

  const target =
    options.atSeq === undefined
      ? users.at(-1)
      : users.find((event) => event.seq === options.atSeq)
  if (!target) throw new Error(`No user message at event ${options.atSeq}`)

  const uptoSeq = target.seq - 1
  options.store.append(options.sessionId, {
    type: "revert.completed",
    uptoSeq,
    atSeq: target.seq,
    restored: target.text,
  })

  return { restored: target.text, uptoSeq, atSeq: target.seq }
}
