import { serve, type ServerType } from "@hono/node-server"
import { Hono } from "hono"
import { streamSSE } from "hono/streaming"

import {
  createSessionStore,
  selectionOf,
  type SessionStore,
} from "@opencontinue/core"
import {
  AgentsResponse,
  AnswerQuestionsRequest,
  CommandsResponse,
  CompactSessionResponse,
  CreateSessionRequest,
  ForkSessionRequest,
  PermissionDecisionRequest,
  PermissionMode as PermissionModeSchema,
  ReasoningEffort as ReasoningEffortSchema,
  RevertSessionRequest,
  RunShellRequest,
  SelectAgentRequest,
  SelectModelRequest,
  SendMessageRequest,
  SessionExport as SessionExportSchema,
  UpdateSessionRequest,
  type ReasoningEffort,
  type SessionEvent,
  type ModelsResponse,
  type SkillsResponse,
} from "@opencontinue/protocol"
import {
  loadAuthConfig,
  resolveProviderSettings,
  saveProviderConfig,
} from "@opencontinue/config"
import {
  createProvider,
  type ChatProvider,
} from "@opencontinue/providers"
import {
  BackgroundTaskManager,
  compactSession,
  composeSystemPrompt,
  createMcpManager,
  createSkillTool,
  maybeAutoCompact,
  maybeTitleFromPrompt,
  DEFAULT_SYSTEM_PROMPT,
  defaultAgent,
  discoverSkills,
  listAgents,
  loadCommands,
  loadProjectConfig,
  mergeAgents,
  PermissionBroker,
  QuestionBroker,
  resolveAgent,
  runAgent,
  runDirectShell,
  revertSession,
  skillsPrompt,
  toPermissionRule,
  type AgentDefinition,
  type CommandDefinition,
  type McpManager,
  type PermissionMode,
  type ProjectConfig,
  type SkillDefinition,
} from "@opencontinue/runtime"
import { listWorkspaceFiles, ToolRegistry } from "@opencontinue/tools"

import { followSession } from "./event-stream.js"
import {
  bearerAuthorized,
  originAllowed,
  resolveServerToken,
} from "./security.js"

export type StartServerOptions = {
  store?: SessionStore
  port?: number
  hostname?: string
  provider?: ChatProvider
  systemPrompt?: string
  tools?: ToolRegistry
  permissionMode?: PermissionMode
  reasoningEffort?: ReasoningEffort
  workspace?: string
  /** Default agent id for new sessions. */
  agent?: string
  /** Default model reference, `provider/model`. */
  model?: string
  /** Fixed local bearer token; otherwise generated for this process. */
  token?: string
  /** Exact browser origins allowed in addition to same-host requests. */
  cors?: string[]
  /** Owns background shell tasks; created from the store when omitted. */
  backgroundTasks?: BackgroundTaskManager
}

export type RunningServer = {
  app: Hono
  store: SessionStore
  server: ServerType
  port: number
  provider: ChatProvider
  permissionMode: PermissionMode
  reasoningEffort: ReasoningEffort
  workspace: string
  token: string
  backgroundTasks: BackgroundTaskManager
  agents: AgentDefinition[]
  agent: string
  model?: string
  mcp: McpManager
  warning?: string
}

/** Optional agent, model, and provider wiring used by the full server. */
export type AppExtras = {
  agents?: readonly AgentDefinition[]
  defaultAgentId?: string
  defaultModel?: string
  project?: ProjectConfig
  /** Resolves the provider for a `provider/model` reference. */
  providerFor?: (model?: string) => ChatProvider
  skills?: readonly SkillDefinition[]
  questions?: QuestionBroker
  /** Resolves after local MCP servers connect and register tools. */
  mcpReady?: Promise<void>
  mcp?: McpManager
  commands?: readonly CommandDefinition[]
}

