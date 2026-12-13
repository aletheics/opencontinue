import { z } from "zod"

export const SessionId = z.string().uuid()
export type SessionId = z.infer<typeof SessionId>

export const EventSeq = z.number().int().nonnegative()
export type EventSeq = z.infer<typeof EventSeq>

/** Execution permission policy: plan (read-only), confirm, or auto. */
export const PermissionMode = z.enum(["plan", "confirm", "auto"])
export type PermissionMode = z.infer<typeof PermissionMode>

/** Provider reasoning effort. `auto` sends no provider parameter. */
export const ReasoningEffort = z.enum(["auto", "low", "medium", "high", "max"])
export type ReasoningEffort = z.infer<typeof ReasoningEffort>

/** Effective tool-name rules for the active permission broker. */
export const PermissionPolicy = z.object({
  allow: z.array(z.string()),
  ask: z.array(z.string()),
  deny: z.array(z.string()),
})
export type PermissionPolicy = z.infer<typeof PermissionPolicy>

/** Why a tool was allowed to run. `auto` is the only mode label the TUI shows. */
export const AuthorizationReason = z.enum(["auto", "allow", "read", "user"])
export type AuthorizationReason = z.infer<typeof AuthorizationReason>

/** A named agent persona: model, prompt, step budget, and permissions. */
export const AgentId = z.string().min(1)
export type AgentId = z.infer<typeof AgentId>

export const AgentMode = z.enum(["primary", "subagent", "all"])
export type AgentMode = z.infer<typeof AgentMode>

/** `provider/model#variant`, as OpenCode writes model references. */
export const ModelRef = z.string().min(1)
export type ModelRef = z.infer<typeof ModelRef>

/**
 * One permission rule. Rules are evaluated last-match-wins: a later rule that
 * matches the action and resource overrides an earlier one.
 */
export const PermissionEffect = z.enum(["allow", "ask", "deny"])
export type PermissionEffect = z.infer<typeof PermissionEffect>

export const PermissionRule = z.object({
  action: z.string().min(1),
  resource: z.string().min(1),
  effect: PermissionEffect,
})
export type PermissionRule = z.infer<typeof PermissionRule>

export const PermissionRuleset = z.array(PermissionRule)
export type PermissionRuleset = z.infer<typeof PermissionRuleset>

export const AgentSummary = z.object({
  id: AgentId,
  name: z.string(),
  description: z.string().optional(),
  model: ModelRef.optional(),
  mode: AgentMode,
  hidden: z.boolean(),
  steps: z.number().int().positive().optional(),
  color: z.string().optional(),
  permissions: PermissionRuleset,
})
export type AgentSummary = z.infer<typeof AgentSummary>

/** One selectable answer in a structured question. */
export const QuestionOption = z.object({
  label: z.string().min(1),
  description: z.string().optional(),
})
export type QuestionOption = z.infer<typeof QuestionOption>

export const QuestionPrompt = z.object({
  question: z.string().min(1),
  header: z.string().optional(),
  options: z.array(QuestionOption).optional(),
  /** Allow more than one option to be selected. */
  multiple: z.boolean().optional(),
})
export type QuestionPrompt = z.infer<typeof QuestionPrompt>

export const AnswerQuestionsRequest = z.object({
  answers: z.array(z.string()).optional(),
  cancelled: z.boolean().optional(),
})
export type AnswerQuestionsRequest = z.infer<typeof AnswerQuestionsRequest>

const eventBase = {
  sessionId: SessionId,
  seq: EventSeq,
  at: z.string(),
}

