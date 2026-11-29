import { randomUUID } from "node:crypto"

import type { SessionStore } from "@opencontinue/core"
import type { PermissionGate, ToolRegistry } from "@opencontinue/tools"

import type { BackgroundTaskManager } from "./background.js"

export type RunDirectShellOptions = {
  store: SessionStore
  sessionId: string
  command: string
  tools: ToolRegistry
  permissions: PermissionGate
  workspace: string
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  blockedPaths?: readonly string[]
  backgroundTasks?: BackgroundTaskManager
}

/**
 * Run a user-typed `!command` without a model turn. The command still goes
 * through the runtime broker and is recorded as a normal tool call, so replay,
 * permissions, and history stay consistent.
 */
export async function runDirectShell(
  options: RunDirectShellOptions,
): Promise<void> {
  const command = options.command.trim()
  if (!command) throw new Error("Shell command is empty")

  const runId = randomUUID()
  const callId = randomUUID()
  options.store.append(options.sessionId, {
    type: "message.user",
    text: `!${command}`,
  })
  options.store.append(options.sessionId, { type: "run.started", runId })
  options.store.append(options.sessionId, {
    type: "tool.started",
    runId,
    callId,
    name: "bash",
    input: { command },
  })

  try {
    const result = await options.tools.execute(
      "bash",
      JSON.stringify({ command }),
      {
        workspace: options.workspace,
        sessionId: options.sessionId,
        runId,
        callId,
        signal: options.signal,
        env: options.env,
        blockedPaths: options.blockedPaths,
        background: options.backgroundTasks,
      },
      options.permissions,
    )

    if (result.ok) {
      options.store.append(options.sessionId, {
        type: "tool.completed",
        runId,
        callId,
        output: result.output,
        ...(result.diff === undefined ? {} : { diff: result.diff }),
        ...(result.failed ? { failed: true } : {}),
        ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
        ...(result.timedOut ? { timedOut: true } : {}),
        ...(result.authorization === undefined
          ? {}
          : { authorization: result.authorization }),
      })
    } else {
      options.store.append(options.sessionId, {
        type: "tool.failed",
        runId,
        callId,
        error: result.error,
      })
    }

    if (options.signal?.aborted) {
      options.store.append(options.sessionId, {
        type: "run.failed",
        runId,
        error: "Aborted",
        interrupted: true,
      })
    } else {
      options.store.append(options.sessionId, {
        type: "run.completed",
        runId,
      })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    options.store.append(options.sessionId, {
      type: "tool.failed",
      runId,
      callId,
      error: message,
    })
    options.store.append(options.sessionId, {
      type: "run.failed",
      runId,
      error: message,
      ...(options.signal?.aborted ? { interrupted: true } : {}),
    })
  }
}