export function createApp(
  store: SessionStore,
  provider: ChatProvider,
  systemPrompt: string,
  tools: ToolRegistry,
  permissions: PermissionBroker,
  workspace: string,
  backgroundTasks: BackgroundTaskManager,
  reasoning: { effort: ReasoningEffort },
  security: { token: string; cors?: readonly string[] },
  extras: AppExtras = {},
): Hono {
  const app = new Hono()
  const activeRuns = new Map<string, AbortController>()
  // A completed run releases the session for the next request immediately,
  // even if its detached auto-compaction is still wrapping up.
  const runOpen = (sessionId: string): boolean => {
    if (!activeRuns.has(sessionId)) return false
    const last = store.events(sessionId).at(-1)
    return last?.type !== "run.completed" && last?.type !== "run.failed"
  }
  const allowedOrigins = security.cors ?? []
  const agents = extras.agents ?? []
  const fallbackAgent = defaultAgent(agents)
  const defaultAgentId = extras.defaultAgentId ?? fallbackAgent.id
  const providerFor = extras.providerFor ?? (() => provider)

  app.use("*", async (c, next) => {
    const origin = c.req.header("origin")
    if (!originAllowed(origin, c.req.header("host"), allowedOrigins)) {
      return c.json({ error: "origin not allowed" }, 403)
    }

    if (origin) {
      c.header("access-control-allow-origin", origin)
      c.header("vary", "Origin")
    }

    if (c.req.method === "OPTIONS") {
      c.header("access-control-allow-methods", "GET,POST,OPTIONS")
      c.header("access-control-allow-headers", "authorization,content-type")
      c.header("access-control-max-age", "600")
      return c.body(null, 204)
    }

    if (!bearerAuthorized(c.req.header("authorization"), security.token)) {
      return c.json({ error: "unauthorized" }, 401)
    }

    await next()
  })

  app.get("/health", (c) =>
    c.json({
      ok: true,
      permissionMode: permissions.getMode(),
      permissions: permissions.getPolicy(c.req.query("sessionId")),
      reasoningEffort: reasoning.effort,
      reasoningEfforts: provider.reasoningEfforts ?? [],
      agent: defaultAgentId,
      ...(extras.defaultModel === undefined
        ? {}
        : { model: extras.defaultModel }),
      ...(extras.mcp === undefined
        ? {}
        : {
            mcp: {
              tools: extras.mcp.list().map((tool) => tool.name),
              errors: extras.mcp.errors,
            },
          }),
    }),
  )

  app.get("/v1/agents", (c) =>
    c.json({
      agents: listAgents(agents, defaultAgentId),
      default: defaultAgentId,
    } satisfies AgentsResponse),
  )

  app.get("/v1/commands", (c) =>
    c.json({
      commands: (extras.commands ?? []).map((command) => ({
        name: command.name,
        description: command.description,
        template: command.template,
        ...(command.agent === undefined ? {} : { agent: command.agent }),
        ...(command.model === undefined ? {} : { model: command.model }),
        source: command.source,
      })),
    } satisfies CommandsResponse),
  )

  app.get("/v1/models", async (c) => {
    const listed = provider.listModels
      ? await provider.listModels().catch(() => [])
      : []
    const models = [...new Set([provider.model, ...listed])]
    return c.json({ models } satisfies ModelsResponse)
  })

  app.get("/v1/skills", (c) =>
    c.json({
      skills: (extras.skills ?? []).map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        file: skill.file,
        files: skill.files,
      })),
    } satisfies SkillsResponse),
  )

  app.post("/v1/reasoning", async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const effort =
      typeof body === "object" && body !== null
        ? (body as { effort?: unknown }).effort
        : undefined
    const parsed = ReasoningEffortSchema.safeParse(effort)
    if (!parsed.success) return c.json({ error: "invalid reasoning effort" }, 400)

    reasoning.effort = parsed.data
    saveProviderConfig({ reasoningEffort: parsed.data })
    return c.json({ effort: reasoning.effort })
  })

  app.post("/v1/permission-mode", async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const mode =
      typeof body === "object" && body !== null
        ? (body as { mode?: unknown }).mode
        : undefined
    const parsed = PermissionModeSchema.safeParse(mode)
    if (!parsed.success) return c.json({ error: "invalid permission mode" }, 400)

    permissions.setMode(parsed.data)
    saveProviderConfig({ permissionMode: parsed.data })
    return c.json({ mode: permissions.getMode() })
  })

  app.post("/v1/sessions/:id/permissions/allow", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)

    const body = await c.req.json().catch(() => ({}))
    const tool =
      typeof body === "object" && body !== null
        ? (body as { tool?: unknown }).tool
        : undefined
    if (typeof tool !== "string" || tool.length === 0) {
      return c.json({ error: "tool is required" }, 400)
    }

    permissions.allowForSession(sessionId, tool)
    return c.json({ ok: true })
  })

  app.get("/v1/workspace/files", async (c) => {
    const rawLimit = Number(c.req.query("limit") ?? "2000")
    const limit = Number.isFinite(rawLimit)
      ? Math.min(5_000, Math.max(1, Math.trunc(rawLimit)))
      : 2_000
    const files = await listWorkspaceFiles(workspace, {
      limit,
      includeDirectories: c.req.query("directories") === "1",
    })
    return c.json({ files })
  })

  app.post("/v1/sessions", async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const parsed = CreateSessionRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)

    if (
      parsed.data.agent !== undefined &&
      !agents.some((agent) => agent.id === parsed.data.agent)
    ) {
      return c.json({ error: `unknown agent: ${parsed.data.agent}` }, 400)
    }

    const session = store.create(parsed.data.title)
    if (parsed.data.agent !== undefined) {
      store.append(session.id, {
        type: "agent.selected",
        agent: parsed.data.agent,
      })
    }
    if (parsed.data.model !== undefined) {
      store.append(session.id, {
        type: "model.selected",
        model: parsed.data.model,
      })
    }
    return c.json(store.snapshot(session.id), 201)
  })

  app.post("/v1/sessions/:id/agent", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)
    const body = await c.req.json().catch(() => ({}))
    const parsed = SelectAgentRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)
    if (!agents.some((agent) => agent.id === parsed.data.agent)) {
      return c.json({ error: `unknown agent: ${parsed.data.agent}` }, 400)
    }
    store.append(sessionId, { type: "agent.selected", agent: parsed.data.agent })
    return c.json({ agent: parsed.data.agent })
  })

  app.post("/v1/sessions/:id/model", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)
    const body = await c.req.json().catch(() => ({}))
    const parsed = SelectModelRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)
    store.append(sessionId, { type: "model.selected", model: parsed.data.model })
    return c.json({ model: parsed.data.model })
  })

  app.post("/v1/sessions/import", async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const parsed = SessionExportSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: parsed.error.flatten() }, 400)
    }
    try {
      const session = store.importSession(parsed.data)
      return c.json(store.snapshot(session.id), 201)
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        409,
      )
    }
  })

  app.get("/v1/sessions/:id/export", (c) => {
    const exported = store.exportSession(c.req.param("id"))
    if (!exported) return c.json({ error: "session not found" }, 404)
    return c.json(exported)
  })

  app.post("/v1/sessions/:id/fork", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)

    const body = await c.req.json().catch(() => ({}))
    const parsed = ForkSessionRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)

    const fork = store.fork(sessionId, parsed.data.atSeq, parsed.data.title)
    if (!fork) return c.json({ error: "session not found" }, 404)
    return c.json(store.snapshot(fork.id), 201)
  })

  app.get("/v1/sessions", (c) =>
    c.json(
      store.list({
        includeArchived: c.req.query("archived") === "1",
      }),
    ),
  )

  app.get("/v1/sessions/:id", (c) => {
    const snapshot = store.snapshot(c.req.param("id"))
    if (!snapshot) return c.json({ error: "session not found" }, 404)
    return c.json(snapshot)
  })

  app.patch("/v1/sessions/:id", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)

    const body = await c.req.json().catch(() => ({}))
    const parsed = UpdateSessionRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)
    if (parsed.data.title === undefined && parsed.data.archived === undefined) {
      return c.json({ error: "title or archived is required" }, 400)
    }

    if (parsed.data.title !== undefined) {
      store.rename(sessionId, parsed.data.title)
    }
    if (parsed.data.archived !== undefined) {
      store.archive(sessionId, parsed.data.archived)
    }
    return c.json(store.snapshot(sessionId))
  })

  app.delete("/v1/sessions/:id", (c) => {
    const sessionId = c.req.param("id")
    if (!store.delete(sessionId)) {
      return c.json({ error: "session not found" }, 404)
    }
    return c.body(null, 204)
  })

  app.post("/v1/sessions/:id/messages", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)

    const body = await c.req.json().catch(() => ({}))
    const parsed = SendMessageRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)

    if (runOpen(sessionId)) {
      return c.json({ error: "session is already running" }, 409)
    }

    const events = store.events(sessionId)
    const selection = selectionOf(events)
    if (
      parsed.data.agent !== undefined &&
      !agents.some((agent) => agent.id === parsed.data.agent)
    ) {
      return c.json({ error: `unknown agent: ${parsed.data.agent}` }, 400)
    }
    const agentId = parsed.data.agent ?? selection.agent ?? defaultAgentId
    if (parsed.data.agent !== undefined && parsed.data.agent !== selection.agent) {
      store.append(sessionId, { type: "agent.selected", agent: parsed.data.agent })
    }
    const model = parsed.data.model ?? selection.model ?? extras.defaultModel
    if (parsed.data.model !== undefined && parsed.data.model !== selection.model) {
      store.append(sessionId, { type: "model.selected", model: parsed.data.model })
    }

    const agent = resolveAgent(agents, agentId, defaultAgentId)
    const selectedProvider = providerFor(model)
    const runSystemPrompt = composeSystemPrompt(systemPrompt, agent, "")

    store.append(sessionId, { type: "message.user", text: parsed.data.text })
    maybeTitleFromPrompt(store, sessionId, parsed.data.text)
    const controller = new AbortController()
    activeRuns.set(sessionId, controller)
    void (async () => {
      await runAgent({
        store,
        sessionId,
        provider: selectedProvider,
        systemPrompt: runSystemPrompt,
        tools,
        permissions,
        workspace,
        agent,
        agents,
        baseSystemPrompt: systemPrompt,
        ...(model === undefined ? {} : { model }),
        reasoningEffort: reasoning.effort,
        signal: controller.signal,
        backgroundTasks,
        ...(extras.questions === undefined
          ? {}
          : { questions: extras.questions }),
        ...(extras.mcpReady === undefined ? {} : { ready: extras.mcpReady }),
      })
      // Capture the boundary before releasing the run lock so a prompt that
      // starts immediately after cannot be summarized by this compaction.
      return controller.signal.aborted
        ? undefined
        : (store.events(sessionId).at(-1)?.seq ?? 0)
    })()
      .finally(() => {
        if (activeRuns.get(sessionId) === controller) {
          activeRuns.delete(sessionId)
        }
      })
      .then((boundary) => {
        if (boundary === undefined) return
        void maybeAutoCompact({
          store,
          sessionId,
          provider: selectedProvider,
          config: extras.project?.compaction,
          atSeq: boundary,
        }).catch(() => {})
      })
    return c.json({ accepted: true }, 202)
  })

  app.post("/v1/sessions/:id/shell", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)

    const body = await c.req.json().catch(() => ({}))
    const parsed = RunShellRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)
    if (!parsed.data.command.trim()) {
      return c.json({ error: "command is empty" }, 400)
    }
    if (runOpen(sessionId)) {
      return c.json({ error: "session is already running" }, 409)
    }

    const controller = new AbortController()
    activeRuns.set(sessionId, controller)
    void runDirectShell({
      store,
      sessionId,
      command: parsed.data.command,
      tools,
      permissions,
      workspace,
      signal: controller.signal,
      backgroundTasks,
    }).finally(() => {
      if (activeRuns.get(sessionId) === controller) activeRuns.delete(sessionId)
    })
    return c.json({ accepted: true }, 202)
  })

  app.post("/v1/sessions/:id/compact", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)
    if (runOpen(sessionId)) {
      return c.json({ error: "session is already running" }, 409)
    }

    const model = selectionOf(store.events(sessionId)).model ?? extras.defaultModel
    try {
      const result = await compactSession({
        store,
        sessionId,
        provider: providerFor(model),
      })
      return c.json(result satisfies CompactSessionResponse)
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      )
    }
  })

  app.post("/v1/sessions/:id/revert", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)
    if (runOpen(sessionId)) {
      return c.json({ error: "session is already running" }, 409)
    }

    const body = await c.req.json().catch(() => ({}))
    const parsed = RevertSessionRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)

    try {
      return c.json(
        revertSession({
          store,
          sessionId,
          ...(parsed.data.atSeq === undefined ? {} : { atSeq: parsed.data.atSeq }),
        }),
      )
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        400,
      )
    }
  })

  app.post("/v1/sessions/:id/abort", (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)

    const controller = activeRuns.get(sessionId)
    if (!controller) return c.json({ aborted: false })
    controller.abort()
    activeRuns.delete(sessionId)
    return c.json({ aborted: true })
  })

  app.get("/v1/sessions/:id/tasks", (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)

    return c.json({
      tasks: backgroundTasks.list(sessionId).map((task) => ({
        id: task.id,
        command: task.command,
        cwd: task.cwd,
        status: task.status,
        startedAt: task.startedAt,
        ...(task.endedAt === undefined ? {} : { endedAt: task.endedAt }),
        ...(task.exitCode === undefined ? {} : { exitCode: task.exitCode }),
        output: task.output,
      })),
    })
  })

  app.post("/v1/sessions/:id/background", (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)
    return c.json({ backgrounded: backgroundTasks.promote(sessionId) })
  })

  app.post("/v1/sessions/:id/tasks/:taskId/stop", (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)
    if (!backgroundTasks.get(sessionId, c.req.param("taskId"))) {
      return c.json({ error: "task not found" }, 404)
    }

    return c.json({
      stopped: backgroundTasks.stop(sessionId, c.req.param("taskId")),
    })
  })

  app.post("/v1/sessions/:id/permissions/:requestId", async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const parsed = PermissionDecisionRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)

    const decision =
      parsed.data.decision ??
      (parsed.data.approved === undefined
        ? undefined
        : parsed.data.approved
          ? "once"
          : "reject")
    if (decision === undefined) {
      return c.json({ error: "decision is required" }, 400)
    }

    const resolved = permissions.resolveReply(
      c.req.param("requestId"),
      decision,
      parsed.data.message,
      c.req.param("id"),
    )
    if (!resolved) return c.json({ error: "permission request not found" }, 404)
    return c.json({ ok: true })
  })

  app.post("/v1/sessions/:id/questions/:requestId", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)
    const body = await c.req.json().catch(() => ({}))
    const parsed = AnswerQuestionsRequest.safeParse(body)
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)
    if (!extras.questions) {
      return c.json({ error: "questions are not enabled" }, 501)
    }
    const resolved = extras.questions.resolve(
      c.req.param("requestId"),
      {
        answers: parsed.data.answers ?? [],
        ...(parsed.data.cancelled === undefined
          ? {}
          : { cancelled: parsed.data.cancelled }),
      },
      sessionId,
    )
    if (!resolved) return c.json({ error: "question request not found" }, 404)
    return c.json({ ok: true })
  })

  app.get("/v1/sessions/:id/events", async (c) => {
    const sessionId = c.req.param("id")
    if (!store.get(sessionId)) return c.json({ error: "session not found" }, 404)

    const rawAfter = Number(c.req.query("after") ?? "-1")
    const after = Number.isFinite(rawAfter) ? rawAfter : -1

    c.header("cache-control", "no-cache, no-transform")
    c.header("x-accel-buffering", "no")

    return streamSSE(c, async (stream) => {
      let closed = false
      let unsubscribe: (() => void) | undefined
      let resolveDone: () => void = () => {}
      let chain = Promise.resolve()
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve
      })

      const write = (payload: string): void => {
        chain = chain
          .then(async () => {
            if (closed) return
            await stream.write(payload)
          })
          .catch(() => {})
      }

      const send = (event: SessionEvent): void => {
        write(
          `event: session\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`,
        )
      }

      const heartbeat = setInterval(() => {
        write(": heartbeat\n\n")
      }, 15_000)

      stream.onAbort(() => {
        closed = true
        clearInterval(heartbeat)
        unsubscribe?.()
        resolveDone()
      })

      try {
        unsubscribe = await followSession(store, sessionId, after, send)
      } catch {
        closed = true
        clearInterval(heartbeat)
        resolveDone()
        return
      }

      if (closed) {
        unsubscribe()
        return
      }

      await done
      clearInterval(heartbeat)
    })
  })

  return app
}

