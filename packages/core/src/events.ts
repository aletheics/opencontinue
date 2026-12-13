import type { SessionEvent } from "@opencontinue/protocol"

import type { EventDraft } from "./types.js"

export function buildEvent(
  sessionId: string,
  seq: number,
  at: string,
  draft: EventDraft,
): SessionEvent {
  const base = { sessionId, seq, at }

  switch (draft.type) {
    case "message.user":
      return { ...base, type: draft.type, text: draft.text }
    case "agent.selected":
      return { ...base, type: draft.type, agent: draft.agent }
    case "model.selected":
      return { ...base, type: draft.type, model: draft.model }
    case "run.started":
      return {
        ...base,
        type: draft.type,
        runId: draft.runId,
        ...(draft.agent === undefined ? {} : { agent: draft.agent }),
        ...(draft.model === undefined ? {} : { model: draft.model }),
      }
    case "message.assistant.delta":
      return { ...base, type: draft.type, runId: draft.runId, text: draft.text }
    case "thinking.started":
      return { ...base, type: draft.type, runId: draft.runId, step: draft.step }
    case "thinking.completed":
      return {
        ...base,
        type: draft.type,
        runId: draft.runId,
        step: draft.step,
        text: draft.text,
        durationMs: draft.durationMs,
      }
    case "run.completed":
      return { ...base, type: draft.type, runId: draft.runId }
    case "compaction.completed":
      return {
        ...base,
        type: draft.type,
        uptoSeq: draft.uptoSeq,
        summary: draft.summary,
        ...(draft.tokensBefore === undefined
          ? {}
          : { tokensBefore: draft.tokensBefore }),
      }
    case "revert.completed":
      return {
        ...base,
        type: draft.type,
        uptoSeq: draft.uptoSeq,
        atSeq: draft.atSeq,
        restored: draft.restored,
      }
    case "run.failed":
      return {
        ...base,
        type: draft.type,
        runId: draft.runId,
        error: draft.error,
        ...(draft.interrupted === undefined
          ? {}
          : { interrupted: draft.interrupted }),
      }
    case "run.retrying":
      return {
        ...base,
        type: draft.type,
        runId: draft.runId,
        attempt: draft.attempt,
        delayMs: draft.delayMs,
        error: draft.error,
      }
    case "usage":
      return {
        ...base,
        type: draft.type,
        runId: draft.runId,
        ...(draft.inputTokens === undefined ? {} : { inputTokens: draft.inputTokens }),
        ...(draft.outputTokens === undefined ? {} : { outputTokens: draft.outputTokens }),
        ...(draft.totalTokens === undefined ? {} : { totalTokens: draft.totalTokens }),
      }
    case "tool.started":
      return {
        ...base,
        type: draft.type,
        runId: draft.runId,
        callId: draft.callId,
        name: draft.name,
        input: draft.input,
      }
    case "tool.completed":
      return {
        ...base,
        type: draft.type,
        runId: draft.runId,
        callId: draft.callId,
        output: draft.output,
        ...(draft.diff === undefined ? {} : { diff: draft.diff }),
        ...(draft.failed === undefined ? {} : { failed: draft.failed }),
        ...(draft.exitCode === undefined ? {} : { exitCode: draft.exitCode }),
        ...(draft.timedOut === undefined ? {} : { timedOut: draft.timedOut }),
        ...(draft.backgroundTaskId === undefined
          ? {}
          : { backgroundTaskId: draft.backgroundTaskId }),
        ...(draft.authorization === undefined
          ? {}
          : { authorization: draft.authorization }),
      }
    case "tool.failed":
      return {
        ...base,
        type: draft.type,
        runId: draft.runId,
        callId: draft.callId,
        error: draft.error,
      }
    case "task.started":
      return {
        ...base,
        type: draft.type,
        taskId: draft.taskId,
        command: draft.command,
        cwd: draft.cwd,
        ...(draft.runId === undefined ? {} : { runId: draft.runId }),
        ...(draft.callId === undefined ? {} : { callId: draft.callId }),
      }
    case "task.output":
      return {
        ...base,
        type: draft.type,
        taskId: draft.taskId,
        chunk: draft.chunk,
      }
    case "task.completed":
      return {
        ...base,
        type: draft.type,
        taskId: draft.taskId,
        ...(draft.exitCode === undefined ? {} : { exitCode: draft.exitCode }),
        ...(draft.failed === undefined ? {} : { failed: draft.failed }),
        ...(draft.timedOut === undefined ? {} : { timedOut: draft.timedOut }),
        ...(draft.stopped === undefined ? {} : { stopped: draft.stopped }),
        ...(draft.error === undefined ? {} : { error: draft.error }),
      }
    case "permission.requested":
      return {
        ...base,
        type: draft.type,
        requestId: draft.requestId,
        tool: draft.tool,
        capability: draft.capability,
        input: draft.input,
        ...(draft.detail === undefined ? {} : { detail: draft.detail }),
        ...(draft.diff === undefined ? {} : { diff: draft.diff }),
        ...(draft.action === undefined ? {} : { action: draft.action }),
        ...(draft.resources === undefined ? {} : { resources: draft.resources }),
      }
    case "permission.resolved":
      return {
        ...base,
        type: draft.type,
        requestId: draft.requestId,
        approved: draft.approved,
        ...(draft.reply === undefined ? {} : { reply: draft.reply }),
        ...(draft.message === undefined ? {} : { message: draft.message }),
      }
    case "question.requested":
      return {
        ...base,
        type: draft.type,
        requestId: draft.requestId,
        questions: draft.questions,
      }
    case "question.resolved":
      return {
        ...base,
        type: draft.type,
        requestId: draft.requestId,
        answers: draft.answers,
        ...(draft.cancelled === undefined ? {} : { cancelled: draft.cancelled }),
      }
  }
}

