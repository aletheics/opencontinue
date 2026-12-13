import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"

import type { Tool } from "@opencontinue/tools"
import { z } from "zod"

import type { McpServerConfig } from "./project.js"

type RpcMessage = {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number; message?: string; data?: unknown }
}

export type McpToolInfo = {
  name: string
  description?: string
  inputSchema?: unknown
}

export type McpClientOptions = {
  timeoutMs?: number
}

/** A connected MCP server, regardless of transport. */
export interface McpConnection {
  start(): Promise<void>
  listTools(): McpToolInfo[]
  callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string>
  close(): void
}

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_STDERR = 4_000
const PROTOCOL_VERSION = "2024-11-05"

type ToolResult = {
  content?: Array<Record<string, unknown>>
  structuredContent?: unknown
  isError?: boolean
}

function formatToolResult(result: ToolResult): string {
  const parts: string[] = []
  for (const item of Array.isArray(result.content) ? result.content : []) {
    if (item.type === "text" && typeof item.text === "string") {
      parts.push(item.text)
    } else if (item.type === "image" && typeof item.mimeType === "string") {
      parts.push(`[image ${item.mimeType}]`)
    } else if (item.type === "resource" && typeof item.uri === "string") {
      parts.push(`[resource ${item.uri}]`)
    } else {
      parts.push(JSON.stringify(item))
    }
  }
  if (parts.length === 0 && result.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent, null, 2))
  }
  const output = parts.join("\n") || "(no output)"
  if (result.isError) throw new Error(output)
  return output
}

