import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  ToolRegistry,
  bashTool,
  editTool,
  globTool,
  grepTool,
  readTool,
  todoTool,
  writeTool,
  type ToolContext,
} from "./index.js"

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

async function makeWorkspace(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencontinue-tools-"))
  temporary.push(directory)
  return directory
}

function context(workspace: string): ToolContext {
  return { workspace, sessionId: "test-session" }
}

describe("tools", () => {
  it("reads and edits files inside the workspace", async () => {
    const workspace = await makeWorkspace()
    await writeFile(path.join(workspace, "a.ts"), "const x = 1\nconst y = 2\n")

    expect(await readTool.execute({ path: "a.ts" }, context(workspace))).toContain("1: const x = 1")

    const edited = await editTool.execute(
      { path: "a.ts", oldString: "const y = 2", newString: "const y = 3" },
      context(workspace),
    )
    expect(typeof edited === "string" ? edited : edited.output).toContain("Replaced 1")
    if (typeof edited !== "string") expect(edited.diff).toContain("-const y = 2")

    const written = await writeTool.execute(
      { path: "b.ts", content: "hello\n" },
      context(workspace),
    )
    if (typeof written !== "string") expect(written.diff).toContain("+hello")

    expect(await readTool.execute({ path: "a.ts" }, context(workspace))).toContain("const y = 3")
  })

  it("edits CRLF files with LF model strings", async () => {
    const workspace = await makeWorkspace()
    const file = path.join(workspace, "crlf.txt")
    await writeFile(file, "one\r\ntwo\r\n")

    const preview = await editTool.preview!(
      { path: "crlf.txt", oldString: "one\ntwo", newString: "one\nthree" },
      context(workspace),
    )
    expect(preview.diff).toContain("+three")
    await expect(readFile(file, "utf8")).resolves.toBe("one\r\ntwo\r\n")

    const edited = await editTool.execute(
      { path: "crlf.txt", oldString: "one\ntwo", newString: "one\nthree" },
      context(workspace),
    )
    expect(typeof edited === "string" ? edited : edited.output).toContain(
      "Replaced 1",
    )
    await expect(readFile(file, "utf8")).resolves.toBe("one\r\nthree\r\n")
  })

  it("previews write and edit diffs without changing files", async () => {
    const workspace = await makeWorkspace()
    await writeFile(path.join(workspace, "a.ts"), "const x = 1\nconst y = 2\n")

    const writePreview = await writeTool.preview!(
      { path: "b.ts", content: "hello\n" },
      context(workspace),
    )
    expect(writePreview.detail).toBe("b.ts")
    expect(writePreview.diff).toContain("+hello")

    const editPreview = await editTool.preview!(
      { path: "a.ts", oldString: "const y = 2", newString: "const y = 3" },
      context(workspace),
    )
    expect(editPreview.detail).toBe("a.ts")
    expect(editPreview.diff).toContain("+const y = 3")
    expect(await readTool.execute({ path: "a.ts" }, context(workspace))).toContain("const y = 2")

    const missing = await editTool.preview!(
      { path: "a.ts", oldString: "nope", newString: "x" },
      context(workspace),
    )
    expect(missing.diff).toBeUndefined()
  })

  it("refuses paths outside the workspace", async () => {
    const workspace = await makeWorkspace()
    await expect(readTool.execute({ path: "../outside.txt" }, context(workspace))).rejects.toThrow(
      /outside the workspace/,
    )
  })

  it("refuses a symlink or junction that escapes the workspace", async () => {
    const workspace = await makeWorkspace()
    const outside = await mkdtemp(path.join(os.tmpdir(), "opencontinue-outside-"))
    temporary.push(outside)
    await writeFile(path.join(outside, "secret.txt"), "secret\n")

    await symlink(
      outside,
      path.join(workspace, "escape"),
      process.platform === "win32" ? "junction" : "dir",
    )

    await expect(
      readTool.execute({ path: "escape/secret.txt" }, context(workspace)),
    ).rejects.toThrow(/outside the workspace/)
    await expect(
      writeTool.execute(
        { path: "escape/new.txt", content: "x" },
        context(workspace),
      ),
    ).rejects.toThrow(/outside the workspace/)
  })

  it("finds files and greps contents", async () => {
    const workspace = await makeWorkspace()
    await writeFile(path.join(workspace, "a.ts"), "export const needle = 1\n")
    await writeFile(path.join(workspace, "b.md"), "nothing\n")

    expect(await globTool.execute({ pattern: "**/*.ts" }, context(workspace))).toContain("a.ts")
    expect(await grepTool.execute({ pattern: "needle" }, context(workspace))).toContain("a.ts:1")
  })

  it("returns structured bash results for success and failure", async () => {
    const workspace = await makeWorkspace()

    expect(await bashTool.execute({ command: "echo hi" }, context(workspace))).toMatchObject({
      output: "hi",
      failed: false,
      exitCode: 0,
      timedOut: false,
    })

    const failed = await bashTool.execute(
      { command: 'node -e "process.exit(3)"' },
      context(workspace),
    )
    expect(failed).toMatchObject({ failed: true, exitCode: 3, timedOut: false })
    expect(typeof failed === "string" ? failed : failed.output).toContain("Exit code 3")
  })

  it("returns UTF-8 Chinese output", async () => {
    const workspace = await makeWorkspace()
    const result = await bashTool.execute(
      { command: `node -e "console.log('中文输出')"` },
      context(workspace),
    )

    expect(typeof result === "string" ? result : result.output).toContain(
      "中文输出",
    )
  })

  it("blocks shell commands that name a protected path", async () => {
    const workspace = await makeWorkspace()
    const outside = await mkdtemp(path.join(os.tmpdir(), "opencontinue-protected-"))
    temporary.push(outside)
    await writeFile(path.join(outside, "secret.txt"), "secret\n")

    await expect(
      bashTool.execute(
        { command: `cat "${path.join(outside, "secret.txt")}"` },
        { ...context(workspace), blockedPaths: [outside] },
      ),
    ).rejects.toThrow(/protected path/)
  })

  it("uses the provided sanitized environment", async () => {
    const workspace = await makeWorkspace()
    const env: NodeJS.ProcessEnv = { ...process.env, TEST_ONLY: "sandbox" }
    delete env.OPENCONTINUE_API_KEY

    const result = await bashTool.execute(
      {
        command: `node -e "console.log((process.env.TEST_ONLY ?? '') + '|' + (process.env.OPENCONTINUE_API_KEY ?? 'missing'))"`,
      },
      { ...context(workspace), env },
    )

    expect(typeof result === "string" ? result : result.output).toContain(
      "sandbox|missing",
    )
  })

  it("times out and kills descendant processes", async () => {
    const workspace = await makeWorkspace()

    const result = await bashTool.execute(
      {
        command:
          'node -e "setTimeout(() => require(\'fs\').writeFileSync(\'marker.txt\',\'late\'), 700)"',
        timeoutMs: 100,
      },
      context(workspace),
    )

    expect(result).toMatchObject({ failed: true, timedOut: true })
    expect(typeof result === "string" ? result : result.output).toContain(
      "(timed out)",
    )

    // The process-group assertion is reliable on POSIX. The Windows runner
    // uses taskkill /T /F, which some sandboxed CI hosts deny.
    if (process.platform !== "win32") {
      await new Promise((resolve) => setTimeout(resolve, 900))
      await expect(access(path.join(workspace, "marker.txt"))).rejects.toThrow()
    }
  }, 5000)

  it("keeps bash failure metadata through the registry", async () => {
    const workspace = await makeWorkspace()
    const registry = new ToolRegistry()

    const result = await registry.execute(
      "bash",
      JSON.stringify({ command: 'node -e "process.exit(3)"' }),
      context(workspace),
      { authorize: async () => true },
    )

    expect(result).toMatchObject({ ok: true, failed: true, exitCode: 3 })
    expect(result.ok ? result.output : "").toContain("Exit code 3")
  })

  it("validates and summarizes a todo list", async () => {
    const workspace = await makeWorkspace()
    const todos = [
      { content: "Inspect the parser", status: "completed" as const },
      { content: "Fix the bug", status: "in_progress" as const },
    ]

    await expect(todoTool.execute({ todos }, context(workspace))).resolves.toBe(
      "1/2 complete",
    )
    await expect(
      todoTool.execute(
        {
          todos: [
            { content: "One", status: "in_progress" },
            { content: "Two", status: "in_progress" },
          ],
        },
        context(workspace),
      ),
    ).rejects.toThrow(/one todo/i)
  })

  it("records the permission reason on an allowed tool", async () => {
    const workspace = await makeWorkspace()
    const registry = new ToolRegistry()

    const result = await registry.execute(
      "write",
      JSON.stringify({ path: "a.txt", content: "x" }),
      context(workspace),
      { authorize: async () => ({ approved: true, reason: "auto" }) },
    )

    expect(result).toMatchObject({ ok: true, authorization: "auto" })
  })

  it("enforces the permission gate", async () => {
    const workspace = await makeWorkspace()
    const registry = new ToolRegistry()
    let asked = false

    const result = await registry.execute(
      "write",
      JSON.stringify({ path: "a.txt", content: "x" }),
      context(workspace),
      {
        async authorize() {
          asked = true
          return false
        },
      },
    )

    expect(asked).toBe(true)
    expect(result.ok).toBe(false)
    expect(result.ok === false ? result.error : "").toContain("Permission denied")
  })

  it("exposes JSON schemas for providers", () => {
    const registry = new ToolRegistry()
    const names = registry.definitions().map((definition) => definition.name)
    expect(names).toEqual([
      "read",
      "write",
      "edit",
      "glob",
      "grep",
      "bash",
      "webfetch",
      "websearch",
      "patch",
      "subagent",
      "question",
      "todo",
    ])
  })
})
