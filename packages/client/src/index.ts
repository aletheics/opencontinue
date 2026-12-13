import {
  SessionEvent as SessionEventSchema,
  type AgentsResponse,
  type BackgroundCommandResponse,
  type CommandsResponse,
  type BackgroundTaskSnapshot,
  type BackgroundTasksResponse,
  type PermissionMode,
  type PermissionPolicy,
  type ReasoningEffort,
  type SessionEvent,
  type SessionExport,
  type ModelsResponse,
  type RevertSessionResponse,
  type SessionSnapshot,
  type SessionSummary,
  type SkillsResponse,
  type StopTaskResponse,
  type WorkspaceFilesResponse,
} from "@opencontinue/protocol"

export type FetchLike = typeof fetch

export type ClientEventProblem = {
  kind: "invalid-json" | "invalid-event"
  message: string
  data: string
}

export type ClientConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "closed"

export type ClientOptions = {
  baseUrl: string
  fetch?: FetchLike
  reconnectDelayMs?: number
  /** Bearer token for a local server that requires authentication. */
  token?: string
  /** Receives malformed SSE frames without interrupting the subscription. */
  onEventProblem?: (problem: ClientEventProblem) => void
  /** Reports the stream lifecycle for connection chrome. */
  onConnectionState?: (state: ClientConnectionState) => void
}

export type SessionEventListener = (event: SessionEvent) => void

export type SessionSubscription = {
  /** Resolves after the first SSE connection is established. */
  ready: Promise<void>
  close(): void
}

export type SessionSelection = {
  agent?: string
  model?: string
}

export interface OpenContinueClient {
  readonly baseUrl: string
  health(sessionId?: string): Promise<{
    ok: boolean
    permissionMode?: PermissionMode
    permissions?: PermissionPolicy
    reasoningEffort?: ReasoningEffort
    reasoningEfforts?: readonly ReasoningEffort[]
    agent?: string
    model?: string
  }>
  listSessions(options?: {
    includeArchived?: boolean
  }): Promise<SessionSummary[]>
  /** Rename a session, when the transport supports it. */
  renameSession?(sessionId: string, title: string): Promise<SessionSnapshot>
  /** Archive or restore a session, when the transport supports it. */
  archiveSession?(
    sessionId: string,
    archived?: boolean,
  ): Promise<SessionSnapshot>
  /** Delete a session and its events, when the transport supports it. */
  deleteSession?(sessionId: string): Promise<void>
  /** Export a session and its events. */
  exportSession?(sessionId: string): Promise<SessionExport>
  /** Import an exported session as a new session. */
  importSession?(data: SessionExport): Promise<SessionSnapshot>
  createSession(
    title?: string,
    selection?: SessionSelection,
  ): Promise<SessionSnapshot>
  getSession(sessionId: string): Promise<SessionSnapshot>
  /** List paths in the server's workspace for @file completion. */
  workspaceFiles?(options?: {
    includeDirectories?: boolean
    limit?: number
  }): Promise<string[]>
  sendMessage(
    sessionId: string,
    text: string,
    selection?: SessionSelection,
  ): Promise<void>
  /** Run a user-typed shell command without a model turn, when supported. */
  runShell?(sessionId: string, command: string): Promise<void>
  abort(sessionId: string): Promise<void>
  /** Summarize the conversation and compact later model context. */
  compactSession?(
    sessionId: string,
  ): Promise<{ summary: string; uptoSeq: number }>
  /** Restore the latest user prompt and hide that turn from context. */
  revertSession?(
    sessionId: string,
    atSeq?: number,
  ): Promise<RevertSessionResponse>
  /** Answer a pending structured question. */
  answerQuestion?(
    sessionId: string,
    requestId: string,
    answers: string[],
    cancelled?: boolean,
  ): Promise<void>
  resolvePermission(
    sessionId: string,
    requestId: string,
    reply: boolean | "once" | "always" | "reject" | {
      decision: "once" | "always" | "reject"
      message?: string
    },
  ): Promise<void>
  /** List selectable agents, when the transport exposes them. */
  listAgents?(): Promise<AgentsResponse>
  /** List discovered skills, when the transport exposes them. */
  listSkills?(): Promise<SkillsResponse>
  /** List models the transport's provider reports. */
  listModels?(): Promise<ModelsResponse>
  /** List project slash commands with their templates. */
  listCommands?(): Promise<CommandsResponse>
  /** Select an agent for a session. */
  setAgent?(sessionId: string, agent: string): Promise<void>
  /** Select a model reference for a session. */
  setModel?(sessionId: string, model: string): Promise<void>
  /** Local transports can change the runtime policy; HTTP transports may not. */
  setPermissionMode?(mode: PermissionMode): Promise<void> | void
  /** Remember one tool for the current session, when the transport supports it. */
  allowToolForSession?(sessionId: string, tool: string): Promise<void> | void
  /** Change the provider reasoning effort when the transport supports it. */
  setReasoningEffort?(effort: ReasoningEffort): Promise<void> | void
  /** Copy a session through a sequence into a new session. */
  forkSession?(
    sessionId: string,
    atSeq?: number,
    title?: string,
  ): Promise<SessionSnapshot>
  /** List background shell tasks owned by the transport. */
  listTasks?(sessionId: string): Promise<BackgroundTaskSnapshot[]>
  /** Stop a running background task. */
  stopTask?(sessionId: string, taskId: string): Promise<boolean>
  /** Move the session's running foreground command into the task list. */
  background?(sessionId: string): Promise<boolean>
  subscribe(
    sessionId: string,
    after: number,
    listener: SessionEventListener,
  ): SessionSubscription
  close(): void
}