/** Minimal MCP stdio client: newline-delimited JSON-RPC 2.0. */
export class McpClient implements McpConnection {
  private child: ChildProcessWithoutNullStreams | undefined
  private readonly pending = new Map<
    number,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
      cleanup?: () => void
    }
  >()
  private buffer = ""
  private nextId = 1
  private stderr = ""
  private tools: McpToolInfo[] = []
  private started: Promise<void> | undefined
  private closed = false
  private readonly timeoutMs: number

  constructor(
    private readonly config: McpServerConfig,
    options: McpClientOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  start(): Promise<void> {
    this.started ??= this.initialize()
    return this.started
  }

  private async initialize(): Promise<void> {
    if (!this.config.command) {
      throw new Error(`MCP server ${this.config.name} has no command`)
    }
    this.child = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.config.cwd,
      env: { ...process.env, ...(this.config.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    this.child.stdout.setEncoding("utf8")
    this.child.stdout.on("data", (chunk: string) => this.consume(chunk))
    this.child.stderr.setEncoding("utf8")
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-MAX_STDERR)
    })
    this.child.on("error", (error) => this.failAll(error))
    this.child.on("exit", (code) => {
      if (!this.closed) {
        this.failAll(
          new Error(
            `MCP server ${this.config.name} exited (${
              code ?? "signal"
            })${this.stderr ? `: ${this.stderr.trim()}` : ""}`,
          ),
        )
      }
    })

    await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "opencontinue", version: "0.0.1" },
    })
    this.notify("notifications/initialized", {})
    const listed = (await this.request("tools/list", {})) as {
      tools?: McpToolInfo[]
    }
    this.tools = Array.isArray(listed.tools) ? listed.tools : []
  }

  listTools(): McpToolInfo[] {
    return this.tools
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    await this.start()
    const result = (await this.request(
      "tools/call",
      { name, arguments: args },
      signal,
    )) as ToolResult
    return formatToolResult(result)
  }

  close(): void {
    this.closed = true
    this.failAll(new Error(`MCP server ${this.config.name} closed`))
    this.child?.stdin.end()
    this.child?.kill()
    this.child = undefined
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params })
  }

  private request(
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("MCP client is closed"))
    if (signal?.aborted) return Promise.reject(new Error("Aborted"))

    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP request ${method} timed out`))
      }, this.timeoutMs)
      timer.unref?.()

      const onAbort = () => {
        const entry = this.pending.get(id)
        if (!entry) return
        this.pending.delete(id)
        clearTimeout(entry.timer)
        entry.cleanup?.()
        reject(new Error("Aborted"))
      }
      const cleanup = signal
        ? () => signal.removeEventListener("abort", onAbort)
        : undefined
      signal?.addEventListener("abort", onAbort, { once: true })

      this.pending.set(id, { resolve, reject, timer, cleanup })
      this.write({ jsonrpc: "2.0", id, method, params })
    })
  }

  private write(message: RpcMessage): void {
    this.child?.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private consume(chunk: string): void {
    this.buffer += chunk
    let boundary = this.buffer.indexOf("\n")
    while (boundary >= 0) {
      const line = this.buffer.slice(0, boundary).trim()
      this.buffer = this.buffer.slice(boundary + 1)
      boundary = this.buffer.indexOf("\n")
      if (!line) continue
      let message: RpcMessage
      try {
        message = JSON.parse(line) as RpcMessage
      } catch {
        continue
      }
      this.handle(message)
    }
  }

  private handle(message: RpcMessage): void {
    if (message.id !== undefined && !message.method) {
      const entry = this.pending.get(Number(message.id))
      if (!entry) return
      this.pending.delete(Number(message.id))
      clearTimeout(entry.timer)
      entry.cleanup?.()
      if (message.error) {
        entry.reject(
          new Error(
            `MCP error ${message.error.code ?? "?"}: ${
              message.error.message ?? "unknown"
            }`,
          ),
        )
      } else {
        entry.resolve(message.result)
      }
      return
    }

    if (message.id !== undefined && message.method) {
      // Servers may ask the client for capabilities we do not provide.
      this.write({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Method not found" },
      })
    }
  }

  private failAll(error: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      clearTimeout(entry.timer)
      entry.cleanup?.()
      entry.reject(error)
    }
  }
}

/**
 * MCP Streamable HTTP transport: JSON-RPC over POST, with either a JSON body
 * or a text/event-stream response. Legacy GET-only SSE servers are not
 * supported; point the config at a streamable HTTP endpoint.
 */
export class HttpMcpClient implements McpConnection {
  private sessionId: string | undefined
  private protocolVersion: string | undefined
  private tools: McpToolInfo[] = []
  private nextId = 1
  private started: Promise<void> | undefined
  private readonly timeoutMs: number
  private readonly url: string

  constructor(
    private readonly config: McpServerConfig,
    options: McpClientOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.url = config.url ?? ""
  }

  start(): Promise<void> {
    this.started ??= this.initialize()
    return this.started
  }

  private async initialize(): Promise<void> {
    if (!this.url) {
      throw new Error(`MCP server ${this.config.name} has no URL`)
    }
    await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "opencontinue", version: "0.0.1" },
    })
    this.notify("notifications/initialized", {})
    const listed = (await this.request("tools/list", {})) as {
      tools?: McpToolInfo[]
    }
    this.tools = Array.isArray(listed.tools) ? listed.tools : []
  }

  listTools(): McpToolInfo[] {
    return this.tools
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    await this.start()
    const result = (await this.request(
      "tools/call",
      { name, arguments: args },
      signal,
    )) as ToolResult
    return formatToolResult(result)
  }

  close(): void {
    const session = this.sessionId
    this.sessionId = undefined
    this.tools = []
    if (!session || !this.url) return
    void fetch(this.url, {
      method: "DELETE",
      headers: {
        ...(this.config.headers ?? {}),
        "mcp-session-id": session,
      },
      signal: AbortSignal.timeout(2_000),
    }).catch(() => {})
  }

  private notify(method: string, params: unknown): void {
    void this.post({ jsonrpc: "2.0", method, params }, undefined).catch(() => {})
  }

  private async request(
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const id = this.nextId++
    const message = await this.post(
      { jsonrpc: "2.0", id, method, params },
      signal,
    )
    if (message.error) {
      throw new Error(
        `MCP error ${message.error.code ?? "?"}: ${
          message.error.message ?? "unknown"
        }`,
      )
    }
    return message.result
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
      ...(this.protocolVersion
        ? { "mcp-protocol-version": this.protocolVersion }
        : {}),
      ...(this.config.headers ?? {}),
    }
  }

  private async post(
    message: RpcMessage,
    signal: AbortSignal | undefined,
  ): Promise<RpcMessage> {
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const combined = signal
      ? AbortSignal.any([signal, timeout])
      : timeout
    const response = await fetch(this.url, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(message),
      signal: combined,
    })

    const session = response.headers.get("mcp-session-id")
    if (session) this.sessionId = session
    const version = response.headers.get("mcp-protocol-version")
    if (version) this.protocolVersion = version

    if (message.id === undefined) {
      // Notifications are acknowledged with 202/204 and no body.
      if (!response.ok && response.status !== 202) {
        throw new Error(`MCP HTTP ${response.status}`)
      }
      return {}
    }
    if (!response.ok) {
      throw new Error(`MCP HTTP ${response.status}`)
    }

    const type = response.headers.get("content-type") ?? ""
    if (type.includes("text/event-stream")) {
      return await this.readSse(response, Number(message.id))
    }
    const text = await response.text()
    if (!text.trim()) throw new Error("MCP HTTP returned an empty response")
    const parsed = JSON.parse(text) as RpcMessage | RpcMessage[]
    const found = Array.isArray(parsed)
      ? parsed.find((item) => Number(item.id) === Number(message.id))
      : parsed
    if (!found) throw new Error("MCP HTTP response did not match the request")
    return found
  }

  private async readSse(
    response: Response,
    id: number,
  ): Promise<RpcMessage> {
    if (!response.body) throw new Error("MCP SSE response had no body")
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""

    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let boundary = buffer.indexOf("\n\n")
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          boundary = buffer.indexOf("\n\n")
          const data = block
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n")
          if (!data) continue
          let message: RpcMessage | RpcMessage[]
          try {
            message = JSON.parse(data) as RpcMessage | RpcMessage[]
          } catch {
            continue
          }
          const found = Array.isArray(message)
            ? message.find((item) => Number(item.id) === id)
            : Number(message.id) === id
              ? message
              : undefined
          if (found) {
            await reader.cancel().catch(() => {})
            return found
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
    throw new Error("MCP SSE response ended without a matching reply")
  }
}

function sanitize(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]+/g, "_")
}

function mcpTool(
  server: string,
  client: McpConnection,
  info: McpToolInfo,
): Tool {
  const name = `mcp__${sanitize(server)}__${sanitize(info.name)}`
  return {
    name,
    description: `[MCP ${server}] ${info.description ?? info.name}`,
    capability: "execute",
    input: z.object({}).passthrough(),
    parameters:
      info.inputSchema ?? {
        type: "object",
        properties: {},
        additionalProperties: true,
      },
    async execute(raw, context) {
      if (context.signal?.aborted) throw new Error("Aborted")
      const args =
        typeof raw === "object" && raw !== null
          ? (raw as Record<string, unknown>)
          : {}
      return client.callTool(info.name, args, context.signal)
    },
  }
}

/**
 * Owns the MCP servers. `start` connects in parallel and never rejects;
 * failures are reported through `errors` so one bad server cannot block chat.
 */
export class McpManager {
  private readonly clients: Array<{ server: string; client: McpConnection }> = []
  private tools: Tool[] = []
  private startPromise: Promise<void> | undefined
  readonly errors: string[] = []

  constructor(private readonly servers: readonly McpServerConfig[]) {}

  start(): Promise<void> {
    this.startPromise ??= (async () => {
      const results = await Promise.all(
        this.servers.map(async (config) => {
          const client: McpConnection =
            config.url !== undefined || config.transport === "http"
              ? new HttpMcpClient(config)
              : new McpClient(config)
          try {
            await client.start()
            return { config, client }
          } catch (error) {
            client.close()
            this.errors.push(
              `${config.name}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            )
            return undefined
          }
        }),
      )

      const used = new Set<string>()
      const tools: Tool[] = []
      for (const result of results) {
        if (!result) continue
        this.clients.push({
          server: result.config.name,
          client: result.client,
        })
        for (const info of result.client.listTools()) {
          const tool = mcpTool(result.config.name, result.client, info)
          let name = tool.name
          let suffix = 2
          while (used.has(name)) name = `${tool.name}_${suffix++}`
          used.add(name)
          tools.push({ ...tool, name })
        }
      }
      this.tools = tools
    })()
    return this.startPromise
  }

  list(): Tool[] {
    return this.tools
  }

  async close(): Promise<void> {
    for (const { client } of this.clients) client.close()
    this.clients.length = 0
    this.tools = []
  }

  errorSummary(): string | undefined {
    return this.errors.length > 0 ? this.errors.join("; ") : undefined
  }
}

export function createMcpManager(
  servers: readonly McpServerConfig[],
): McpManager {
  return new McpManager(servers)
}
