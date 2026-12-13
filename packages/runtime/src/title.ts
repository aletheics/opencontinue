import type { SessionStore } from "@opencontinue/core"

const GENERIC_TITLES = new Set([
  "Untitled session",
  "OpenContinue session",
  "OpenContinue TUI",
  "New session",
  "",
])

/** A short title from the first meaningful line of a prompt. */
export function deriveSessionTitle(text: string): string | undefined {
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find(Boolean)
  if (!line) return undefined
  if (line.startsWith("/") || line.startsWith("!")) return undefined

  let title = line
    .replace(/^[#>*\-\d.)\s]+/, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (title.length < 3) return undefined
  if (title.length > 60) title = `${title.slice(0, 57).trimEnd()}…`
  return title
}

export function isGenericTitle(title: string): boolean {
  return GENERIC_TITLES.has(title.trim())
}

/**
 * Rename a session from its first prompt. This is deterministic and makes no
 * provider call; an explicit project or user title is never overwritten.
 */
export function maybeTitleFromPrompt(
  store: SessionStore,
  sessionId: string,
  text: string,
): string | undefined {
  if (process.env.OPENCONTINUE_AUTO_TITLE === "0") return undefined
  const session = store.get(sessionId)
  if (!session || !isGenericTitle(session.title)) return undefined
  const title = deriveSessionTitle(text)
  if (!title) return undefined
  store.rename(sessionId, title)
  return title
}
