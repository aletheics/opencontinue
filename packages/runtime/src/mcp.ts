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

export type McpResourceInfo = {
  uri: string
  name?: string
  description?: string
  mimeType?: string
}

export type McpPromptInfo = {
  name: string
  description?: string
  arguments?: Array<{
    name: string
    description?: string
    required?: boolean
  }>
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
  hasResources(): boolean
  listResources(signal?: AbortSignal): Promise<McpResourceInfo[]>
  readResource(uri: string, signal?: AbortSignal): Promise<string>
  hasPrompts(): boolean
  listPrompts(signal?: AbortSignal): Promise<McpPromptInfo[]>
  getPrompt(
    name: string,
    args: Record<string, string>,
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

function formatResources(resources: McpResourceInfo[]): string {
  if (resources.length === 0) return "No resources."
  return resources
    .map(
      (resource) =>
        `${resource.uri} — ${resource.name ?? resource.uri}${
          resource.mimeType ? ` (${resource.mimeType})` : ""
        }${resource.description ? `\n  ${resource.description}` : ""}`,
    )
    .join("\n")
}

function formatResourceContents(result: {
  contents?: Array<Record<string, unknown>>
}): string {
  const parts: string[] = []
  for (const item of Array.isArray(result.contents) ? result.contents : []) {
    if (typeof item.text === "string") {
      parts.push(item.text)
    } else if (typeof item.blob === "string") {
      parts.push(
        `[binary ${typeof item.mimeType === "string" ? item.mimeType : "data"}, ${item.blob.length} base64 bytes]`,
      )
    } else {
      parts.push(JSON.stringify(item))
    }
  }
  return parts.join("\n\n") || "(empty resource)"
}

function formatPrompts(prompts: McpPromptInfo[]): string {
  if (prompts.length === 0) return "No prompts."
  return prompts
    .map((prompt) => {
      const args = (prompt.arguments ?? [])
        .map((arg) => `${arg.name}${arg.required ? " (required)" : ""}`)
        .join(", ")
      return `${prompt.name} — ${prompt.description ?? "prompt"}${
        args ? `\n  args: ${args}` : ""
      }`
    })
    .join("\n")
}

function formatPrompt(result: {
  description?: string
  messages?: Array<Record<string, unknown>>
}): string {
  const messages = Array.isArray(result.messages) ? result.messages : []
  const body = messages
    .map((message) => {
      const content = (message.content ?? {}) as Record<string, unknown>
      const role = typeof message.role === "string" ? message.role : "user"
      if (content.type === "text" && typeof content.text === "string") {
        return `${role}: ${content.text}`
      }
      if (content.type === "image" && typeof content.mimeType === "string") {
        return `${role}: [image ${content.mimeType}]`
      }
      if (content.type === "resource" && typeof content.uri === "string") {
        return `${role}: [resource ${content.uri}]`
      }
      return `${role}: ${JSON.stringify(content)}`
    })
    .join("\n\n")
  return [
    result.description ? `Prompt: ${result.description}` : undefined,
    body,
  ]
    .filter(Boolean)
    .join("\n\n") || "(empty prompt)"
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
  private resourcesFlag = false
  private promptsFlag = false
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

    const initialized = (await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "opencontinue", version: "0.0.1" },
    })) as {
      capabilities?: { resources?: unknown; prompts?: unknown }
    }
    this.resourcesFlag = Boolean(initialized?.capabilities?.resources)
    this.promptsFlag = Boolean(initialized?.capabilities?.prompts)
    this.notify("notifications/initialized", {})
    const listed = (await this.request("tools/list", {})) as {
      tools?: McpToolInfo[]
    }
    this.tools = Array.isArray(listed.tools) ? listed.tools : []
  }

  listTools(): McpToolInfo[] {
    return this.tools
  }

  hasResources(): boolean {
    return this.resourcesFlag
  }

  hasPrompts(): boolean {
    return this.promptsFlag
  }

  async listResources(signal?: AbortSignal): Promise<McpResourceInfo[]> {
    await this.start()
    const result = (await this.request("resources/list", {}, signal)) as {
      resources?: McpResourceInfo[]
    }
    return Array.isArray(result.resources) ? result.resources : []
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<string> {
    await this.start()
    const result = (await this.request(
      "resources/read",
      { uri },
      signal,
    )) as { contents?: Array<Record<string, unknown>> }
    return formatResourceContents(result)
  }

  async listPrompts(signal?: AbortSignal): Promise<McpPromptInfo[]> {
    await this.start()
    const result = (await this.request("prompts/list", {}, signal)) as {
      prompts?: McpPromptInfo[]
    }
    return Array.isArray(result.prompts) ? result.prompts : []
  }

  async getPrompt(
    name: string,
    args: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<string> {
    await this.start()
    const result = (await this.request(
      "prompts/get",
      { name, arguments: args },
      signal,
    )) as { description?: string; messages?: Array<Record<string, unknown>> }
    return formatPrompt(result)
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
  private resourcesFlag = false
  private promptsFlag = false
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
    const initialized = (await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "opencontinue", version: "0.0.1" },
    })) as {
      capabilities?: { resources?: unknown; prompts?: unknown }
    }
    this.resourcesFlag = Boolean(initialized?.capabilities?.resources)
    this.promptsFlag = Boolean(initialized?.capabilities?.prompts)
    this.notify("notifications/initialized", {})
    const listed = (await this.request("tools/list", {})) as {
      tools?: McpToolInfo[]
    }
    this.tools = Array.isArray(listed.tools) ? listed.tools : []
  }

  listTools(): McpToolInfo[] {
    return this.tools
  }

  hasResources(): boolean {
    return this.resourcesFlag
  }

  hasPrompts(): boolean {
    return this.promptsFlag
  }

  async listResources(signal?: AbortSignal): Promise<McpResourceInfo[]> {
    await this.start()
    const result = (await this.request("resources/list", {}, signal)) as {
      resources?: McpResourceInfo[]
    }
    return Array.isArray(result.resources) ? result.resources : []
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<string> {
    await this.start()
    const result = (await this.request(
      "resources/read",
      { uri },
      signal,
    )) as { contents?: Array<Record<string, unknown>> }
    return formatResourceContents(result)
  }

  async listPrompts(signal?: AbortSignal): Promise<McpPromptInfo[]> {
    await this.start()
    const result = (await this.request("prompts/list", {}, signal)) as {
      prompts?: McpPromptInfo[]
    }
    return Array.isArray(result.prompts) ? result.prompts : []
  }

  async getPrompt(
    name: string,
    args: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<string> {
    await this.start()
    const result = (await this.request(
      "prompts/get",
      { name, arguments: args },
      signal,
    )) as { description?: string; messages?: Array<Record<string, unknown>> }
    return formatPrompt(result)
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

/**
 * Legacy MCP SSE transport: a long-lived GET stream carries an `endpoint`
 * event and every JSON-RPC reply; requests are POSTed to that endpoint.
 */
export class SseMcpClient implements McpConnection {
  private endpoint: string | undefined
  private readonly pending = new Map<
    number,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
      cleanup?: () => void
    }
  >()
  private streamController: AbortController | undefined
  private resolveEndpoint: (() => void) | undefined
  private rejectEndpoint: ((error: Error) => void) | undefined
  private tools: McpToolInfo[] = []
  private resourcesFlag = false
  private promptsFlag = false
  private started: Promise<void> | undefined
  private nextId = 1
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
    await this.openStream()
    const initialized = (await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "opencontinue", version: "0.0.1" },
    })) as { capabilities?: { resources?: unknown; prompts?: unknown } }
    this.resourcesFlag = Boolean(initialized?.capabilities?.resources)
    this.promptsFlag = Boolean(initialized?.capabilities?.prompts)
    this.notify("notifications/initialized", {})
    const listed = (await this.request("tools/list", {})) as {
      tools?: McpToolInfo[]
    }
    this.tools = Array.isArray(listed.tools) ? listed.tools : []
  }

  listTools(): McpToolInfo[] {
    return this.tools
  }

  hasResources(): boolean {
    return this.resourcesFlag
  }

  hasPrompts(): boolean {
    return this.promptsFlag
  }

  async listResources(signal?: AbortSignal): Promise<McpResourceInfo[]> {
    await this.start()
    const result = (await this.request("resources/list", {}, signal)) as {
      resources?: McpResourceInfo[]
    }
    return Array.isArray(result.resources) ? result.resources : []
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<string> {
    await this.start()
    const result = (await this.request(
      "resources/read",
      { uri },
      signal,
    )) as { contents?: Array<Record<string, unknown>> }
    return formatResourceContents(result)
  }

  async listPrompts(signal?: AbortSignal): Promise<McpPromptInfo[]> {
    await this.start()
    const result = (await this.request("prompts/list", {}, signal)) as {
      prompts?: McpPromptInfo[]
    }
    return Array.isArray(result.prompts) ? result.prompts : []
  }

  async getPrompt(
    name: string,
    args: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<string> {
    await this.start()
    const result = (await this.request(
      "prompts/get",
      { name, arguments: args },
      signal,
    )) as { description?: string; messages?: Array<Record<string, unknown>> }
    return formatPrompt(result)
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
    this.streamController?.abort()
    this.streamController = undefined
    this.endpoint = undefined
    this.tools = []
    this.failAll(new Error(`MCP server ${this.config.name} closed`))
  }

  private openStream(): Promise<void> {
    if (this.endpoint) return Promise.resolve()
    const controller = new AbortController()
    this.streamController = controller

    return new Promise<void>((resolve, reject) => {
      this.resolveEndpoint = resolve
      this.rejectEndpoint = reject
      void (async () => {
        try {
          const response = await fetch(this.url, {
            headers: {
              accept: "text/event-stream",
              ...(this.config.headers ?? {}),
            },
            signal: controller.signal,
          })
          if (!response.ok || !response.body) {
            throw new Error(`MCP SSE HTTP ${response.status}`)
          }
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ""
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let boundary = buffer.indexOf("\n\n")
            while (boundary >= 0) {
              const block = buffer.slice(0, boundary)
              buffer = buffer.slice(boundary + 2)
              boundary = buffer.indexOf("\n\n")
              this.handleSseBlock(block)
            }
          }
        } catch (error) {
          const failure =
            error instanceof Error ? error : new Error(String(error))
          this.rejectEndpoint?.(failure)
          this.rejectEndpoint = undefined
          this.failAll(failure)
        }
      })()
    })
  }

  private handleSseBlock(block: string): void {
    let event = "message"
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim()
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart())
    }
    if (data.length === 0) return

    if (event === "endpoint") {
      try {
        this.endpoint = new URL(data.join("\n"), this.url).toString()
      } catch {
        return
      }
      this.resolveEndpoint?.()
      this.resolveEndpoint = undefined
      this.rejectEndpoint = undefined
      return
    }

    let parsed: RpcMessage | RpcMessage[]
    try {
      parsed = JSON.parse(data.join("\n")) as RpcMessage | RpcMessage[]
    } catch {
      return
    }
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      if (message.id !== undefined && !message.method) {
        const entry = this.pending.get(Number(message.id))
        if (!entry) continue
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
      } else if (message.id !== undefined && message.method && this.endpoint) {
        void this.post(
          {
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: "Method not found" },
          },
          undefined,
        ).catch(() => {})
      }
    }
  }

  private notify(method: string, params: unknown): void {
    void this.post({ jsonrpc: "2.0", method, params }, undefined).catch(() => {})
  }

  private request(
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.endpoint) {
      return Promise.reject(new Error("MCP SSE endpoint is not ready"))
    }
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
      void this.post({ jsonrpc: "2.0", id, method, params }, signal).catch(
        (error) => {
          const entry = this.pending.get(id)
          if (!entry) return
          this.pending.delete(id)
          clearTimeout(entry.timer)
          entry.cleanup?.()
          reject(error instanceof Error ? error : new Error(String(error)))
        },
      )
    })
  }

  private async post(
    message: RpcMessage,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const endpoint = this.endpoint
    if (!endpoint) throw new Error("MCP SSE endpoint is not ready")
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.config.headers ?? {}),
      },
      body: JSON.stringify(message),
      signal: combined,
    })
    if (!response.ok && response.status !== 202) {
      throw new Error(`MCP SSE POST ${response.status}`)
    }
    // Legacy SSE servers answer on the stream, not in this body.
    await response.body?.cancel().catch(() => {})
  }

  private failAll(error: Error): void {
    this.rejectEndpoint?.(error)
    this.rejectEndpoint = undefined
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      clearTimeout(entry.timer)
      entry.cleanup?.()
      entry.reject(error)
    }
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

