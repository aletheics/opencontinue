import { describe, expect, it } from "vitest"

import { MemorySessionStore } from "@opencontinue/core"

import { QuestionBroker } from "./questions.js"

describe("QuestionBroker", () => {
  it("emits a question and resolves with answers", async () => {
    const store = new MemorySessionStore()
    const session = store.create()
    const broker = new QuestionBroker(store)

    const pending = broker.ask(session.id, [
      {
        question: "Which database?",
        options: [{ label: "SQLite" }, { label: "Postgres" }],
      },
    ])
    const request = store
      .events(session.id)
      .find((event) => event.type === "question.requested")
    if (request?.type !== "question.requested") throw new Error("request missing")

    expect(request.questions[0]?.question).toBe("Which database?")
    expect(
      broker.resolve(request.requestId, { answers: ["SQLite"] }, session.id),
    ).toBe(true)
    await expect(pending).resolves.toEqual({ answers: ["SQLite"] })
    expect(
      store
        .events(session.id)
        .find((event) => event.type === "question.resolved"),
    ).toMatchObject({ requestId: request.requestId, answers: ["SQLite"] })
  })

  it("shows a child session's question on the parent", async () => {
    const store = new MemorySessionStore()
    const parent = store.create()
    const child = store.create()
    const broker = new QuestionBroker(store)
    broker.linkSession(child.id, parent.id)

    const pending = broker.ask(child.id, [{ question: "Continue?" }])
    const request = store
      .events(parent.id)
      .find((event) => event.type === "question.requested")
    if (request?.type !== "question.requested") throw new Error("request missing")
    expect(
      store
        .events(child.id)
        .some((event) => event.type === "question.requested"),
    ).toBe(false)

    broker.resolve(request.requestId, { answers: ["yes"] }, parent.id)
    await expect(pending).resolves.toEqual({ answers: ["yes"] })
  })

  it("cancels on abort or timeout", async () => {
    const store = new MemorySessionStore()
    const session = store.create()
    const broker = new QuestionBroker(store)
    const controller = new AbortController()

    const pending = broker.ask(
      session.id,
      [{ question: "Any details?" }],
      controller.signal,
    )
    controller.abort()
    await expect(pending).resolves.toEqual({ answers: [], cancelled: true })

    const timed = broker.ask(session.id, [{ question: "Still there?" }], undefined, 5)
    await expect(timed).resolves.toEqual({ answers: [], cancelled: true })
  })
})
