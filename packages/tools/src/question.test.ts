import { describe, expect, it } from "vitest"

import { questionTool, type QuestionRunner } from "./index.js"

const base = { workspace: process.cwd(), sessionId: "test" }
const questions = [
  {
    question: "Which package manager?",
    options: [{ label: "npm" }, { label: "pnpm" }],
  },
]

describe("question", () => {
  it("returns the user's answers", async () => {
    const question: QuestionRunner = {
      async ask() {
        return { answers: ["pnpm"] }
      },
    }
    const output = await questionTool.execute({ questions }, { ...base, question })
    expect(String(output)).toContain("Q: Which package manager?")
    expect(String(output)).toContain("A: pnpm")
  })

  it("tells the model to proceed when the user skips", async () => {
    const question: QuestionRunner = {
      async ask() {
        return { answers: [], cancelled: true }
      },
    }
    const output = await questionTool.execute({ questions }, { ...base, question })
    expect(String(output)).toContain("dismissed the question")
    expect(String(output)).toContain("best available judgment")
  })

  it("rejects when the transport cannot ask", async () => {
    await expect(questionTool.execute({ questions }, base)).rejects.toThrow(
      /not available/,
    )
  })
})
