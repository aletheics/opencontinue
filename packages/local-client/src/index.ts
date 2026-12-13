import {
  ClientHttpError,
  type OpenContinueClient,
  type SessionEventListener,
  type SessionSelection,
  type SessionSubscription,
} from "@opencontinue/client"
import { selectionOf, type SessionStore } from "@opencontinue/core"
import type {
  AgentsResponse,
  BackgroundTaskSnapshot,
  CommandsResponse,
  ModelsResponse,
  RevertSessionResponse,
  SessionEvent,
  SessionExport,
  SessionSnapshot,
  SessionSummary,
  SkillsResponse,
} from "@opencontinue/protocol"
import type { ChatProvider, ReasoningEffort } from "@opencontinue/providers"
import {
  BackgroundTaskManager,
  compactSession as compactStoreSession,
  composeSystemPrompt,
  createMcpManager,
  createSkillTool,
  DEFAULT_SYSTEM_PROMPT,
  defaultAgent,
  discoverSkills,
  listAgents,
  loadProjectConfig,
  loadCommands,
  maybeAutoCompact,
  maybeTitleFromPrompt,
  mergeAgents,
  PermissionBroker,
  QuestionBroker,
  resolveAgent,
  revertSession as revertStoreSession,
  runAgent,
  runDirectShell,
  skillsPrompt,
  toPermissionRule,
  type AgentDefinition,
  type McpManager,
  type PermissionMode,
  type PermissionPolicy,
  type SkillDefinition,
} from "@opencontinue/runtime"
import { listWorkspaceFiles, ToolRegistry } from "@opencontinue/tools"

export type LocalClientOptions = {
  store: SessionStore
  provider: ChatProvider
  workspace: string
  systemPrompt?: string
  tools?: ToolRegistry
  permissionMode?: PermissionMode
  permissionPolicy?: PermissionPolicy
  reasoningEffort?: ReasoningEffort
}

/**
 * In-process implementation of the same session contract served over HTTP.
 * The caller owns the store; close only releases subscriptions.
 */
export class LocalSessionClient implements OpenContinueClient {
  readonly baseUrl = "local://"
  private readonly store: SessionStore
  private provider: ChatProvider
  private readonly workspace: string
  private readonly systemPrompt: string
  private readonly tools: ToolRegistry
  private readonly permissions: PermissionBroker
  private readonly backgroundTasks: BackgroundTaskManager
  private reasoningEffort: ReasoningEffort
  private readonly subscriptions = new Set<() => void>()
  private readonly activeRuns = new Map<string, AbortController>()
  private readonly agents: AgentDefinition[]
  private readonly skills: SkillDefinition[]
  private readonly questions: QuestionBroker
  private readonly mcp: McpManager
  private readonly mcpReady: Promise<void>
  private readonly compaction: { auto: boolean; threshold: number }
  private readonly commands: ReturnType<typeof loadCommands>
  private readonly defaultAgentId: string
  private readonly defaultModel: string | undefined
  private closed = false

  constructor(options: LocalClientOptions) {
    this.store = options.store
    this.provider = options.provider
    this.workspace = options.workspace
    this.tools = options.tools ?? new ToolRegistry()
    this.reasoningEffort = options.reasoningEffort ?? "auto"

    const project = loadProjectConfig(options.workspace)
    this.agents = mergeAgents(project.agents)
    this.defaultAgentId = defaultAgent(this.agents, project.agent).id
    this.defaultModel = project.model
    this.compaction = project.compaction
    this.commands = loadCommands(options.workspace, project)
    this.skills = discoverSkills(options.workspace)
    if (this.skills.length > 0 && !this.tools.get("skill")) {
      this.tools.add(createSkillTool(this.skills))
    }
    const base = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT
    this.systemPrompt = [
      project.instructions ? `${base}\n\n${project.instructions}` : base,
      skillsPrompt(this.skills),
    ]
      .filter(Boolean)
      .join("\n\n")
    this.permissions = new PermissionBroker(
      options.store,
      options.permissionMode ?? project.permissionMode ?? "confirm",
      options.permissionPolicy ?? {
        allow: project.allow,
        ask: project.ask,
        deny: project.deny,
      },
      {
        rules: project.rules.map(toPermissionRule),
        rulesForSession: (sessionId) => {
          const selected = selectionOf(options.store.events(sessionId)).agent
          return resolveAgent(
            this.agents,
            selected,
            this.defaultAgentId,
          ).permissions.map(toPermissionRule)
        },
      },
    )
    this.backgroundTasks = new BackgroundTaskManager(options.store)
    this.questions = new QuestionBroker(options.store)
    this.mcp = createMcpManager(project.mcp)
    this.mcpReady = this.mcp.start().then(() => {
      for (const tool of this.mcp.list()) {
        if (!this.tools.get(tool.name)) this.tools.add(tool)
      }
    })
  }

