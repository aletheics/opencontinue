import { Box, Text } from "ink"

import { formatDiffLines } from "../transcript/format/index.js"
import { theme } from "../theme.js"
import type { DiffFile } from "../session/diff-view.js"
import { LineText } from "./LineText.js"

function statusLetter(status: DiffFile["status"]): string {
  if (status === "added") return "A"
  if (status === "deleted") return "D"
  return "M"
}

function statusColor(status: DiffFile["status"]): string | undefined {
  if (status === "added") return theme.success
  if (status === "deleted") return theme.danger
  return theme.warning
}

export function DiffViewer({
  files,
  selected,
  scroll,
  columns,
  rows,
}: {
  files: DiffFile[]
  selected: number
  scroll: number
  columns: number
  rows: number
}) {
  if (files.length === 0) {
    return (
      <Box height={Math.max(1, rows)}>
        <Text dimColor>No working tree changes.</Text>
      </Box>
    )
  }

  const active = files[Math.min(selected, files.length - 1)] ?? files[0]!
  const fileRows = Math.min(files.length, 6)
  const fileStart = Math.max(
    0,
    Math.min(selected - Math.floor(fileRows / 2), files.length - fileRows),
  )
  const visibleFiles = files.slice(fileStart, fileStart + fileRows)
  const viewport = Math.max(3, rows - fileRows - 4)
  const patch = formatDiffLines(active.patch, Math.max(10, columns - 2), true, {
    limit: 5_000,
  })
  const start = Math.min(
    Math.max(0, scroll),
    Math.max(0, patch.length - viewport),
  )
  const visible = patch.slice(start, start + viewport)
  const hiddenBelow = Math.max(0, patch.length - start - viewport)

  return (
    <Box height={Math.max(1, rows)} flexDirection="column">
      <Text wrap="truncate">
        <Text color={theme.brand} bold>
          ◆ Diff
        </Text>
        <Text dimColor>
          {"  "}
          {files.length} file{files.length === 1 ? "" : "s"} · {active.path}
        </Text>
      </Text>

      {visibleFiles.map((file, index) => {
        const isActive = fileStart + index === selected
        return (
          <Text key={file.path} wrap="truncate">
            <Text color={isActive ? theme.brand : undefined}>
              {isActive ? "› " : "  "}
            </Text>
            <Text color={statusColor(file.status)}>{statusLetter(file.status)}</Text>
            <Text bold={isActive}> {file.path}</Text>
            <Text color={theme.diffAdd}>{`  +${file.added}`}</Text>
            <Text color={theme.diffRemove}>{` -${file.removed}`}</Text>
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
        <LineText key={`${start + index}`} line={line} />
      ))}

      {hiddenBelow > 0 ? (
        <Text dimColor wrap="truncate">
          {"  "}↓ {hiddenBelow} more lines
        </Text>
      ) : null}
    </Box>
  )
}
