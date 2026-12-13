#!/usr/bin/env node

// A deliberately small MCP stdio server for tests: one echo tool.

let buffer = ""

process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  buffer += chunk
  let boundary = buffer.indexOf("\n")
  while (boundary >= 0) {
    const line = buffer.slice(0, boundary).trim()
    buffer = buffer.slice(boundary + 1)
    boundary = buffer.indexOf("\n")
    if (!line) continue
    try {
      handle(JSON.parse(line))
    } catch {
      // Ignore malformed frames.
    }
  }
})

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function handle(message) {
  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1.0.0" },
      },
    })
    return
  }
  if (message.method === "notifications/initialized") return
  if (message.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        tools: [
          {
            name: "echo",
            description: "Echo text back",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
            },
          },
        ],
      },
    })
    return
  }
  if (message.method === "tools/call") {
    const params = message.params ?? {}
    const args = params.arguments ?? {}
    if (params.name !== "echo") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32602, message: `unknown tool ${params.name}` },
      })
      return
    }
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        content: [{ type: "text", text: `echo: ${args.text ?? ""}` }],
      },
    })
    return
  }
  if (message.id !== undefined) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: "method not found" },
    })
  }
}
