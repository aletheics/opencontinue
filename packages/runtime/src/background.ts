import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"

import type { SessionStore } from "@opencontinue/core"
import type { BackgroundTaskStatus } from "@opencontinue/protocol"
import {
  decodeOutput,
  killProcessTree,
  resolveShell,
  type BackgroundTaskStart,
} from "@opencontinue/tools"

const DEFAULT_MAX_OUTPUT = 50_000
const CHUNK_SIZE = 4_000

export type BackgroundTaskView = {
  id: string
  sessionId: string
  command: string
  cwd: string
  startedAt: string
  endedAt?: string
  status: BackgroundTaskStatus
  exitCode?: number | null
  failed?: boolean
  stopped?: boolean
  error?: string
  output: string
}

type TaskRecord = BackgroundTaskView & {
  child: ChildProcess
  raw: Buffer[]
  bytes: number
  decoded: string
  truncated: boolean
  truncationNoted: boolean
}

export type BackgroundTaskManagerOptions = {
  maxOutputChars?: number
}

/**
 * Owns shell processes that outlive a tool call. Every state transition is
 * appended to the session log, so replay reconstructs the task list.
 */
export class BackgroundTaskManager {
  private readonly tasks = new Map<string, TaskRecord>()
  private readonly maxOutput: number
  private closed = false

  constructor(
    private readonly store: SessionStore,
    options: BackgroundTaskManagerOptions = {},
  ) {
    this.maxOutput = Math.max(1_000, options.maxOutputChars ?? DEFAULT_MAX_OUTPUT)
  }

  start(input: BackgroundTaskStart): { id: string } {
    if (this.closed) throw new Error("Background tasks are closed")
    const id = randomUUID()
    const shell = resolveShell(input.command)
    const child = spawn(shell.file, shell.args, {
      cwd: input.cwd,
      env: {
        ...(input.env ?? process.env),
        OPENCONTINUE_SESSION_ID: input.sessionId,
      },
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    })

    const record: TaskRecord = {
      id,
      sessionId: input.sessionId,
      command: input.command,
      cwd: input.cwd,
      startedAt: new Date().toISOString(),
      status: "running",
      child,
      raw: [],
      bytes: 0,
      decoded: "",
      output: "",
      truncated: false,
      truncationNoted: false,
    }
    this.tasks.set(id, record)

    try {
      this.store.append(input.sessionId, {
        type: "task.started",
        taskId: id,
        command: input.command,
        cwd: input.cwd,
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        ...(input.callId === undefined ? {} : { callId: input.callId }),
      })
    } catch (error) {
      this.tasks.delete(id)
      killProcessTree(child)
      throw error
    }

    child.stdout?.on("data", (chunk: Buffer) => this.capture(record, chunk))
    child.stderr?.on("data", (chunk: Buffer) => this.capture(record, chunk))
    child.on("error", (error) => {
      record.error = error instanceof Error ? error.message : String(error)
      this.finish(record, null)
    })
    child.on("close", (code) => this.finish(record, code))

    return { id }
  }

  list(sessionId: string): BackgroundTaskView[] {
    return [...this.tasks.values()]
      .filter((task) => task.sessionId === sessionId)
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
      .map(publicRecord)
  }

  get(sessionId: string, taskId: string): BackgroundTaskView | undefined {
    const task = this.tasks.get(taskId)
    return task?.sessionId === sessionId ? publicRecord(task) : undefined
  }

  stop(sessionId: string, taskId: string): boolean {
    const task = this.tasks.get(taskId)
    if (!task || task.sessionId !== sessionId || task.status !== "running") {
      return false
    }
    task.stopped = true
    killProcessTree(task.child)
    return true
  }

  stopAll(sessionId: string): void {
    for (const task of this.tasks.values()) {
      if (task.sessionId === sessionId && task.status === "running") {
        task.stopped = true
        killProcessTree(task.child)
      }
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const task of this.tasks.values()) {
      if (task.status === "running") {
        task.stopped = true
        killProcessTree(task.child)
      }
    }
  }

  private capture(record: TaskRecord, chunk: Buffer): void {
    if (record.status !== "running") return

    const maxBytes = this.maxOutput * 4
    if (record.bytes < maxBytes) {
      const take = chunk.subarray(0, maxBytes - record.bytes)
      record.raw.push(Buffer.from(take))
      record.bytes += take.length
      if (take.length < chunk.length) record.truncated = true
    }

    const decoded = decodeOutput(Buffer.concat(record.raw))
    if (decoded.length <= record.decoded.length) return

    const delta = decoded.slice(record.decoded.length)
    record.decoded = decoded
    const room = this.maxOutput - record.output.length
    if (room > 0) {
      const take = delta.slice(0, room)
      record.output += take
      this.emitOutput(record, take)
      if (take.length < delta.length) record.truncated = true
    } else if (delta.length > 0) {
      record.truncated = true
    }

    if (record.truncated && !record.truncationNoted) {
      record.truncationNoted = true
      const note = "\n...(truncated)"
      record.output += note
      this.appendOutput(record, note)
    }
  }

  private emitOutput(record: TaskRecord, text: string): void {
    for (let index = 0; index < text.length; index += CHUNK_SIZE) {
      this.appendOutput(record, text.slice(index, index + CHUNK_SIZE))
    }
  }

  private appendOutput(record: TaskRecord, chunk: string): void {
    if (!chunk) return
    try {
      this.store.append(record.sessionId, {
        type: "task.output",
        taskId: record.id,
        chunk,
      })
    } catch {
      // The session may have been removed while the task was running.
    }
  }

  private finish(record: TaskRecord, code: number | null): void {
    if (record.status !== "running") return
    record.status = record.stopped
      ? "stopped"
      : code === 0 && record.error === undefined
        ? "completed"
        : "failed"
    record.exitCode = code
    record.failed = record.status === "failed"
    record.endedAt = new Date().toISOString()

    try {
      this.store.append(record.sessionId, {
        type: "task.completed",
        taskId: record.id,
        exitCode: code,
        ...(record.failed ? { failed: true } : {}),
        ...(record.stopped ? { stopped: true } : {}),
        ...(record.error === undefined ? {} : { error: record.error }),
      })
    } catch {
      // The session may have been removed while the task was running.
    }
  }
}

function publicRecord(record: TaskRecord): BackgroundTaskView {
  return {
    id: record.id,
    sessionId: record.sessionId,
    command: record.command,
    cwd: record.cwd,
    startedAt: record.startedAt,
    ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
    status: record.status,
    ...(record.exitCode === undefined ? {} : { exitCode: record.exitCode }),
    ...(record.failed === undefined ? {} : { failed: record.failed }),
    ...(record.stopped === undefined ? {} : { stopped: record.stopped }),
    ...(record.error === undefined ? {} : { error: record.error }),
    output: record.output,
  }
}
