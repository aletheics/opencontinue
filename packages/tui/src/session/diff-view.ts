export type DiffFileStatus = "added" | "deleted" | "modified"

export type DiffFile = {
  path: string
  status: DiffFileStatus
  patch: string
  added: number
  removed: number
}

function pathFromLine(line: string | undefined): string | undefined {
  if (!line) return undefined
  const value = line.slice(4).trim()
  if (!value || value === "/dev/null") return undefined
  return value.replace(/^[ab]\//, "").replace(/^"|"$/g, "")
}

function parseChunk(lines: string[]): DiffFile | undefined {
  if (lines.length === 0) return undefined
  const patch = lines.join("\n")
  const plus = lines.find((line) => line.startsWith("+++ "))
  const minus = lines.find((line) => line.startsWith("--- "))
  const path = pathFromLine(plus) ?? pathFromLine(minus) ?? "working tree"
  const status: DiffFileStatus = lines.some((line) =>
    line.startsWith("new file mode"),
  )
    ? "added"
    : lines.some((line) => line.startsWith("deleted file mode"))
      ? "deleted"
      : "modified"

  let added = 0
  let removed = 0
  for (const line of lines) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++
    else if (line.startsWith("-") && !line.startsWith("---")) removed++
  }

  return { path, status, patch, added, removed }
}

/** Split a multi-file unified patch into per-file chunks with stats. */
export function parseUnifiedDiff(diff: string): DiffFile[] {
  const lines = diff.replace(/\r\n/g, "\n").split("\n")
  const chunks: string[][] = []
  let current: string[] | undefined

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (current?.length) chunks.push(current)
      current = [line]
      continue
    }
    if (!current) {
      if (!line.trim()) continue
      if (/^(Index: |====|--- |\+\+\+ )/.test(line)) continue
      current = [line]
      continue
    }
    current.push(line)
  }
  if (current?.length) chunks.push(current)

  return chunks
    .map(parseChunk)
    .filter((file): file is DiffFile => file !== undefined)
}