export class ClientHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`OpenContinue request failed: ${status} ${body}`)
    this.name = "ClientHttpError"
  }
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "")
}

function sseData(block: string): string | null {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
  return data.length > 0 ? data : null
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

/**
 * HTTP/SSE implementation of the session contract.
 *
 * The client owns reconnects and replay cursors. Callers subscribe once and
 * receive every durable event after `after`, in order, with no duplicates.
 */
export class HttpSessionClient implements OpenContinueClient {
  readonly baseUrl: string
  private readonly fetchImpl: FetchLike
  private readonly reconnectDelayMs: number
  private readonly token: string | undefined
  private readonly onEventProblem:
    | ((problem: ClientEventProblem) => void)
    | undefined
  private readonly onConnectionState:
    | ((state: ClientConnectionState) => void)
    | undefined
  private readonly closeController = new AbortController()
  private readonly subscriptions = new Set<AbortController>()
  private closed = false

  constructor(options: ClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    // Web IDL fetch must keep its global receiver; calling a stored reference
    // as an object method throws "Illegal invocation" in browsers.
    this.fetchImpl = options.fetch ?? fetch.bind(globalThis)
    this.reconnectDelayMs = Math.max(10, options.reconnectDelayMs ?? 500)
    this.token = options.token
    this.onEventProblem = options.onEventProblem
    this.onConnectionState = options.onConnectionState
  }

  async health(sessionId?: string): Promise<{
    ok: boolean
    permissionMode?: PermissionMode
    permissions?: PermissionPolicy
    reasoningEffort?: ReasoningEffort
    reasoningEfforts?: readonly ReasoningEffort[]
    agent?: string
    model?: string
  }> {
    const query = sessionId
      ? `?sessionId=${encodeURIComponent(sessionId)}`
      : ""
    return this.request(`/health${query}`)
  }

  async listAgents(): Promise<AgentsResponse> {
    return this.request("/v1/agents")
  }

  async listSkills(): Promise<SkillsResponse> {
    return this.request("/v1/skills")
  }

  async listModels(): Promise<ModelsResponse> {
    return this.request("/v1/models")
  }

  async listCommands(): Promise<CommandsResponse> {
    return this.request("/v1/commands")
  }

  async setAgent(sessionId: string, agent: string): Promise<void> {
    await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/agent`, {
      method: "POST",
      body: JSON.stringify({ agent }),
    })
  }

  async setModel(sessionId: string, model: string): Promise<void> {
    await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/model`, {
      method: "POST",
      body: JSON.stringify({ model }),
    })
  }

  async setReasoningEffort(effort: ReasoningEffort): Promise<void> {
    await this.request("/v1/reasoning", {
      method: "POST",
      body: JSON.stringify({ effort }),
    })
  }

  async forkSession(
    sessionId: string,
    atSeq?: number,
    title?: string,
  ): Promise<SessionSnapshot> {
    return this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/fork`, {
      method: "POST",
      body: JSON.stringify({
        ...(atSeq === undefined ? {} : { atSeq }),
        ...(title === undefined ? {} : { title }),
      }),
    })
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.request("/v1/permission-mode", {
      method: "POST",
      body: JSON.stringify({ mode }),
    })
  }

  async allowToolForSession(sessionId: string, tool: string): Promise<void> {
    await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/permissions/allow`, {
      method: "POST",
      body: JSON.stringify({ tool }),
    })
  }

  async listSessions(
    options: { includeArchived?: boolean } = {},
  ): Promise<SessionSummary[]> {
    return this.request(
      `/v1/sessions${options.includeArchived ? "?archived=1" : ""}`,
    )
  }

  async renameSession(
    sessionId: string,
    title: string,
  ): Promise<SessionSnapshot> {
    return this.request(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    })
  }

  async archiveSession(
    sessionId: string,
    archived = true,
  ): Promise<SessionSnapshot> {
    return this.request(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      body: JSON.stringify({ archived }),
    })
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    })
  }

  async exportSession(sessionId: string): Promise<SessionExport> {
    return this.request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/export`,
    )
  }

  async importSession(data: SessionExport): Promise<SessionSnapshot> {
    return this.request("/v1/sessions/import", {
      method: "POST",
      body: JSON.stringify(data),
    })
  }

  async createSession(
    title?: string,
    selection: SessionSelection = {},
  ): Promise<SessionSnapshot> {
    return this.request("/v1/sessions", {
      method: "POST",
      body: JSON.stringify({
        ...(title === undefined ? {} : { title }),
        ...(selection.agent === undefined ? {} : { agent: selection.agent }),
        ...(selection.model === undefined ? {} : { model: selection.model }),
      }),
    })
  }

  async getSession(sessionId: string): Promise<SessionSnapshot> {
    return this.request(`/v1/sessions/${encodeURIComponent(sessionId)}`)
  }

  async listTasks(sessionId: string): Promise<BackgroundTaskSnapshot[]> {
    const response = await this.request<BackgroundTasksResponse>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/tasks`,
    )
    return response.tasks
  }

  async background(sessionId: string): Promise<boolean> {
    const response = await this.request<BackgroundCommandResponse>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/background`,
      { method: "POST", body: "{}" },
    )
    return response.backgrounded
  }

  async stopTask(sessionId: string, taskId: string): Promise<boolean> {
    const response = await this.request<StopTaskResponse>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/tasks/${encodeURIComponent(taskId)}/stop`,
      { method: "POST", body: "{}" },
    )
    return response.stopped
  }

  async workspaceFiles(options: {
    includeDirectories?: boolean
    limit?: number
  } = {}): Promise<string[]> {
    const query = new URLSearchParams()
    if (options.includeDirectories) query.set("directories", "1")
    if (options.limit !== undefined) query.set("limit", String(options.limit))
    const suffix = query.size > 0 ? `?${query.toString()}` : ""
    const response = await this.request<WorkspaceFilesResponse>(
      `/v1/workspace/files${suffix}`,
    )
    return response.files
  }

  async sendMessage(
    sessionId: string,
    text: string,
    selection: SessionSelection = {},
  ): Promise<void> {
    await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: "POST",
      body: JSON.stringify({
        text,
        ...(selection.agent === undefined ? {} : { agent: selection.agent }),
        ...(selection.model === undefined ? {} : { model: selection.model }),
      }),
    })
  }

  async runShell(sessionId: string, command: string): Promise<void> {
    await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/shell`, {
      method: "POST",
      body: JSON.stringify({ command }),
    })
  }

  async abort(sessionId: string): Promise<void> {
    await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/abort`, {
      method: "POST",
      body: "{}",
    })
  }

  async compactSession(
    sessionId: string,
  ): Promise<{ summary: string; uptoSeq: number }> {
    return this.request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/compact`,
      { method: "POST", body: "{}" },
    )
  }

  async revertSession(
    sessionId: string,
    atSeq?: number,
  ): Promise<RevertSessionResponse> {
    return this.request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/revert`,
      {
        method: "POST",
        body: JSON.stringify(atSeq === undefined ? {} : { atSeq }),
      },
    )
  }

  async answerQuestion(
    sessionId: string,
    requestId: string,
    answers: string[],
    cancelled = false,
  ): Promise<void> {
    await this.request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/questions/${encodeURIComponent(requestId)}`,
      {
        method: "POST",
        body: JSON.stringify({ answers, cancelled }),
      },
    )
  }

  async resolvePermission(
    sessionId: string,
    requestId: string,
    reply:
      | boolean
      | "once"
      | "always"
      | "reject"
      | { decision: "once" | "always" | "reject"; message?: string },
  ): Promise<void> {
    const body =
      typeof reply === "boolean"
        ? { approved: reply }
        : typeof reply === "string"
          ? { decision: reply }
          : reply
    await this.request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(requestId)}`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    )
  }

  subscribe(
    sessionId: string,
    after: number,
    listener: SessionEventListener,
  ): SessionSubscription {
    if (this.closed) {
      return {
        ready: Promise.reject(new Error("Client is closed")),
        close: () => {},
      }
    }

    const controller = new AbortController()
    this.subscriptions.add(controller)

    let resolveReady: () => void = () => {}
    let rejectReady: (error: Error) => void = () => {}
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    ready.catch(() => {})

    let subscriptionClosed = false
    const close = () => {
      if (subscriptionClosed) return
      subscriptionClosed = true
      controller.abort()
      this.subscriptions.delete(controller)
      this.onConnectionState?.("closed")
    }

    void this.runSubscription(
      sessionId,
      Math.max(-1, after),
      listener,
      controller.signal,
      () => subscriptionClosed,
      resolveReady,
      rejectReady,
    ).finally(close)

    return { ready, close }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.closeController.abort()
    for (const controller of this.subscriptions) controller.abort()
    this.subscriptions.clear()
    this.onConnectionState?.("closed")
  }

  private authHeaders(): Record<string, string> {
    return this.token ? { authorization: `Bearer ${this.token}` } : {}
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      signal: init.signal ?? this.closeController.signal,
      headers: {
        "content-type": "application/json",
        ...this.authHeaders(),
        ...(init.headers ?? {}),
      },
    })

    const body = await response.text()
    if (!response.ok) throw new ClientHttpError(response.status, body)

    return (body.length > 0 ? JSON.parse(body) : undefined) as T
  }

  private async runSubscription(
    sessionId: string,
    after: number,
    listener: SessionEventListener,
    signal: AbortSignal,
    isClosed: () => boolean,
    resolveReady: () => void,
    rejectReady: (error: Error) => void,
  ): Promise<void> {
    let lastSeq = after
    let connected = false
    let attempt = 0

    while (!this.closed && !signal.aborted && !isClosed()) {
      this.onConnectionState?.(attempt === 0 ? "connecting" : "reconnecting")
      try {
        const response = await this.fetchImpl(
          `${this.baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/events?after=${lastSeq}`,
          {
            signal,
            headers: {
              accept: "text/event-stream",
              ...this.authHeaders(),
            },
          },
        )

        if (!response.ok || !response.body) {
          throw new ClientHttpError(response.status, await response.text())
        }

        connected = true
        this.onConnectionState?.("connected")
        resolveReady()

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

            const data = sseData(block)
            if (!data) continue

            let parsedJson: unknown
            try {
              parsedJson = JSON.parse(data)
            } catch (error) {
              this.onEventProblem?.({
                kind: "invalid-json",
                message:
                  error instanceof Error ? error.message : String(error),
                data,
              })
              continue
            }

            const parsed = SessionEventSchema.safeParse(parsedJson)
            if (!parsed.success) {
              this.onEventProblem?.({
                kind: "invalid-event",
                message: parsed.error.message,
                data,
              })
              continue
            }

            const event = parsed.data
            if (event.seq <= lastSeq) continue
            lastSeq = event.seq
            listener(event)
          }
        }
      } catch (error) {
        if (this.closed || signal.aborted || isClosed()) return
        const failure = error instanceof Error ? error : new Error(String(error))
        if (!connected) {
          rejectReady(failure)
          return
        }
      }

      if (this.closed || signal.aborted || isClosed()) return
      attempt++
      await sleep(this.reconnectDelayMs, signal)
    }
  }
}

export function createHttpClient(options: ClientOptions): HttpSessionClient {
  return new HttpSessionClient(options)
}
