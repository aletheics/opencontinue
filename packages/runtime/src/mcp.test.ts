import { fileURLToPath } from "node:url"

import { afterEach, describe, expect, it } from "vitest"

import { createMcpManager, type McpManager } from "./mcp.js"

const fixture = fileURLToPath(new URL("./fixtures/mcp-server.mjs", import.meta.url))
const managers: McpManager[] = []

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.close()))
})

function manager(): McpManager {
  const created = createMcpManager([
    {
      name: "fixture",
      command: process.execPath,
      args: [fixture],
    },
  ])
  managers.push(created)
  return created
}

describe("MCP", () => {
  it("connects, lists tools, and calls one", async () => {
    const mcp = manager()
    await mcp.start()

    const tools = mcp.list()
    expect(tools.map((tool) => tool.name)).toEqual(["mcp__fixture__echo"])
    expect(tools[0]).toMatchObject({
      description: expect.stringContaining("Echo text back"),
      parameters: expect.objectContaining({ type: "object" }),
    })

    const output = await tools[0]!.execute(
      { text: "hello" },
      { workspace: process.cwd(), sessionId: "test" },
    )
    expect(output).toBe("echo: hello")
  })

  it("reports a failed server without blocking other startup", async () => {
    const created = createMcpManager([
      {
        name: "missing",
        command: process.execPath,
        args: ["--definitely-not-a-flag"],
      },
    ])
    managers.push(created)
    await created.start()

    expect(created.list()).toEqual([])
    expect(created.errorSummary()).toContain("missing")
  })
})