  async answerQuestion(
    sessionId: string,
    requestId: string,
    answers: string[],
    cancelled = false,
  ): Promise<void> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    if (
      !this.questions.resolve(
        requestId,
        { answers, ...(cancelled ? { cancelled: true } : {}) },
        sessionId,
      )
    ) {
      throw new ClientHttpError(404, "question request not found")
    }
  }

  async listAgents(): Promise<AgentsResponse> {
    return {
      agents: listAgents(this.agents, this.defaultAgentId),
      default: this.defaultAgentId,
    }
  }

  async listModels(): Promise<ModelsResponse> {
    const listed = this.provider.listModels
      ? await this.provider.listModels().catch(() => [])
      : []
    return { models: [...new Set([this.provider.model, ...listed])] }
  }

  async listCommands(): Promise<CommandsResponse> {
    return {
      commands: this.commands.map((command) => ({
        name: command.name,
        description: command.description,
        template: command.template,
        ...(command.agent === undefined ? {} : { agent: command.agent }),
        ...(command.model === undefined ? {} : { model: command.model }),
        source: command.source,
      })),
    }
  }

  async listSkills(): Promise<SkillsResponse> {
    return {
      skills: this.skills.map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        file: skill.file,
        files: skill.files,
      })),
    }
  }

  async setAgent(sessionId: string, agent: string): Promise<void> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    if (!this.agents.some((item) => item.id === agent)) {
      throw new ClientHttpError(400, `unknown agent: ${agent}`)
    }
    this.store.append(sessionId, { type: "agent.selected", agent })
  }

  async setModel(sessionId: string, model: string): Promise<void> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    this.store.append(sessionId, { type: "model.selected", model })
  }

  /** A finished run releases the session even while compaction wraps up. */
  private runOpen(sessionId: string): boolean {
    if (!this.activeRuns.has(sessionId)) return false
    const last = this.store.events(sessionId).at(-1)
    return last?.type !== "run.completed" && last?.type !== "run.failed"
  }

  setProvider(provider: ChatProvider): void {
    this.provider = provider
  }

  setPermissionMode(mode: PermissionMode): void {
    this.permissions.setMode(mode)
  }

  allowToolForSession(sessionId: string, tool: string): void {
    this.permissions.allowForSession(sessionId, tool)
  }

  async health(sessionId?: string): Promise<{
    ok: boolean
    permissionMode?: PermissionMode
    permissions?: { allow: string[]; ask: string[]; deny: string[] }
    reasoningEffort?: ReasoningEffort
    reasoningEfforts?: readonly ReasoningEffort[]
    agent?: string
    model?: string
  }> {
    const selected = sessionId
      ? selectionOf(this.store.events(sessionId))
      : {}
    const model = selected.model ?? this.defaultModel
    return {
      ok: true,
      permissionMode: this.permissions.getMode(),
      permissions: this.permissions.getPolicy(sessionId),
      reasoningEffort: this.reasoningEffort,
      reasoningEfforts: this.provider.reasoningEfforts ?? [],
      agent: selected.agent ?? this.defaultAgentId,
      ...(model === undefined ? {} : { model }),
    }
  }

  setReasoningEffort(effort: ReasoningEffort): void {
    this.reasoningEffort = effort
  }

  async listSessions(
    options: { includeArchived?: boolean } = {},
  ): Promise<SessionSummary[]> {
    return this.store.list(options)
  }

  async renameSession(
    sessionId: string,
    title: string,
  ): Promise<SessionSnapshot> {
    if (!this.store.rename(sessionId, title)) {
      throw new ClientHttpError(404, "session not found")
    }
    return this.snapshot(sessionId)
  }

  async archiveSession(
    sessionId: string,
    archived = true,
  ): Promise<SessionSnapshot> {
    if (!this.store.archive(sessionId, archived)) {
      throw new ClientHttpError(404, "session not found")
    }
    return this.snapshot(sessionId)
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (!this.store.delete(sessionId)) {
      throw new ClientHttpError(404, "session not found")
    }
  }

  async exportSession(sessionId: string): Promise<SessionExport> {
    const exported = this.store.exportSession(sessionId)
    if (!exported) throw new ClientHttpError(404, "session not found")
    return exported
  }

  async importSession(data: SessionExport): Promise<SessionSnapshot> {
    const imported = this.store.importSession(data)
    return this.snapshot(imported.id)
  }

  async createSession(
    title = "OpenContinue session",
    selection: SessionSelection = {},
  ): Promise<SessionSnapshot> {
    const session = this.store.create(title)
    if (selection.agent !== undefined) {
      this.store.append(session.id, {
        type: "agent.selected",
        agent: selection.agent,
      })
    }
    if (selection.model !== undefined) {
      this.store.append(session.id, {
        type: "model.selected",
        model: selection.model,
      })
    }
    return this.snapshot(session.id)
  }

  async getSession(sessionId: string): Promise<SessionSnapshot> {
    return this.snapshot(sessionId)
  }

  async workspaceFiles(options: {
    includeDirectories?: boolean
    limit?: number
  } = {}): Promise<string[]> {
    return listWorkspaceFiles(this.workspace, options)
  }

  async forkSession(
    sessionId: string,
    atSeq?: number,
    title?: string,
  ): Promise<SessionSnapshot> {
    const fork = this.store.fork(sessionId, atSeq, title)
    if (!fork) throw new ClientHttpError(404, "session not found")
    return this.snapshot(fork.id)
  }

  async sendMessage(
    sessionId: string,
    text: string,
    selection: SessionSelection = {},
  ): Promise<void> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")

    if (this.runOpen(sessionId)) {
      throw new ClientHttpError(409, "session is already running")
    }

    const current = selectionOf(this.store.events(sessionId))
    if (selection.agent !== undefined && selection.agent !== current.agent) {
      if (!this.agents.some((agent) => agent.id === selection.agent)) {
        throw new ClientHttpError(400, `unknown agent: ${selection.agent}`)
      }
      this.store.append(sessionId, { type: "agent.selected", agent: selection.agent })
    }
    if (selection.model !== undefined && selection.model !== current.model) {
      this.store.append(sessionId, { type: "model.selected", model: selection.model })
    }
    const agent = resolveAgent(
      this.agents,
      selection.agent ?? current.agent,
      this.defaultAgentId,
    )
    const model = selection.model ?? current.model ?? this.defaultModel

    this.store.append(sessionId, { type: "message.user", text })
    maybeTitleFromPrompt(this.store, sessionId, text)
    const controller = new AbortController()
    this.activeRuns.set(sessionId, controller)
    void (async () => {
      await runAgent({
        store: this.store,
        sessionId,
        provider: this.provider,
        tools: this.tools,
        permissions: this.permissions,
        workspace: this.workspace,
        systemPrompt: composeSystemPrompt(this.systemPrompt, agent, ""),
        agent,
        agents: this.agents,
        baseSystemPrompt: this.systemPrompt,
        ...(model === undefined ? {} : { model }),
        reasoningEffort: this.reasoningEffort,
        signal: controller.signal,
        backgroundTasks: this.backgroundTasks,
        questions: this.questions,
        ready: this.mcpReady,
      })
      return controller.signal.aborted
        ? undefined
        : (this.store.events(sessionId).at(-1)?.seq ?? 0)
    })()
      .finally(() => {
        if (this.activeRuns.get(sessionId) === controller) {
          this.activeRuns.delete(sessionId)
        }
      })
      .then((boundary) => {
        if (boundary === undefined) return
        void maybeAutoCompact({
          store: this.store,
          sessionId,
          provider: this.provider,
          config: this.compaction,
          atSeq: boundary,
        }).catch(() => {})
      })
  }

  async runShell(sessionId: string, command: string): Promise<void> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    if (this.runOpen(sessionId)) {
      throw new ClientHttpError(409, "session is already running")
    }
    if (!command.trim()) throw new ClientHttpError(400, "command is empty")

    const controller = new AbortController()
    this.activeRuns.set(sessionId, controller)
    void runDirectShell({
      store: this.store,
      sessionId,
      command,
      tools: this.tools,
      permissions: this.permissions,
      workspace: this.workspace,
      signal: controller.signal,
      backgroundTasks: this.backgroundTasks,
    }).finally(() => {
      if (this.activeRuns.get(sessionId) === controller) this.activeRuns.delete(sessionId)
    })
  }

  async abort(sessionId: string): Promise<void> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    this.activeRuns.get(sessionId)?.abort()
    this.activeRuns.delete(sessionId)
  }

  async compactSession(
    sessionId: string,
  ): Promise<{ summary: string; uptoSeq: number }> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    if (this.runOpen(sessionId)) {
      throw new ClientHttpError(409, "session is already running")
    }
    return compactStoreSession({
      store: this.store,
      sessionId,
      provider: this.provider,
    })
  }

  async revertSession(
    sessionId: string,
    atSeq?: number,
  ): Promise<RevertSessionResponse> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    if (this.runOpen(sessionId)) {
      throw new ClientHttpError(409, "session is already running")
    }
    return revertStoreSession({
      store: this.store,
      sessionId,
      ...(atSeq === undefined ? {} : { atSeq }),
    })
  }

  async background(sessionId: string): Promise<boolean> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    return this.backgroundTasks.promote(sessionId)
  }

  async listTasks(sessionId: string): Promise<BackgroundTaskSnapshot[]> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    return this.backgroundTasks.list(sessionId).map((task) => ({
      id: task.id,
      command: task.command,
      cwd: task.cwd,
      status: task.status,
      startedAt: task.startedAt,
      ...(task.endedAt === undefined ? {} : { endedAt: task.endedAt }),
      ...(task.exitCode === undefined ? {} : { exitCode: task.exitCode }),
      output: task.output,
    }))
  }

  async stopTask(sessionId: string, taskId: string): Promise<boolean> {
    if (!this.store.get(sessionId)) throw new ClientHttpError(404, "session not found")
    return this.backgroundTasks.stop(sessionId, taskId)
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
    const resolved =
      typeof reply === "boolean"
        ? this.permissions.resolve(requestId, reply, sessionId)
        : this.permissions.resolveReply(
            requestId,
            typeof reply === "string" ? reply : reply.decision,
            typeof reply === "object" ? reply.message : undefined,
            sessionId,
          )
    if (!resolved) {
      throw new ClientHttpError(404, "permission request not found")
    }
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

    if (!this.store.get(sessionId)) {
      return {
        ready: Promise.reject(new ClientHttpError(404, "session not found")),
        close: () => {},
      }
    }

    let lastSeq = Math.max(-1, after)
    let closed = false
    const deliver = (event: SessionEvent) => {
      if (event.seq <= lastSeq) return
      lastSeq = event.seq
      listener(event)
    }

    for (const event of this.store.events(sessionId, lastSeq)) deliver(event)
    const unsubscribe = this.store.subscribe(sessionId, deliver)
    for (const event of this.store.events(sessionId, lastSeq)) deliver(event)

    const close = () => {
      if (closed) return
      closed = true
      unsubscribe()
      this.subscriptions.delete(close)
    }
    this.subscriptions.add(close)

    return { ready: Promise.resolve(), close }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const close of this.subscriptions) close()
    this.subscriptions.clear()
    for (const controller of this.activeRuns.values()) controller.abort()
    this.activeRuns.clear()
    this.backgroundTasks.close()
    void this.mcp.close()
  }

  private snapshot(sessionId: string): SessionSnapshot {
    const snapshot = this.store.snapshot(sessionId)
    if (!snapshot) throw new ClientHttpError(404, "session not found")
    return snapshot
  }
}

export function createLocalClient(options: LocalClientOptions): LocalSessionClient {
  return new LocalSessionClient(options)
}
