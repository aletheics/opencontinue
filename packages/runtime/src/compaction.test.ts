import { describe, expect, it } from "vitest"

import { MemorySessionStore } from "@opencontinue/core"
import { EchoProvider } from "@opencontinue/providers"

import { compactSession, maybeAutoCompact } from "./compaction.js"
import { latestCompaction, projectHistory } from "./history.js"

function seeded() {
  const store = new MemorySessionStore()
  const session = store.create("compact me")
  store.append(session.id, { type: "message.user", text: "first question" })
  store.append(session.id, { type: "run.started", runId: "r1" })
  store.append(session.id, { type: "message.assistant.delta", runId: "r1", text: "answer one" })
  store.append(session.id, { type: "run.completed", runId: "r1" })
  store.append(session.id, {
    type: "usage",
    runId: "r1",
    totalTokens: 120,
  })
  return { store, session }
}

describe("compaction", () => {
  it("summarizes through the latest event and replaces older history", async () => {
    const { store, session } = seeded()
    const before = store.events(session.id).at(-1)?.seq ?? 0

    const result = await compactSession({
      store,
      sessionId: session.id,
      provider: new EchoProvider(),
    })

    expect(result).toEqual({
      summary: "Echo: first question",
      uptoSeq: before,
    })
    const compaction = store
      .events(session.id)
      .find((event) => event.type === "compaction.completed")
    expect(compaction).toMatchObject({
      type: "compaction.completed",
      uptoSeq: before,
      summary: "Echo: first question",
      tokensBefore: 120,
    })

    const history = projectHistory(store.events(session.id))
    expect(history[0]).toMatchObject({ role: "system" })
    expect(history[0]?.content).toContain("Echo: first question")
    expect(history.some((message) => message.role === "user")).toBe(false)
    expect(latestCompaction(store.events(session.id))?.summary).toBe(
      "Echo: first question",
    )
  })

  it("keeps messages after the compaction marker", async () => {
    const { store, session } = seeded()
    await compactSession({
      store,
      sessionId: session.id,
      provider: new EchoProvider(),
    })
    store.append(session.id, { type: "message.user", text: "second question" })

    const history = projectHistory(store.events(session.id))
    expect(history.some((message) => message.content === "second question")).toBe(
      true,
    )
    expect(history.some((message) => message.content === "first question")).toBe(
      false,
    )
  })

  it("compacts automatically once usage crosses the threshold", async () => {
    const { store, session } = seeded()
    const provider = new EchoProvider()

    await expect(
      maybeAutoCompact({
        store,
        sessionId: session.id,
        provider,
        config: { auto: true, threshold: 1_000 },
      }),
    ).resolves.toBeUndefined()
    expect(
      store
        .events(session.id)
        .some((event) => event.type === "compaction.completed"),
    ).toBe(false)

    await expect(
      maybeAutoCompact({
        store,
        sessionId: session.id,
        provider,
        config: { auto: true, threshold: 100 },
      }),
    ).resolves.toMatchObject({ summary: "Echo: first question" })

    // No usage after the compaction marker, so it does not run again.
    await expect(
      maybeAutoCompact({
        store,
        sessionId: session.id,
        provider,
        config: { auto: true, threshold: 100 },
      }),
    ).resolves.toBeUndefined()
  })

  it("respects auto=false", async () => {
    const { store, session } = seeded()
    await expect(
      maybeAutoCompact({
        store,
        sessionId: session.id,
        provider: new EchoProvider(),
        config: { auto: false, threshold: 1 },
      }),
    ).resolves.toBeUndefined()
  })

  it("refuses an empty session", async () => {
    const store = new MemorySessionStore()
    const session = store.create()
    await expect(
      compactSession({
        store,
        sessionId: session.id,
        provider: new EchoProvider(),
      }),
    ).rejects.toThrow(/Nothing to compact/)
  })
})
