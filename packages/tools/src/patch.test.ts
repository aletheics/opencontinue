import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { patchPaths, patchTool, type ToolContext } from "./index.js"

const workspaces: string[] = []

afterEach(async () => {
  await Promise.all(
    workspaces.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  )
})

async function workspace(): Promise<ToolContext> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencontinue-patch-"))
  workspaces.push(directory)
  return { workspace: directory, sessionId: "test" }
}

describe("patch", () => {
  it("updates, creates, and deletes files in one patch", async () => {
    const context = await workspace()
    await writeFile(path.join(context.workspace, "a.txt"), "hello\n")
    await writeFile(path.join(context.workspace, "old.txt"), "bye\n")

    const patch = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-hello",
      "+world",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1 @@",
      "+created",
      "--- a/old.txt",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye",
      "",
    ].join("\n")

    const result = await patchTool.execute({ patch }, context)
    expect(result).toMatchObject({
      output: "Applied patch: 1 created, 1 updated, 1 deleted",
      diff: patch,
    })
    expect(await readFile(path.join(context.workspace, "a.txt"), "utf8")).toBe(
      "world\n",
    )
    expect(
      await readFile(path.join(context.workspace, "new.txt"), "utf8"),
    ).toBe("created\n")
    await expect(stat(path.join(context.workspace, "old.txt"))).rejects.toThrow()
  })

  it("renames a file by writing the new path and removing the old one", async () => {
    const context = await workspace()
    await writeFile(path.join(context.workspace, "from.txt"), "content\n")
    const patch = [
      "diff --git a/from.txt b/to.txt",
      "--- a/from.txt",
      "+++ b/to.txt",
      "@@ -1 +1 @@",
      "-content",
      "+content",
      "",
    ].join("\n")

    await patchTool.execute({ patch }, context)
    expect(await readFile(path.join(context.workspace, "to.txt"), "utf8")).toBe(
      "content\n",
    )
    await expect(stat(path.join(context.workspace, "from.txt"))).rejects.toThrow()
  })

  it("does not write anything when a hunk is invalid", async () => {
    const context = await workspace()
    await writeFile(path.join(context.workspace, "a.txt"), "original\n")

    const patch = [
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-does-not-match",
      "+changed",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1 @@",
      "+created",
      "",
    ].join("\n")

    await expect(patchTool.execute({ patch }, context)).rejects.toThrow(
      /does not apply/,
    )
    expect(await readFile(path.join(context.workspace, "a.txt"), "utf8")).toBe(
      "original\n",
    )
    await expect(stat(path.join(context.workspace, "new.txt"))).rejects.toThrow()
  })

  it("refuses paths outside the workspace", async () => {
    const context = await workspace()
    const patch = [
      "--- /dev/null",
      "+++ b/../escape.txt",
      "@@ -0,0 +1 @@",
      "+nope",
      "",
    ].join("\n")
    await expect(patchTool.execute({ patch }, context)).rejects.toThrow(
      /outside the workspace/,
    )
  })

  it("lists touched paths for previews and permissions", async () => {
    const patch = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "--- /dev/null",
      "+++ b/src/b.ts",
      "@@ -0,0 +1 @@",
      "+b",
      "",
    ].join("\n")
    expect(patchPaths(patch)).toEqual(["src/a.ts", "src/b.ts"])
    await expect(
      patchTool.preview?.({ patch }, { workspace: process.cwd(), sessionId: "t" }),
    ).resolves.toMatchObject({
      detail: "src/a.ts, src/b.ts",
      diff: patch,
    })
  })

  it("rejects a patch that contains no files", async () => {
    const context = await workspace()
    await expect(
      patchTool.execute({ patch: "not a diff" }, context),
    ).rejects.toThrow(/no files|Invalid patch/)
  })
})