/** Resource and prompt tools for a server that advertises the capabilities. */
function capabilityTools(server: string, client: McpConnection): Tool[] {
  const prefix = `mcp__${sanitize(server)}__`
  const tools: Tool[] = []

  if (client.hasResources()) {
    tools.push({
      name: `${prefix}list_resources`,
      description: `[MCP ${server}] List available resources (files, documents, records).`,
      capability: "execute",
      input: z.object({}),
      parameters: { type: "object", properties: {} },
      async execute(_raw, context) {
        return formatResources(await client.listResources(context.signal))
      },
    })
    tools.push({
      name: `${prefix}read_resource`,
      description: `[MCP ${server}] Read a resource by URI from list_resources.`,
      capability: "execute",
      input: z.object({
        uri: z.string().min(1).describe("Resource URI"),
      }),
      parameters: {
        type: "object",
        properties: { uri: { type: "string" } },
        required: ["uri"],
      },
      async execute(raw, context) {
        const { uri } = raw as { uri: string }
        return client.readResource(uri, context.signal)
      },
    })
  }

  if (client.hasPrompts()) {
    tools.push({
      name: `${prefix}list_prompts`,
      description: `[MCP ${server}] List reusable prompt templates and their arguments.`,
      capability: "execute",
      input: z.object({}),
      parameters: { type: "object", properties: {} },
      async execute(_raw, context) {
        return formatPrompts(await client.listPrompts(context.signal))
      },
    })
    tools.push({
      name: `${prefix}get_prompt`,
      description: `[MCP ${server}] Render a prompt template from list_prompts with arguments.`,
      capability: "execute",
      input: z.object({
        name: z.string().min(1).describe("Prompt name"),
        arguments: z
          .record(z.string())
          .optional()
          .describe("Argument values keyed by name"),
      }),
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" },
          arguments: {
            type: "object",
            additionalProperties: { type: "string" },
          },
        },
        required: ["name"],
      },
      async execute(raw, context) {
        const { name, arguments: args } = raw as {
          name: string
          arguments?: Record<string, string>
        }
        return client.getPrompt(name, args ?? {}, context.signal)
      },
    })
  }

  return tools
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
            config.transport === "sse"
              ? new SseMcpClient(config)
              : config.url !== undefined || config.transport === "http"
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
        const candidates = [
          ...result.client
            .listTools()
            .map((info) => mcpTool(result.config.name, result.client, info)),
          ...capabilityTools(result.config.name, result.client),
        ]
        for (const tool of candidates) {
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