/** Strip the event envelope so an event can be replayed into another session. */
export function draftOf(event: SessionEvent): EventDraft | null {
  switch (event.type) {
    case "session.created":
      return null
    case "message.user":
      return { type: event.type, text: event.text }
    case "agent.selected":
      return { type: event.type, agent: event.agent }
    case "model.selected":
      return { type: event.type, model: event.model }
    case "run.started":
      return {
        type: event.type,
        runId: event.runId,
        ...(event.agent === undefined ? {} : { agent: event.agent }),
        ...(event.model === undefined ? {} : { model: event.model }),
      }
    case "message.assistant.delta":
      return { type: event.type, runId: event.runId, text: event.text }
    case "thinking.started":
      return { type: event.type, runId: event.runId, step: event.step }
    case "thinking.completed":
      return {
        type: event.type,
        runId: event.runId,
        step: event.step,
        text: event.text,
        durationMs: event.durationMs,
      }
    case "run.completed":
      return { type: event.type, runId: event.runId }
    case "compaction.completed":
      return {
        type: event.type,
        uptoSeq: event.uptoSeq,
        summary: event.summary,
        ...(event.tokensBefore === undefined
          ? {}
          : { tokensBefore: event.tokensBefore }),
      }
    case "revert.completed":
      return {
        type: event.type,
        uptoSeq: event.uptoSeq,
        atSeq: event.atSeq,
        restored: event.restored,
      }
    case "run.failed":
      return {
        type: event.type,
        runId: event.runId,
        error: event.error,
        ...(event.interrupted === undefined
          ? {}
          : { interrupted: event.interrupted }),
      }
    case "run.retrying":
      return {
        type: event.type,
        runId: event.runId,
        attempt: event.attempt,
        delayMs: event.delayMs,
        error: event.error,
      }
    case "usage":
      return {
        type: event.type,
        runId: event.runId,
        ...(event.inputTokens === undefined ? {} : { inputTokens: event.inputTokens }),
        ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
        ...(event.totalTokens === undefined ? {} : { totalTokens: event.totalTokens }),
      }
    case "tool.started":
      return {
        type: event.type,
        runId: event.runId,
        callId: event.callId,
        name: event.name,
        input: event.input,
      }
    case "tool.completed":
      return {
        type: event.type,
        runId: event.runId,
        callId: event.callId,
        output: event.output,
        ...(event.diff === undefined ? {} : { diff: event.diff }),
        ...(event.failed === undefined ? {} : { failed: event.failed }),
        ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
        ...(event.timedOut === undefined ? {} : { timedOut: event.timedOut }),
        ...(event.backgroundTaskId === undefined
          ? {}
          : { backgroundTaskId: event.backgroundTaskId }),
        ...(event.authorization === undefined
          ? {}
          : { authorization: event.authorization }),
      }
    case "tool.failed":
      return {
        type: event.type,
        runId: event.runId,
        callId: event.callId,
        error: event.error,
      }
    case "task.started":
      return {
        type: event.type,
        taskId: event.taskId,
        command: event.command,
        cwd: event.cwd,
        ...(event.runId === undefined ? {} : { runId: event.runId }),
        ...(event.callId === undefined ? {} : { callId: event.callId }),
      }
    case "task.output":
      return {
        type: event.type,
        taskId: event.taskId,
        chunk: event.chunk,
      }
    case "task.completed":
      return {
        type: event.type,
        taskId: event.taskId,
        ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
        ...(event.failed === undefined ? {} : { failed: event.failed }),
        ...(event.timedOut === undefined ? {} : { timedOut: event.timedOut }),
        ...(event.stopped === undefined ? {} : { stopped: event.stopped }),
        ...(event.error === undefined ? {} : { error: event.error }),
      }
    case "permission.requested":
      return {
        type: event.type,
        requestId: event.requestId,
        tool: event.tool,
        capability: event.capability,
        input: event.input,
        ...(event.detail === undefined ? {} : { detail: event.detail }),
        ...(event.diff === undefined ? {} : { diff: event.diff }),
        ...(event.action === undefined ? {} : { action: event.action }),
        ...(event.resources === undefined ? {} : { resources: event.resources }),
      }
    case "permission.resolved":
      return {
        type: event.type,
        requestId: event.requestId,
        approved: event.approved,
        ...(event.reply === undefined ? {} : { reply: event.reply }),
        ...(event.message === undefined ? {} : { message: event.message }),
      }
    case "question.requested":
      return {
        type: event.type,
        requestId: event.requestId,
        questions: event.questions,
      }
    case "question.resolved":
      return {
        type: event.type,
        requestId: event.requestId,
        answers: event.answers,
        ...(event.cancelled === undefined ? {} : { cancelled: event.cancelled }),
      }
  }
}
