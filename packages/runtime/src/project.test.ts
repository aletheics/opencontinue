import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { loadProjectConfig } from "./project.js"

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

async function makeWorkspace(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencontinue-project-"))
  temporary.push(directory)
  return directory
}

describe("loadProjectConfig", () => {
  it("loads the permission mode and instruction files", async () => {
    const workspace = await makeWorkspace()
    await mkdir(path.join(workspace, ".opencontinue"), { recursive: true })
    await writeFile(
      path.join(workspace, ".opencontinue", "opencontinue.json"),
      JSON.stringify({
        permissions: { mode: "readonly" },
        instructions: [".opencontinue/AGENTS.md"],
      }),
    )
    await writeFile(path.join(workspace, ".opencontinue", "AGENTS.md"), "runtime rules")

    const config = loadProjectConfig(workspace)

    expect(config.permissionMode).toBe("plan")
    expect(config.allow).toEqual([])
    expect(config.ask).toEqual([])
    expect(config.deny).toEqual([])
    expect(config.instructions).toBe("runtime rules")
  })

  it("accepts UTF-8 BOM in project config and instructions", async () => {
    const workspace = await makeWorkspace()
    await mkdir(path.join(workspace, ".opencontinue"), { recursive: true })
    const bom = String.fromCharCode(0xfeff)
    await writeFile(
      path.join(workspace, ".opencontinue", "opencontinue.json"),
      bom + JSON.stringify({ permissions: { mode: "auto" } }),
    )
    await writeFile(
      path.join(workspace, ".opencontinue", "AGENTS.md"),
      `${bom}project rules`,
    )

    const config = loadProjectConfig(workspace)

    expect(config.permissionMode).toBe("auto")
    expect(config.instructions).toBe("project rules")
  })

  it("falls back to .opencontinue/AGENTS.md and ignores malformed config", async () => {
    const workspace = await makeWorkspace()
    await mkdir(path.join(workspace, ".opencontinue"), { recursive: true })
    await writeFile(path.join(workspace, ".opencontinue", "opencontinue.json"), "{ bad")
    await writeFile(path.join(workspace, ".opencontinue", "AGENTS.md"), "default rules")

    const config = loadProjectConfig(workspace)

    expect(config.permissionMode).toBeUndefined()
    expect(config.instructions).toBe("default rules")
  })

  it("ignores instruction paths outside the workspace", async () => {
    const workspace = await makeWorkspace()
    await mkdir(path.join(workspace, ".opencontinue"), { recursive: true })
    await writeFile(
      path.join(workspace, ".opencontinue", "opencontinue.json"),
      JSON.stringify({ instructions: ["../../outside.md"] }),
    )

    const config = loadProjectConfig(workspace)

    expect(config.instructions).toBe("")
  })

  it("reads OpenCode-style rules, model, agents, and default agent", async () => {
    const workspace = await makeWorkspace()
    await mkdir(path.join(workspace, ".opencontinue"), { recursive: true })
    await writeFile(
      path.join(workspace, ".opencontinue", "opencontinue.json"),
      JSON.stringify({
        model: "claude/claude-sonnet-5-5",
        agent: "review",
        permissions: [
          { action: "read", resource: "*", effect: "allow" },
          { action: "read", resource: "*.env", effect: "ask" },
          { action: "bash", resource: "rm *", effect: "deny" },
          { action: "edit", effect: "allow" },
        ],
        agents: {
          review: {
            description: "Review a diff",
            prompt: "Review carefully.",
            mode: "primary",
            model: "claude/claude-opus-5-5",
            steps: 6,
            permissions: { edit: "deny" },
          },
          child: { mode: "subagent", hidden: true },
        },
      }),
    )

    const config = loadProjectConfig(workspace)

    expect(config.model).toBe("claude/claude-sonnet-5-5")
    expect(config.agent).toBe("review")
    expect(config.rules).toEqual([
      { action: "read", resource: "*", effect: "allow" },
      { action: "read", resource: "*.env", effect: "ask" },
      { action: "bash", resource: "rm *", effect: "deny" },
    ])
    expect(config.agents.find((item) => item.id === "review")).toMatchObject({
      name: "review",
      description: "Review a diff",
      prompt: "Review carefully.",
      mode: "primary",
      steps: 6,
      permissions: [{ action: "edit", resource: "*", effect: "deny" }],
    })
    expect(config.agents.find((item) => item.id === "child")).toMatchObject({
      mode: "subagent",
      hidden: true,
    })
  })

  it("loads agent Markdown files with frontmatter", async () => {
    const workspace = await makeWorkspace()
    const dir = path.join(workspace, ".opencontinue", "agent")
    await mkdir(dir, { recursive: true })
    await writeFile(
      path.join(dir, "tester.md"),
      [
        "---",
        "description: Run tests",
        "mode: primary",
        "model: deepseek/deepseek-chat",
        "steps: 3",
        "hidden: true",
        "---",
        "You run tests.",
      ].join("\n"),
    )

    const config = loadProjectConfig(workspace)
    expect(config.agents.find((item) => item.id === "tester")).toMatchObject({
      description: "Run tests",
      mode: "primary",
      model: "deepseek/deepseek-chat",
      steps: 3,
      hidden: true,
      prompt: "You run tests.",
    })
  })

  it("reads named commands from config", async () => {
    const workspace = await makeWorkspace()
    await writeFile(
      path.join(workspace, "opencontinue.json"),
      JSON.stringify({
        commands: {
          review: {
            template: "Review $ARGUMENTS.",
            description: "Review a diff",
            agent: "plan",
            model: "claude/claude-sonnet-5-5",
          },
          broken: { description: "no template" },
          "bad name": { template: "ignored" },
        },
      }),
    )

    expect(loadProjectConfig(workspace).commands).toEqual([
      {
        name: "review",
        description: "Review a diff",
        template: "Review $ARGUMENTS.",
        agent: "plan",
        model: "claude/claude-sonnet-5-5",
      },
    ])
  })

  it("reads compaction settings with defaults", async () => {
    const workspace = await makeWorkspace()
    await writeFile(
      path.join(workspace, "opencontinue.json"),
      JSON.stringify({ compaction: { auto: false, threshold: 50000 } }),
    )
    expect(loadProjectConfig(workspace).compaction).toEqual({
      auto: false,
      threshold: 50000,
    })

    const defaults = await makeWorkspace()
    expect(loadProjectConfig(defaults).compaction).toEqual({
      auto: true,
      threshold: 100000,
    })
  })

  it("reads local MCP server definitions and skips remote ones", async () => {
    const workspace = await makeWorkspace()
    await writeFile(
      path.join(workspace, "opencontinue.json"),
      JSON.stringify({
        mcp: {
          servers: {
            files: {
              type: "local",
              command: ["node", "server.js"],
              environment: { TOKEN: "x" },
              timeout: 15000,
            },
            shorthand: {
              command: "npx",
              args: ["-y", "some-mcp"],
            },
            disabled: { command: "node", enabled: false },
            remote: {
              type: "remote",
              url: "https://example.com/mcp",
              headers: { Authorization: "Bearer x" },
            },
          },
        },
      }),
    )

    const config = loadProjectConfig(workspace)
    expect(config.mcp).toEqual([
      {
        name: "files",
        transport: "stdio",
        command: "node",
        args: ["server.js"],
        env: { TOKEN: "x" },
        timeoutMs: 15000,
      },
      {
        name: "shorthand",
        transport: "stdio",
        command: "npx",
        args: ["-y", "some-mcp"],
      },
      {
        name: "remote",
        transport: "http",
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer x" },
      },
    ])
  })

  it("expands instruction globs inside the workspace only", async () => {
    const workspace = await makeWorkspace()
    await mkdir(path.join(workspace, "docs"), { recursive: true })
    await writeFile(path.join(workspace, "docs", "a.md"), "alpha")
    await writeFile(path.join(workspace, "docs", "b.md"), "beta")
    await writeFile(
      path.join(workspace, "opencontinue.json"),
      JSON.stringify({ instructions: ["docs/*.md"] }),
    )

    const config = loadProjectConfig(workspace)
    expect(config.instructionsFiles.map((file) => path.basename(file))).toEqual([
      "a.md",
      "b.md",
    ])
    expect(config.instructions).toContain("alpha")
    expect(config.instructions).toContain("beta")
  })
})
