import type {
  BackgroundTaskSnapshot,
  BackgroundTaskStatus,
  SessionEvent,
} from "@opencontinue/protocol"

export type TaskView = {
  id: string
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
  runId?: string
  callId?: string
}

const MAX_TASK_OUTPUT = 50_000

function upsert(tasks: TaskView[], task: TaskView): TaskView[] {
  const index = tasks.findIndex((item) => item.id === task.id)
  if (index === -1) return [...tasks, task]
  const next = [...tasks]
  next[index] = { ...tasks[index], ...task }
  return next
}

export function reduceTasks(tasks: TaskView[], event: SessionEvent): TaskView[] {
  if (event.type === "task.started") {
    return upsert(tasks, {
      id: event.taskId,
      command: event.command,
      cwd: event.cwd,
      startedAt: event.at,
      status: "running",
      output: "",
      ...(event.runId === undefined ? {} : { runId: event.runId }),
      ...(event.callId === undefined ? {} : { callId: event.callId }),
    })
  }

  if (event.type === "task.output") {
    return tasks.map((task) =>
      task.id === event.taskId
        ? {
            ...task,
            output: `${task.output}${event.chunk}`.slice(-MAX_TASK_OUTPUT),
          }
        : task,
    )
  }

  if (event.type === "task.completed") {
    return tasks.map((task) =>
      task.id === event.taskId
        ? {
            ...task,
            status: event.stopped
              ? "stopped"
              : event.failed || event.error
                ? "failed"
                : "completed",
            endedAt: event.at,
            ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
            ...(event.failed === undefined ? {} : { failed: event.failed }),
            ...(event.stopped === undefined ? {} : { stopped: event.stopped }),
            ...(event.error === undefined ? {} : { error: event.error }),
          }
        : task,
    )
  }

  return tasks
}

export function mergeTaskSnapshots(
  tasks: TaskView[],
  snapshots: BackgroundTaskSnapshot[],
): TaskView[] {
  let merged = tasks
  for (const snapshot of snapshots) {
    merged = upsert(merged, {
      id: snapshot.id,
      command: snapshot.command,
      cwd: snapshot.cwd,
      startedAt: snapshot.startedAt,
      status: snapshot.status,
      output: snapshot.output.slice(-MAX_TASK_OUTPUT),
      ...(snapshot.endedAt === undefined ? {} : { endedAt: snapshot.endedAt }),
      ...(snapshot.exitCode === undefined ? {} : { exitCode: snapshot.exitCode }),
    })
  }
  return merged
}

/** Running tasks first, then newest completed tasks. */
export function orderedTasks(tasks: TaskView[]): TaskView[] {
  return [...tasks].sort((left, right) => {
    if (left.status === "running" && right.status !== "running") return -1
    if (right.status === "running" && left.status !== "running") return 1
    return right.startedAt.localeCompare(left.startedAt)
  })
}

export function taskStatusLabel(task: TaskView): string {
  if (task.status === "running") return "running"
  if (task.status === "stopped") return "stopped"
  if (task.status === "failed") return `failed${task.exitCode ? ` (${task.exitCode})` : ""}`
  return "completed"
}

export function taskTitle(task: TaskView): string {
  return task.command.split(/\r?\n/)[0]?.trim() || task.command
}
