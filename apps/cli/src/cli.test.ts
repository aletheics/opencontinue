import { execFileSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")

describe("CLI command registration", () => {
  it("loads the program without duplicate command names", () => {
    const output = execFileSync(
      process.execPath,
      ["--import", "tsx", "apps/cli/src/index.ts", "--help"],
      { cwd: root, encoding: "utf8", timeout: 20_000 },
    )

    expect(output).toContain("session")
    // The provider-config import keeps the top-level name.
    expect(output).toContain("import [options] <source>")
    expect(output).not.toContain("already have command")
  })

  it("exposes session subcommands", () => {
    const output = execFileSync(
      process.execPath,
      ["--import", "tsx", "apps/cli/src/index.ts", "session", "--help"],
      { cwd: root, encoding: "utf8", timeout: 20_000 },
    )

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
})