export function startServer(options: StartServerOptions = {}): RunningServer {
  const workspace = options.workspace ?? process.cwd()
  const store = options.store ?? createSessionStore({ workspace })
  const settings = resolveProviderSettings()
  const selection = options.provider
    ? { provider: options.provider, warning: undefined }
    : createProvider(settings)
  const project = loadProjectConfig(workspace)
  const agents = mergeAgents(project.agents)
  const defaultAgentInfo = defaultAgent(
    agents,
    options.agent ?? project.agent,
  )
  const defaultModel =
    options.model ??
    project.model ??
    (settings.provider === undefined
      ? undefined
      : modelRefOf(settings.provider, selection.provider.model))
  const baseSystemPrompt =
    options.systemPrompt ?? process.env.OPENCONTINUE_SYSTEM_PROMPT ?? DEFAULT_SYSTEM_PROMPT
  const skills = discoverSkills(workspace)
  const systemPrompt = [
    project.instructions
      ? `${baseSystemPrompt}\n\n${project.instructions}`
      : baseSystemPrompt,
    skillsPrompt(skills),
  ]
    .filter(Boolean)
    .join("\n\n")
  const tools = options.tools ?? new ToolRegistry()
  if (skills.length > 0 && !tools.get("skill")) {
    tools.add(createSkillTool(skills))
  }
  const permissionMode =
    options.permissionMode ??
    settings.permissionMode ??
    project.permissionMode ??
    "confirm"
  const permissions = new PermissionBroker(
    store,
    permissionMode,
    {
      allow: project.allow,
      ask: project.ask,
      deny: project.deny,
    },
    {
      rules: project.rules.map(toPermissionRule),
      rulesForSession: (sessionId) => {
        const selected = selectionOf(store.events(sessionId)).agent
        return resolveAgent(agents, selected, defaultAgentInfo.id).permissions.map(
          toPermissionRule,
        )
      },
    },
  )
  const providerFor = createProviderResolver(
    { settings, defaultSelection: selection.provider, injected: options.provider },
    defaultModel,
  )
  const backgroundTasks =
    options.backgroundTasks ?? new BackgroundTaskManager(store)
  const questions = new QuestionBroker(store)
  const commands = loadCommands(workspace, project)
  const mcp = createMcpManager(project.mcp)
  const mcpReady = mcp.start().then(() => {
    for (const tool of mcp.list()) {
      if (!tools.get(tool.name)) tools.add(tool)
    }
    const errors = mcp.errorSummary()
    if (errors) console.warn(`mcp: ${errors}`)
  })
  const reasoning = {
    effort: options.reasoningEffort ?? settings.reasoningEffort ?? "auto",
  }
  const token = resolveServerToken(options.token)
  const app = createApp(
    store,
    selection.provider,
    systemPrompt,
    tools,
    permissions,
    workspace,
    backgroundTasks,
    reasoning,
    { token, cors: options.cors },
    {
      agents,
      defaultAgentId: defaultAgentInfo.id,
      ...(defaultModel === undefined ? {} : { defaultModel }),
      project,
      providerFor,
      skills,
      questions,
      mcpReady,
      mcp,
      commands,
    },
  )
  const port = options.port ?? Number(process.env.OPENCONTINUE_PORT ?? 8787)
  const server = serve({
    fetch: app.fetch,
    port,
    hostname: options.hostname ?? "127.0.0.1",
  })
  const address = server.address()
  const boundPort = typeof address === "object" && address !== null ? address.port : port
  server.on("close", () => {
    backgroundTasks.close()
    void mcp.close()
  })

  return {
    app,
    store,
    server,
    port: boundPort,
    provider: selection.provider,
    permissionMode,
    reasoningEffort: reasoning.effort,
    workspace,
    token,
    backgroundTasks,
    agents,
    agent: defaultAgentInfo.id,
    ...(defaultModel === undefined ? {} : { model: defaultModel }),
    mcp,
    warning: selection.warning,
  }
}

