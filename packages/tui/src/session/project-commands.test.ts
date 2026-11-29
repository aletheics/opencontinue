import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  composeProjectCommand,
  loadProjectCommands,
  parseProjectCommand,
} from "./project-commands.js"

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(
    temporary.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  )
})

async function makeWorkspace(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencontinue-commands-"))
  temporary.push(directory)
  return directory
}

describe("project commands", () => {
  it("parses frontmatter and the prompt body", () => {
    const command = parseProjectCommand(
      "/work/.opencontinue/command/review.md",
      "---\ndescription: Review the change\n---\n\nInspect the diff.",
    )

    expect(command).toMatchObject({
      name: "/review",
      description: "Review the change",
      body: "Inspect the diff.",
    })
  })

  it("loads command directories in precedence order", async () => {
    const workspace = await makeWorkspace()
    for (const directory of [".opencontinue/command", ".continue/commands"]) {
      await mkdir(path.join(workspace, directory), { recursive: true })
    }
    await writeFile(
      path.join(workspace, ".opencontinue/command/check.md"),
      "---\ndescription: Primary check\n---\nPrimary body",
    )
    await writeFile(
      path.join(workspace, ".continue/commands/check.md"),
      "---\ndescription: Duplicate\n---\nDuplicate body",
    )
    await writeFile(
      path.join(workspace, ".continue/commands/report.md"),
      "Report body",
    )
    await writeFile(
      path.join(workspace, ".continue/commands/broken.md"),
      "",
    )

    const commands = await loadProjectCommands(workspace)
    expect(commands.map((command) => command.name)).toEqual([
      "/check",
      "/report",
    ])
    expect(commands[0]).toMatchObject({
      description: "Primary check",
      body: "Primary body",
    })
    expect(commands[1]?.description).toBe("project command")
  })

  it("substitutes arguments and appends when no placeholder exists", () => {
    const command = {
      name: "/review",
      description: "",
      file: "review.md",
      body: "Review $ARGUMENTS and file $0 ($ARGUMENTS[1]).",
    }

    expect(composeProjectCommand(command, "src/app.ts focused")).toBe(
      "Review src/app.ts focused and file src/app.ts (focused).",
    )

    expect(
      composeProjectCommand(
        { ...command, body: "Review the change." },
        "src/app.ts",
      ),
    ).toBe("Review the change.\n\nARGUMENTS: src/app.ts")
  })
})
