import { describe, expect, it } from "vitest"

import type { SessionEvent } from "@opencontinue/protocol"

import {
  mergeTaskSnapshots,
  orderedTasks,
  reduceTasks,
  taskStatusLabel,
  taskTitle,
  type TaskView,
} from "./tasks.js"

const base = {
  sessionId: "00000000-0000-4000-8000-000000000000",
  seq: 1,
  at: "2026-11-29T00:00:00.000Z",
}

function event<T extends SessionEvent>(value: T): T {
  return value
}

describe("task timeline", () => {
  it("tracks start, output, and completion", () => {
    let tasks: TaskView[] = []
    tasks = reduceTasks(
      tasks,
      event({
        ...base,
        type: "task.started",
        taskId: "task-1",
        command: "npm run dev",
        cwd: "/workspace",
      }),
    )
    tasks = reduceTasks(
      tasks,
      event({
        ...base,
        seq: 2,
        type: "task.output",
        taskId: "task-1",
        chunk: "ready\n",
      }),
    )
    tasks = reduceTasks(
      tasks,
      event({
        ...base,
        seq: 3,
        type: "task.completed",
        taskId: "task-1",
        exitCode: 0,
      }),
    )

    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({
      id: "task-1",
      status: "completed",
      output: "ready\n",
      exitCode: 0,
    })
  })

  it("marks stopped and failed tasks", () => {
    let tasks: TaskView[] = []
    tasks = reduceTasks(
      tasks,
      event({
        ...base,
        type: "task.started",
        taskId: "task-1",
        command: "serve",
        cwd: ".",
      }),
    )
    tasks = reduceTasks(
      tasks,
      event({
        ...base,
        seq: 2,
        type: "task.completed",
        taskId: "task-1",
        stopped: true,
      }),
    )
    expect(tasks[0]?.status).toBe("stopped")

    tasks = reduceTasks(
      tasks,
      event({
        ...base,
        seq: 3,
        type: "task.completed",
        taskId: "task-1",
        failed: true,
        exitCode: 2,
      }),
    )
    expect(tasks[0]?.status).toBe("failed")
    expect(taskStatusLabel(tasks[0]!)).toBe("failed (2)")
  })

  it("merges snapshots over event state and orders running first", () => {
    const tasks: TaskView[] = [
      {
        id: "done",
        command: "old",
        cwd: ".",
        startedAt: "2026-11-29T00:00:00.000Z",
        status: "completed",
        output: "",
      },
      {
        id: "run",
        command: "serve",
        cwd: ".",
        startedAt: "2026-11-29T00:01:00.000Z",
        status: "running",
        output: "",
      },
    ]

    const merged = mergeTaskSnapshots(tasks, [
      {
        id: "run",
        command: "serve",
        cwd: ".",
        startedAt: "2026-11-29T00:01:00.000Z",
        status: "running",
        output: "listening\n",
      },
    ])

    expect(merged.find((task) => task.id === "run")?.output).toBe("listening\n")
    expect(orderedTasks(merged).map((task) => task.id)).toEqual(["run", "done"])
    expect(taskTitle(orderedTasks(merged)[0]!)).toBe("serve")
  })
})