const PROVIDER_ALIASES: Record<string, string> = {
  anthropic: "claude",
}

/** `provider/model#variant` → provider id and model id. Slashes stay in the model. */
export function parseModelRef(
  ref: string,
): { provider: string; model: string } | undefined {
  const slash = ref.indexOf("/")
  if (slash <= 0) return undefined
  const provider = ref.slice(0, slash)
  const model = ref.slice(slash + 1).split("#")[0]!.trim()
  if (!provider.trim() || !model) return undefined
  return { provider: provider.trim(), model }
}

function modelRefOf(provider: string | undefined, model: string): string | undefined {
  if (!provider || !model || provider === "echo") return undefined
  return `${PROVIDER_ALIASES[provider] ?? provider}/${model}`
}

/**
 * Resolves the provider for a model reference. References that name the
 * configured provider reuse its base URL and key; others use the preset and a
 * stored key for that provider.
 */
function createProviderResolver(
  input: {
    settings: ReturnType<typeof resolveProviderSettings>
    defaultSelection: ChatProvider
    injected: ChatProvider | undefined
  },
  defaultModel: string | undefined,
): (ref?: string) => ChatProvider {
  const cache = new Map<string, ChatProvider>()
  if (defaultModel) cache.set(defaultModel, input.defaultSelection)

  return (ref?: string) => {
    if (input.injected) return input.injected
    if (!ref) return input.defaultSelection
    const cached = cache.get(ref)
    if (cached) return cached

    const parsed = parseModelRef(ref)
    if (!parsed) return input.defaultSelection
    const providerId = PROVIDER_ALIASES[parsed.provider] ?? parsed.provider
    if (providerId === (input.settings.provider ?? "")) {
      const selection = createProvider({ ...input.settings, model: parsed.model })
      cache.set(ref, selection.provider)
      return selection.provider
    }

    const auth = loadAuthConfig()
    const selection = createProvider({
      provider: providerId,
      model: parsed.model,
      apiKey: auth.keys?.[providerId] ?? auth.apiKey,
    })
    cache.set(ref, selection.provider)
    return selection.provider
  }
}

export {
  BackgroundTaskManager,
  DEFAULT_SYSTEM_PROMPT,
  runAgent,
  PermissionBroker,
  loadProjectConfig,
  type PermissionMode,
} from "@opencontinue/runtime"

export async function closeServer(server: ServerType): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
}
