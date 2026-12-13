import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { once } from "node:events"
import { fileURLToPath } from "node:url"

import { afterEach, describe, expect, it } from "vitest"

import { createMcpManager, type McpManager } from "./mcp.js"

const fixture = fileURLToPath(new URL("./fixtures/mcp-server.mjs", import.meta.url))
const managers: McpManager[] = []
const servers: Server[] = []

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.close()))
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        }),
    ),
  )
})

function mcpReply(message: Record<string, unknown>): Record<string, unknown> {
  if (message.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "remote", version: "1.0.0" },
      },
    }
  }
  if (message.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: {
        tools: [
          {
            name: "lookup",
            description: "Look something up",
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"],
            },
          },
        ],
      },
    }
  }
  if (message.method === "tools/call") {
    const params = message.params as { arguments?: { query?: string } }
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: {
        content: [{ type: "text", text: `found ${params.arguments?.query ?? ""}` }],
      },
    }
  }
  return {
    jsonrpc: "2.0",
    id: message.id,
    error: { code: -32601, message: "method not found" },
  }
}

async function serve(
  handler: (body: Record<string, unknown>, headers: Record<string, string | string[] | undefined>, response: import("node:http").ServerResponse) => void,
): Promise<string> {
  const server = createServer((request, response) => {
    let raw = ""
    request.on("data", (chunk) => {
      raw += chunk
    })
    request.on("end", () => {
      try {
        handler(JSON.parse(raw || "{}") as Record<string, unknown>, request.headers, response)
      } catch {
        response.statusCode = 400
        response.end()
      }
    })
  })
  servers.push(server)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return `http://127.0.0.1:${address.port}/mcp`
}

async function serveLegacySse(): Promise<string> {
  let stream: import("node:http").ServerResponse | undefined
  const server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/sse") {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      })
      stream = response
      response.write("event: endpoint\ndata: /messages?sessionId=abc\n\n")
      return
    }
    if (request.method === "POST" && request.url?.startsWith("/messages")) {
      let raw = ""
      request.on("data", (chunk) => {
        raw += chunk
      })
      request.on("end", () => {
        const message = JSON.parse(raw || "{}") as Record<string, unknown>
        response.statusCode = 202
        response.end()
        if (message.id !== undefined) {
          stream?.write(
            `event: message\ndata: ${JSON.stringify(mcpReply(message))}\n\n`,
          )
        }
      })
      return
    }
    response.statusCode = 404
    response.end()
  })
  servers.push(server)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return `http://127.0.0.1:${address.port}/sse`
}

function remote(name: string, url: string): McpManager {
  const created = createMcpManager([{ name, transport: "http", url }])
  managers.push(created)
  return created
}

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
    expect(tools.map((tool) => tool.name)).toEqual([
      "mcp__fixture__echo",
      "mcp__fixture__list_resources",
      "mcp__fixture__read_resource",
      "mcp__fixture__list_prompts",
      "mcp__fixture__get_prompt",
    ])
    expect(tools[0]).toMatchObject({
      description: expect.stringContaining("Echo text back"),
      parameters: expect.objectContaining({ type: "object" }),
    })

    const context = { workspace: process.cwd(), sessionId: "test" }
    expect(await tools[0]!.execute({ text: "hello" }, context)).toBe(
      "echo: hello",
    )

    const byName = new Map(tools.map((tool) => [tool.name, tool]))
    expect(
      await byName.get("mcp__fixture__list_resources")!.execute({}, context),
    ).toContain("file://readme")
    expect(
      await byName
        .get("mcp__fixture__read_resource")!
        .execute({ uri: "file://readme" }, context),
    ).toBe("hello resource")
    expect(
      await byName.get("mcp__fixture__list_prompts")!.execute({}, context),
    ).toContain("summarize")
    expect(
      await byName.get("mcp__fixture__get_prompt")!.execute(
        { name: "summarize", arguments: { topic: "tests" } },
        context,
      ),
    ).toContain("user: Summarize tests")
  })

  it("connects to a streamable HTTP server and sends the session id", async () => {
    const seen: Array<Record<string, string | string[] | undefined>> = []
    const url = await serve((body, headers, response) => {
      seen.push(headers)
      response.setHeader("content-type", "application/json")
      response.setHeader("mcp-session-id", "session-1")
      response.end(JSON.stringify(mcpReply(body)))
    })

    const mcp = remote("remote", url)
    await mcp.start()
    const tools = mcp.list()
    expect(tools.map((tool) => tool.name)).toEqual(["mcp__remote__lookup"])

    const output = await tools[0]!.execute(
      { query: "weather" },
      { workspace: process.cwd(), sessionId: "test" },
    )
    expect(output).toBe("found weather")
    expect(seen.at(-1)?.["mcp-session-id"]).toBe("session-1")
  })

  it("reads tool results from an SSE response", async () => {
    const url = await serve((body, _headers, response) => {
      if (body.method === "tools/call") {
        response.writeHead(200, { "content-type": "text/event-stream" })
        response.write(`event: message\ndata: ${JSON.stringify(mcpReply(body))}\n\n`)
        response.end()
        return
      }
      response.setHeader("content-type", "application/json")
      response.end(JSON.stringify(mcpReply(body)))
    })

    const mcp = remote("sse", url)
    await mcp.start()
    const output = await mcp.list()[0]!.execute(
      { query: "docs" },
      { workspace: process.cwd(), sessionId: "test" },
    )
    expect(output).toBe("found docs")
  })

  it("connects through the legacy SSE transport", async () => {
    const url = await serveLegacySse()
    const mcp = createMcpManager([
      { name: "legacy", transport: "sse", url },
    ])
    managers.push(mcp)
    await mcp.start()

    const tools = mcp.list()
    expect(tools.map((tool) => tool.name)).toEqual(["mcp__legacy__lookup"])
    expect(
      await tools[0]!.execute(
        { query: "legacy" },
        { workspace: process.cwd(), sessionId: "test" },
      ),
    ).toBe("found legacy")
  })

  it("reports an unreachable HTTP server", async () => {
    const mcp = remote("down", "http://127.0.0.1:1/mcp")
    await mcp.start()
    expect(mcp.list()).toEqual([])
    expect(mcp.errorSummary()).toContain("down")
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
