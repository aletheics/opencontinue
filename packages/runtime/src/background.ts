import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"

import type { SessionStore } from "@opencontinue/core"
import type { BackgroundTaskStatus } from "@opencontinue/protocol"
import {
  decodeOutput,
  killProcessTree,
  resolveShell,
  type BackgroundTaskStart,
  type ForegroundShellInput,
  type ToolOutput,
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

type ProcessRecord = {
  id: string
  sessionId: string
  command: string
  cwd: string
  startedAt: string
  child: ChildProcess
  raw: Buffer[]
  bytes: number
  decoded: string
  output: string
  truncated: boolean
  truncationNoted: boolean
  promoted: boolean
  settled: boolean
  ended: boolean
  status: BackgroundTaskStatus
  endedAt?: string
  exitCode?: number | null
  failed?: boolean
  stopped?: boolean
  error?: string
  timedOut?: boolean
  runId?: string
  callId?: string
  resolve?: (output: ToolOutput) => void
  reject?: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
  forceTimer?: ReturnType<typeof setTimeout>
  abort?: () => void
  signal?: AbortSignal
}

export type BackgroundTaskManagerOptions = {
  maxOutputChars?: number
}

/**
 * Owns shell processes that outlive a tool call. Foreground commands can be
 * promoted to tasks without restarting them; every task transition is
 * appended to the session log.
 */
export class BackgroundTaskManager {
  private readonly tasks = new Map<string, ProcessRecord>()
  private readonly foregrounds = new Map<string, ProcessRecord>()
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
    const record = this.createRecord(id, input.sessionId, input.command, input.cwd, {
      promoted: true,
      settled: true,
      runId: input.runId,
      callId: input.callId,
    })
    this.spawn(record, input.env)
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
      killProcessTree(record.child)
      throw error
    }

    return { id }
  }

  /** Run a foreground command that `promote` can hand to the task list. */
  async runForeground(input: ForegroundShellInput): Promise<ToolOutput> {
    if (this.closed) throw new Error("Background tasks are closed")
    if (this.foregrounds.has(input.sessionId)) {
      throw new Error("Another foreground command is already running")
    }

    const record = this.createRecord(
      `fg:${randomUUID()}`,
      input.sessionId,
      input.command,
      input.cwd,
      {
        promoted: false,
        settled: false,
        runId: input.runId,
        callId: input.callId,
      },
    )
    record.signal = input.signal

    const promise = new Promise<ToolOutput>((resolve, reject) => {
      record.resolve = resolve
      record.reject = reject
    })

    this.foregrounds.set(input.sessionId, record)

    try {
      this.spawn(record, input.env)
    } catch (error) {
      this.foregrounds.delete(input.sessionId)
      this.cleanup(record)
      record.settled = true
      throw error
    }

    const timeoutMs = input.timeoutMs ?? 120_000
    record.timer = setTimeout(() => {
      record.timedOut = true
      this.stopProcess(record)
    }, timeoutMs)

    record.abort = () => this.stopProcess(record)
    if (input.signal?.aborted) record.abort()
    else input.signal?.addEventListener("abort", record.abort, { once: true })

    return promise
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

  /**
   * Move the session's foreground command into the task list. The child keeps
   * running; the foreground tool call resolves with the new task id.
   */
  promote(sessionId: string): boolean {
    const record = this.foregrounds.get(sessionId)
    if (!record || record.ended || record.promoted) return false

    const taskId = randomUUID()
    record.id = taskId
    record.promoted = true
    record.status = "running"
    this.foregrounds.delete(sessionId)
    this.tasks.set(taskId, record)
    this.clearTimers(record)
    if (record.signal && record.abort) {
      record.signal.removeEventListener("abort", record.abort)
    }

    try {
      this.store.append(sessionId, {
        type: "task.started",
        taskId,
        command: record.command,
        cwd: record.cwd,
        ...(record.runId === undefined ? {} : { runId: record.runId }),
        ...(record.callId === undefined ? {} : { callId: record.callId }),
      })
    } catch {
      // The session may have been removed while the run was active.
    }

    if (record.output) this.emitOutput(record, record.output)
    if (record.truncated && !record.truncationNoted) {
      record.truncationNoted = true
      this.appendOutput(record, "\n...(truncated)")
    }

    record.settled = true
    record.resolve?.({
      output: `Moved to background task ${taskId}: ${record.command}\nUse /tasks to view output or stop it.`,
      backgroundTaskId: taskId,
    })
    return true
  }

  stop(sessionId: string, taskId: string): boolean {
    const task = this.tasks.get(taskId)
    if (!task || task.sessionId !== sessionId || task.status !== "running") {
      return false
    }
    task.stopped = true
    this.stopProcess(task)
    return true
  }

  stopAll(sessionId: string): void {
    for (const task of this.tasks.values()) {
      if (task.sessionId === sessionId && task.status === "running") {
        task.stopped = true
        this.stopProcess(task)
      }
    }
    const foreground = this.foregrounds.get(sessionId)
    if (foreground) {
      foreground.stopped = true
      this.stopProcess(foreground)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const task of this.tasks.values()) {
      if (task.status === "running") {
        task.stopped = true
        this.stopProcess(task)
      }
    }
    for (const foreground of this.foregrounds.values()) {
      foreground.stopped = true
      this.stopProcess(foreground)
    }
  }

  private createRecord(
    id: string,
    sessionId: string,
    command: string,
    cwd: string,
    options: {
      promoted: boolean
      settled: boolean
      runId?: string
      callId?: string
    },
  ): ProcessRecord {
    return {
      id,
      sessionId,
      command,
      cwd,
      startedAt: new Date().toISOString(),
      child: undefined as unknown as ChildProcess,
      raw: [],
      bytes: 0,
      decoded: "",
      output: "",
      truncated: false,
      truncationNoted: false,
      promoted: options.promoted,
      settled: options.settled,
      ended: false,
      status: "running",
      ...(options.runId === undefined ? {} : { runId: options.runId }),
      ...(options.callId === undefined ? {} : { callId: options.callId }),
    }
  }

  private spawn(record: ProcessRecord, env?: NodeJS.ProcessEnv): void {
    const shell = resolveShell(record.command)
    const child = spawn(shell.file, shell.args, {
      cwd: record.cwd,
      env: {
        ...(env ?? process.env),
        OPENCONTINUE_SESSION_ID: record.sessionId,
      },
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    })
    record.child = child

    child.stdout?.on("data", (chunk: Buffer) => this.capture(record, chunk))
    child.stderr?.on("data", (chunk: Buffer) => this.capture(record, chunk))
    child.on("error", (error) => {
      record.error = error instanceof Error ? error.message : String(error)
      this.finish(record, null)
    })
    child.on("close", (code) => this.finish(record, code))
  }

  private capture(record: ProcessRecord, chunk: Buffer): void {
    if (record.ended) return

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
      if (record.promoted) this.emitOutput(record, take)
      if (take.length < delta.length) record.truncated = true
    } else if (delta.length > 0) {
      record.truncated = true
    }

    if (record.promoted && record.truncated && !record.truncationNoted) {
      record.truncationNoted = true
      const note = "\n...(truncated)"
      record.output += note
      this.appendOutput(record, note)
    }
  }

  private emitOutput(record: ProcessRecord, text: string): void {
    for (let index = 0; index < text.length; index += CHUNK_SIZE) {
      this.appendOutput(record, text.slice(index, index + CHUNK_SIZE))
    }
  }

  private appendOutput(record: ProcessRecord, chunk: string): void {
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

  private finish(record: ProcessRecord, code: number | null): void {
    if (record.ended) return
    record.ended = true
    this.clearTimers(record)
    if (record.signal && record.abort) {
      record.signal.removeEventListener("abort", record.abort)
    }
    if (this.foregrounds.get(record.sessionId) === record) {
      this.foregrounds.delete(record.sessionId)
    }

    if (record.promoted) {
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
          ...(record.timedOut ? { timedOut: true } : {}),
          ...(record.error === undefined ? {} : { error: record.error }),
        })
      } catch {
        // The session may have been removed while the task was running.
      }
      return
    }

    if (!record.settled) {
      record.settled = true
      record.resolve?.(foregroundOutput(record, code))
    }
  }

  private stopProcess(record: ProcessRecord): void {
    killProcessTree(record.child)
    if (process.platform !== "win32" && !record.forceTimer) {
      record.forceTimer = setTimeout(() => {
        killProcessTree(record.child, "SIGKILL")
      }, 2_000)
    }
  }

  private clearTimers(record: ProcessRecord): void {
    if (record.timer) clearTimeout(record.timer)
    if (record.forceTimer) clearTimeout(record.forceTimer)
    record.timer = undefined
    record.forceTimer = undefined
  }

  private cleanup(record: ProcessRecord): void {
    this.clearTimers(record)
    if (record.signal && record.abort) {
      record.signal.removeEventListener("abort", record.abort)
    }
  }
}

function foregroundOutput(
  record: ProcessRecord,
  code: number | null,
): ToolOutput {
  let output = record.output.trimEnd()
  if (record.truncated && !output.endsWith("...(truncated)")) {
    output = `${output}\n...(truncated)`
  }
  if (record.error) output = [output, record.error].filter(Boolean).join("\n")

  const failed = code !== 0 || record.timedOut === true || record.error !== undefined
  return {
    output: [
      output,
      failed
        ? `Exit code ${code ?? "null"}${record.timedOut ? " (timed out)" : ""}`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
    failed,
    exitCode: code,
    ...(record.timedOut ? { timedOut: true } : {}),
  }
}

function publicRecord(record: ProcessRecord): BackgroundTaskView {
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
