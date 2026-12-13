import { describe, expect, it } from "vitest"

import { MemorySessionStore } from "@opencontinue/core"

import { projectHistory } from "./history.js"
import { revertSession } from "./revert.js"

function seeded() {
  const store = new MemorySessionStore()
  const session = store.create("revert me")
  store.append(session.id, { type: "message.user", text: "first" })
  store.append(session.id, { type: "run.started", runId: "r1" })
  store.append(session.id, {
    type: "message.assistant.delta",
    runId: "r1",
    text: "answer one",
  })
  store.append(session.id, { type: "run.completed", runId: "r1" })
  store.append(session.id, { type: "message.user", text: "second" })
  store.append(session.id, { type: "run.started", runId: "r2" })
  store.append(session.id, {
    type: "message.assistant.delta",
    runId: "r2",
    text: "answer two",
  })
  store.append(session.id, { type: "run.completed", runId: "r2" })
  return { store, session }
}

describe("revert", () => {
  it("restores the latest prompt and hides that turn from context", () => {
    const { store, session } = seeded()
    const second = store
      .events(session.id)
      .findLast((event) => event.type === "message.user")
    if (second?.type !== "message.user") throw new Error("missing prompt")

    const result = revertSession({ store, sessionId: session.id })
    expect(result).toEqual({
      restored: "second",
      atSeq: second.seq,
      uptoSeq: second.seq - 1,
    })

    const history = projectHistory(store.events(session.id))
    expect(history.some((message) => message.content === "second")).toBe(false)
    expect(history.some((message) => message.content === "answer two")).toBe(false)
    expect(history.some((message) => message.content === "first")).toBe(true)
    expect(store.snapshot(session.id)?.messages).toEqual([
      { role: "user", text: "first" },
      { role: "assistant", text: "answer one" },
    ])
    expect(
      store
        .events(session.id)
        .find((event) => event.type === "revert.completed"),
    ).toMatchObject({ restored: "second" })
  })

  it("can revert again to the previous visible prompt", () => {
    const { store, session } = seeded()
    revertSession({ store, sessionId: session.id })
    const result = revertSession({ store, sessionId: session.id })
    expect(result.restored).toBe("first")
    expect(store.snapshot(session.id)?.messages).toEqual([])
  })

  it("rejects a sequence that is not a user message", () => {
    const { store, session } = seeded()
    expect(() =>
      revertSession({ store, sessionId: session.id, atSeq: 2 }),
    ).toThrow(/No user message/)
  })

  it("refuses an empty session", () => {
    const store = new MemorySessionStore()
    const session = store.create()
    expect(() => revertSession({ store, sessionId: session.id })).toThrow(
      /Nothing to revert/,
    )
  })
})
