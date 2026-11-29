import { Box, Text } from "ink"

import { taskStatusLabel, taskTitle, type TaskView } from "../session/tasks.js"
import { theme } from "../theme.js"
import { wrapText } from "../transcript/format/wrap.js"
import { LineText } from "./LineText.js"

function statusGlyph(status: TaskView["status"]): string {
  if (status === "running") return "●"
  if (status === "completed") return "✓"
  if (status === "failed") return "×"
  return "■"
}

function statusColor(status: TaskView["status"]): string | undefined {
  if (status === "running") return theme.working
  if (status === "completed") return theme.success
  if (status === "failed") return theme.danger
  return theme.textMuted
}

export function TaskViewer({
  tasks,
  selected,
  scroll,
  columns,
  rows,
}: {
  tasks: TaskView[]
  selected: number
  scroll: number
  columns: number
  rows: number
}) {
  if (tasks.length === 0) {
    return (
      <Box height={Math.max(1, rows)} flexDirection="column">
        <Text dimColor>No background tasks.</Text>
        <Text dimColor>
          Ask the agent to run a long command with bash background:true.
        </Text>
      </Box>
    )
  }

  const active = tasks[Math.min(selected, tasks.length - 1)] ?? tasks[0]!
  const taskRows = Math.min(tasks.length, 5)
  const taskStart = Math.max(
    0,
    Math.min(selected - Math.floor(taskRows / 2), tasks.length - taskRows),
  )
  const visibleTasks = tasks.slice(taskStart, taskStart + taskRows)
  const viewport = Math.max(3, rows - taskRows - 5)
  const output = active.output.trimEnd()
  const wrapped =
    output === ""
      ? ["(no output yet)"]
      : output
          .replace(/\r\n/g, "\n")
          .split("\n")
          .flatMap((line) => wrapText(line, Math.max(10, columns - 2)))
  const start = Math.min(
    Math.max(0, scroll),
    Math.max(0, wrapped.length - viewport),
  )
  const visible = wrapped.slice(start, start + viewport)
  const hiddenBelow = Math.max(0, wrapped.length - start - viewport)
  const running = tasks.filter((task) => task.status === "running").length

  return (
    <Box height={Math.max(1, rows)} flexDirection="column">
      <Text wrap="truncate">
        <Text color={theme.brand} bold>
          ◆ Tasks
        </Text>
        <Text dimColor>
          {`  ${running} running · ${tasks.length} total`}
        </Text>
      </Text>

      {visibleTasks.map((task, index) => {
        const isActive = taskStart + index === selected
        return (
          <Text key={task.id} wrap="truncate">
            <Text color={isActive ? theme.brand : undefined}>
              {isActive ? "› " : "  "}
            </Text>
            <Text color={statusColor(task.status)}>
              {statusGlyph(task.status)}
            </Text>
            <Text bold={isActive}> {taskTitle(task)}</Text>
            <Text dimColor>
              {`  ${taskStatusLabel(task)}`}
            </Text>
          </Text>
        )
      })}

      <Text dimColor wrap="truncate">
        {"─".repeat(Math.max(1, columns))}
      </Text>

      {start > 0 ? (
        <Text dimColor wrap="truncate">
          {"  "}↑ {start} lines
        </Text>
      ) : null}

      {visible.map((line, index) => (
        <LineText
          key={`${start + index}`}
          line={{ text: `  ${line}`, spans: [{ text: `  ${line}` }] }}
        />
      ))}

      {hiddenBelow > 0 ? (
        <Text dimColor wrap="truncate">
          {"  "}↓ {hiddenBelow} more lines
        </Text>
      ) : null}

      {active.error ? (
        <Text color={theme.danger} wrap="truncate">
          {`  ${active.error}`}
        </Text>
      ) : null}
    </Box>
  )
}