export const SessionEvent = z.discriminatedUnion("type", [
  z.object({
    ...eventBase,
    type: z.literal("session.created"),
    title: z.string(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("message.user"),
    text: z.string(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("agent.selected"),
    agent: AgentId,
  }),
  z.object({
    ...eventBase,
    type: z.literal("model.selected"),
    model: ModelRef,
  }),
  z.object({
    ...eventBase,
    type: z.literal("run.started"),
    runId: z.string(),
    /** Agent that produced this run, when the session has one. */
    agent: AgentId.optional(),
    /** Model reference that served this run, when known. */
    model: ModelRef.optional(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("message.assistant.delta"),
    runId: z.string(),
    text: z.string(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("thinking.started"),
    runId: z.string(),
    /** Step index inside the run; one thought block per step. */
    step: z.number().int().nonnegative(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("thinking.completed"),
    runId: z.string(),
    step: z.number().int().nonnegative(),
    text: z.string(),
    durationMs: z.number().int().nonnegative(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("run.completed"),
    runId: z.string(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("run.failed"),
    runId: z.string(),
    error: z.string(),
    /** The run stopped because its AbortSignal fired, not because of an error. */
    interrupted: z.boolean().optional(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("run.retrying"),
    runId: z.string(),
    attempt: z.number().int().positive(),
    delayMs: z.number().int().nonnegative(),
    error: z.string(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("compaction.completed"),
    /** Events at or before this sequence are replaced by the summary. */
    uptoSeq: EventSeq,
    summary: z.string(),
    /** Provider-reported tokens in the summarized history, when known. */
    tokensBefore: z.number().int().nonnegative().optional(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("revert.completed"),
    /** Keep events at or before this sequence; hide the reverted tail. */
    uptoSeq: EventSeq,
    /** Sequence of the user message that was restored to the composer. */
    atSeq: EventSeq,
    /** The restored prompt text. */
    restored: z.string(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("usage"),
    runId: z.string(),
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
    totalTokens: z.number().int().nonnegative().optional(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("tool.started"),
    runId: z.string(),
    callId: z.string(),
    name: z.string(),
    input: z.unknown(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("tool.completed"),
    runId: z.string(),
    callId: z.string(),
    output: z.string(),
    diff: z.string().optional(),
    /** The tool ran but reported a domain failure, such as a non-zero shell exit. */
    failed: z.boolean().optional(),
    exitCode: z.number().int().nullable().optional(),
    timedOut: z.boolean().optional(),
    /** Set when this tool call started a background task. */
    backgroundTaskId: z.string().optional(),
    /** Recorded by the broker when a tool ran without prompting. */
    authorization: AuthorizationReason.optional(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("task.started"),
    taskId: z.string(),
    command: z.string(),
    cwd: z.string(),
    runId: z.string().optional(),
    callId: z.string().optional(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("task.output"),
    taskId: z.string(),
    chunk: z.string(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("task.completed"),
    taskId: z.string(),
    exitCode: z.number().int().nullable().optional(),
    failed: z.boolean().optional(),
    timedOut: z.boolean().optional(),
    stopped: z.boolean().optional(),
    error: z.string().optional(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("tool.failed"),
    runId: z.string(),
    callId: z.string(),
    error: z.string(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("permission.requested"),
    requestId: z.string(),
    tool: z.string(),
    capability: z.enum(["read", "write", "execute"]),
    input: z.unknown(),
    detail: z.string().optional(),
    diff: z.string().optional(),
    /** Rule action being authorized, for example `edit` or `shell`. */
    action: z.string().optional(),
    /** Resources checked against the rule set, for example paths or commands. */
    resources: z.array(z.string()).optional(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("permission.resolved"),
    requestId: z.string(),
    approved: z.boolean(),
    reply: z.enum(["once", "always", "reject"]).optional(),
    /** Feedback the user attached to a rejection. */
    message: z.string().optional(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("question.requested"),
    requestId: z.string(),
    questions: z.array(QuestionPrompt),
  }),
  z.object({
    ...eventBase,
    type: z.literal("question.resolved"),
    requestId: z.string(),
    answers: z.array(z.string()),
    cancelled: z.boolean().optional(),
  }),
])
export type SessionEvent = z.infer<typeof SessionEvent>

export const CreateSessionRequest = z.object({
  title: z.string().min(1).optional(),
  agent: AgentId.optional(),
  model: ModelRef.optional(),
})
export type CreateSessionRequest = z.infer<typeof CreateSessionRequest>

export const SendMessageRequest = z.object({
  text: z.string().min(1),
  /** Override the session's agent for this turn and later turns. */
  agent: AgentId.optional(),
  /** Override the session's model for this turn and later turns. */
  model: ModelRef.optional(),
})
export type SendMessageRequest = z.infer<typeof SendMessageRequest>

export const SelectAgentRequest = z.object({
  agent: AgentId,
})
export type SelectAgentRequest = z.infer<typeof SelectAgentRequest>

export const SelectModelRequest = z.object({
  model: ModelRef,
})
export type SelectModelRequest = z.infer<typeof SelectModelRequest>

export const UpdateSessionRequest = z.object({
  title: z.string().min(1).optional(),
  archived: z.boolean().optional(),
})
export type UpdateSessionRequest = z.infer<typeof UpdateSessionRequest>

export const CompactSessionResponse = z.object({
  summary: z.string(),
  uptoSeq: EventSeq,
})
export type CompactSessionResponse = z.infer<typeof CompactSessionResponse>

export const RevertSessionRequest = z.object({
  /** Sequence of the user message to restore; defaults to the latest one. */
  atSeq: EventSeq.optional(),
})
export type RevertSessionRequest = z.infer<typeof RevertSessionRequest>

export const RevertSessionResponse = z.object({
  restored: z.string(),
  uptoSeq: EventSeq,
  atSeq: EventSeq,
})
export type RevertSessionResponse = z.infer<typeof RevertSessionResponse>

export const AgentsResponse = z.object({
  agents: z.array(AgentSummary),
  default: AgentId,
})
export type AgentsResponse = z.infer<typeof AgentsResponse>

export const SkillSummary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  file: z.string(),
  files: z.array(z.string()),
})
export type SkillSummary = z.infer<typeof SkillSummary>

export const SkillsResponse = z.object({
  skills: z.array(SkillSummary),
})
export type SkillsResponse = z.infer<typeof SkillsResponse>

export const ModelsResponse = z.object({
  models: z.array(z.string()),
})
export type ModelsResponse = z.infer<typeof ModelsResponse>

export const CommandSummary = z.object({
  name: z.string(),
  description: z.string(),
  template: z.string(),
  agent: z.string().optional(),
  model: z.string().optional(),
  source: z.enum(["config", "file"]),
})
export type CommandSummary = z.infer<typeof CommandSummary>

export const CommandsResponse = z.object({
  commands: z.array(CommandSummary),
})
export type CommandsResponse = z.infer<typeof CommandsResponse>

export const RunShellRequest = z.object({
  command: z.string().min(1),
})
export type RunShellRequest = z.infer<typeof RunShellRequest>

export const WorkspaceFilesResponse = z.object({
  files: z.array(z.string()),
})
export type WorkspaceFilesResponse = z.infer<typeof WorkspaceFilesResponse>

export const BackgroundTaskStatus = z.enum([
  "running",
  "completed",
  "failed",
  "stopped",
])
export type BackgroundTaskStatus = z.infer<typeof BackgroundTaskStatus>

/** Bounded, display-ready state for one background shell task. */
export const BackgroundTaskSnapshot = z.object({
  id: z.string(),
  command: z.string(),
  cwd: z.string(),
  status: BackgroundTaskStatus,
  startedAt: z.string(),
  endedAt: z.string().optional(),
  exitCode: z.number().int().nullable().optional(),
  output: z.string(),
})
export type BackgroundTaskSnapshot = z.infer<typeof BackgroundTaskSnapshot>

export const BackgroundTasksResponse = z.object({
  tasks: z.array(BackgroundTaskSnapshot),
})
export type BackgroundTasksResponse = z.infer<typeof BackgroundTasksResponse>

export const StopTaskResponse = z.object({
  stopped: z.boolean(),
})
export type StopTaskResponse = z.infer<typeof StopTaskResponse>

export const BackgroundCommandResponse = z.object({
  backgrounded: z.boolean(),
})
export type BackgroundCommandResponse = z.infer<typeof BackgroundCommandResponse>

export const ForkSessionRequest = z.object({
  atSeq: z.number().int().nonnegative().optional(),
  title: z.string().optional(),
})
export type ForkSessionRequest = z.infer<typeof ForkSessionRequest>

export const PermissionDecisionRequest = z.object({
  /** Legacy boolean reply. Prefer `decision`. */
  approved: z.boolean().optional(),
  decision: z.enum(["once", "always", "reject"]).optional(),
  /** Feedback shown to the model when a request is rejected. */
  message: z.string().optional(),
})
export type PermissionDecisionRequest = z.infer<typeof PermissionDecisionRequest>

export const SessionSummary = z.object({
  id: SessionId,
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastSeq: EventSeq,
  /** Hidden from the default session list when true. */
  archived: z.boolean().optional(),
})
export type SessionSummary = z.infer<typeof SessionSummary>

export const SessionMessage = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string(),
})
export type SessionMessage = z.infer<typeof SessionMessage>

export const SessionSnapshot = z.object({
  id: SessionId,
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastSeq: EventSeq,
  /** Last selected agent, when the session has one. */
  agent: AgentId.optional(),
  /** Last selected model reference, when the session has one. */
  model: ModelRef.optional(),
  archived: z.boolean().optional(),
  messages: z.array(SessionMessage),
})

export const SessionExport = z.object({
  version: z.literal(1),
  session: z.object({
    id: SessionId,
    title: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  events: z.array(SessionEvent),
})
export type SessionExport = z.infer<typeof SessionExport>
export type SessionSnapshot = z.infer<typeof SessionSnapshot>
