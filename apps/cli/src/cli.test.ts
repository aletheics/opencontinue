import { execFileSync } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")

function runCli(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  return execFileSync(
    process.execPath,
    ["--import", "tsx", "apps/cli/src/index.ts", ...args],
    { cwd: root, encoding: "utf8", timeout: 20_000, env },
  )
}

describe("CLI command registration", () => {
  it("loads the program without duplicate command names", () => {
    const output = runCli(["--help"])

    expect(output).toContain("session")
    expect(output).toContain("auth")
    expect(output).toContain("models")
    // The provider-config import keeps the top-level name.
    expect(output).toContain("import [options] <source>")
    expect(output).not.toContain("already have command")
  })

  it("exposes session subcommands", () => {
    const output = runCli(["session", "--help"])

    for (const command of [
      "list",
      "export",
      "import",
      "rename",
      "undo",
      "compact",
      "archive",
      "unarchive",
      "delete",
    ]) {
      expect(output).toContain(command)
    }
  })

  it("reports local stats as JSON", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "opencontinue-cli-stats-"))
    try {
      const output = runCli(["stats", "--json"], {
        ...process.env,
        OPENCONTINUE_DB: path.join(home, "sessions.db"),
        INIT_CWD: home,
      })
      expect(JSON.parse(output)).toMatchObject({
        sessions: 0,
        totalTokens: 0,
      })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it("stores, lists, and removes provider credentials", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "opencontinue-cli-auth-"))
    const env = { ...process.env, OPENCONTINUE_HOME: home }
    try {
      const saved = runCli(
        ["auth", "login", "deepseek", "--key", "test-key", "--force"],
        env,
      )
      expect(saved).toContain("Saved credentials for deepseek")

      const listed = runCli(["auth", "list", "--json"], env)
      expect(JSON.parse(listed)).toMatchObject({ providers: ["deepseek"] })

      const removed = runCli(["auth", "logout", "deepseek"], env)
      expect(removed).toContain("Removed the stored key for deepseek")

      const models = runCli(["models", "echo"], env)
      expect(models).toContain("echo")
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
