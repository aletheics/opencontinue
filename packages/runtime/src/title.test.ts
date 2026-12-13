import { afterEach, describe, expect, it } from "vitest"

import { MemorySessionStore } from "@opencontinue/core"

import { deriveSessionTitle, maybeTitleFromPrompt } from "./title.js"

const previous = process.env.OPENCONTINUE_AUTO_TITLE

afterEach(() => {
  if (previous === undefined) delete process.env.OPENCONTINUE_AUTO_TITLE
  else process.env.OPENCONTINUE_AUTO_TITLE = previous
})

describe("session titles", () => {
  it("derives a short title from the first meaningful line", () => {
    expect(deriveSessionTitle("# Fix the parser\n\nMore detail")).toBe(
      "Fix the parser",
    )
    expect(deriveSessionTitle("- add a test")).toBe("add a test")
    expect(deriveSessionTitle("`src/app.ts` throws")).toBe("src/app.ts throws")
    expect(deriveSessionTitle("/help")).toBeUndefined()
    expect(deriveSessionTitle("!npm test")).toBeUndefined()
    expect(deriveSessionTitle("ab")).toBeUndefined()
  })

  it("truncates a long prompt", () => {
    const title = deriveSessionTitle("a".repeat(100))
    expect(title?.length).toBeLessThanOrEqual(58)
    expect(title?.endsWith("…")).toBe(true)
  })

  it("renames a generic session only", () => {
    const store = new MemorySessionStore()
    const generic = store.create()
    expect(maybeTitleFromPrompt(store, generic.id, "Fix the parser")).toBe(
      "Fix the parser",
    )
    expect(store.get(generic.id)?.title).toBe("Fix the parser")

    const explicit = store.create("Keep me")
    expect(maybeTitleFromPrompt(store, explicit.id, "New prompt")).toBeUndefined()
    expect(store.get(explicit.id)?.title).toBe("Keep me")
  })

  it("can be disabled", () => {
    process.env.OPENCONTINUE_AUTO_TITLE = "0"
    const store = new MemorySessionStore()
    const session = store.create()
    expect(maybeTitleFromPrompt(store, session.id, "Fix it")).toBeUndefined()
    expect(store.get(session.id)?.title).toBe("Untitled session")
  })
})
