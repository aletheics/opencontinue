import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { composeCommand, loadCommands } from "./commands.js"

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(
    temporary.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  )
})

async function workspace(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencontinue-commands-"))
  temporary.push(directory)
  return directory
}

describe("commands", () => {
  it("loads config commands first and Markdown commands after", async () => {
    const root = await workspace()
    const directory = path.join(root, ".opencontinue", "command")
    await mkdir(directory, { recursive: true })
    await writeFile(
      path.join(directory, "hello.md"),
      "---\ndescription: From a file\n---\n\nFile body.",
    )
    await writeFile(
      path.join(directory, "review.md"),
      "---\ndescription: Review a diff\n---\n\nReview $ARGUMENTS.",
    )

    const commands = loadCommands(root, {
      commands: [
        {
          name: "hello",
          description: "From config",
          template: "Config body.",
          agent: "plan",
        },
        {
          name: "test",
          description: "Run tests",
          template: "Run tests.",
        },
      ],
    })

    expect(commands.map((command) => [command.name, command.source])).toEqual([
      ["hello", "config"],
      ["review", "file"],
      ["test", "config"],
    ])
    expect(commands.find((command) => command.name === "hello")).toMatchObject({
      description: "From config",
      template: "Config body.",
      agent: "plan",
    })
    expect(commands.find((command) => command.name === "review")).toMatchObject({
      description: "Review a diff",
      template: "Review $ARGUMENTS.",
      file: ".opencontinue/command/review.md",
    })
  })

  it("expands argument placeholders", () => {
    expect(composeCommand("Review $ARGUMENTS", "src/app.ts")).toBe(
      "Review src/app.ts",
    )
    expect(composeCommand("Run tests", "fast")).toBe(
      "Run tests\n\nARGUMENTS: fast",
    )
  })
})
