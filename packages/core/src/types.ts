import type {
  AuthorizationReason,
  QuestionPrompt,
  SessionEvent,
  SessionId,
  SessionSnapshot,
  SessionSummary,
} from "@opencontinue/protocol"

export type SessionRecord = {
  id: SessionId
  title: string
  createdAt: string
  updatedAt: string
  archived?: boolean
  events: SessionEvent[]
}

export type EventDraft =
  | { type: "message.user"; text: string }
  | { type: "agent.selected"; agent: string }
  | { type: "model.selected"; model: string }
  | { type: "run.started"; runId: string; agent?: string; model?: string }
  | { type: "message.assistant.delta"; runId: string; text: string }
  | { type: "thinking.started"; runId: string; step: number }
  | {
      type: "thinking.completed"
      runId: string
      step: number
      text: string
      durationMs: number
    }
  | { type: "run.completed"; runId: string }
  | { type: "run.failed"; runId: string; error: string; interrupted?: boolean }
  | {
      type: "run.retrying"
      runId: string
      attempt: number
      delayMs: number
      error: string
    }
  | {
      type: "compaction.completed"
      uptoSeq: number
      summary: string
      tokensBefore?: number
    }
  | {
      type: "revert.completed"
      uptoSeq: number
      atSeq: number
      restored: string
    }
  | {
      type: "usage"
      runId: string
      inputTokens?: number
      outputTokens?: number
      totalTokens?: number
    }
  | { type: "tool.started"; runId: string; callId: string; name: string; input: unknown }
  | {
      type: "tool.completed"
      runId: string
      callId: string
      output: string
      diff?: string
      failed?: boolean
      exitCode?: number | null
      timedOut?: boolean
      backgroundTaskId?: string
      authorization?: AuthorizationReason
    }
  | { type: "tool.failed"; runId: string; callId: string; error: string }
  | {
      type: "task.started"
      taskId: string
      command: string
      cwd: string
      runId?: string
      callId?: string
    }
  | { type: "task.output"; taskId: string; chunk: string }
  | {
      type: "task.completed"
      taskId: string
      exitCode?: number | null
      failed?: boolean
      timedOut?: boolean
      stopped?: boolean
      error?: string
    }
  | {
      type: "permission.requested"
      requestId: string
      tool: string
      capability: "read" | "write" | "execute"
      input: unknown
      detail?: string
      diff?: string
      action?: string
      resources?: string[]
    }
  | {
      type: "permission.resolved"
      requestId: string
      approved: boolean
      reply?: "once" | "always" | "reject"
      message?: string
    }
  | {
      type: "question.requested"
      requestId: string
      questions: QuestionPrompt[]
    }
  | {
      type: "question.resolved"
      requestId: string
      answers: string[]
      cancelled?: boolean
    }

export type SessionListener = (event: SessionEvent) => void

export type SessionExport = {
  version: 1
  session: {
    id: SessionId
    title: string
    createdAt: string
    updatedAt: string
  }
  events: SessionEvent[]
}

export interface SessionStore {
  create(title?: string): SessionRecord
  /** Hidden sessions are excluded unless `includeArchived` is set. */
  list(options?: { includeArchived?: boolean }): SessionSummary[]
  get(id: SessionId): SessionRecord | undefined
  events(id: SessionId, after?: number): SessionEvent[]
  append(id: SessionId, draft: EventDraft): SessionEvent
  subscribe(id: SessionId, listener: SessionListener): () => void
  snapshot(id: SessionId): SessionSnapshot | undefined
  rename(id: SessionId, title: string): SessionSummary | undefined
  archive(id: SessionId, archived?: boolean): SessionSummary | undefined
  /** Remove the session and its events. */
  delete(id: SessionId): boolean
  exportSession(id: SessionId): SessionExport | undefined
  importSession(data: SessionExport): SessionRecord
  /**
   * Copy the source session's events through `atSeq` into a new session.
   * The source is unchanged; the working tree is untouched.
   */
  fork(id: SessionId, atSeq?: number, title?: string): SessionRecord | undefined
  recover(): void
  close(): void
}
