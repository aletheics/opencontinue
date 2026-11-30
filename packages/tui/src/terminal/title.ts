import path from "node:path"

function clean(value: string, max = 80): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
}

/**
 * Last path segment, accepting either separator so a Windows workspace stays
 * readable when the tests or the CLI run on another platform.
 */
function folderName(workspace: string, fallback: string): string {
  const resolved = path.resolve(workspace).replace(/[\\/]+$/, "")
  const folder = resolved.split(/[\\/]/).pop() ?? ""
  return folder || fallback
}

/** Product title for the terminal tab: an OpenContinue mark plus folder. */
export function terminalTitle(workspace: string): string {
  return `◈ OpenContinue · ${clean(folderName(workspace, "workspace"), 48)}`
}

/** OSC 0 names icon and tab; OSC 1/2 keep terminals that split the two. */
export function terminalTitleSequence(title: string): string {
  const safe = clean(title)
  return `\x1b]0;${safe}\x07\x1b]1;${safe}\x07\x1b]2;${safe}\x07`
}

export type TerminalTitleStream = {
  isTTY?: boolean
  write(chunk: string): unknown
}

/**
 * Set the tab title and process name while the TUI runs. Returns a restore
 * function that leaves the folder name behind for the shell prompt.
 */
export function setTerminalTitle(
  workspace: string,
  options: {
    stream?: TerminalTitleStream
    env?: NodeJS.ProcessEnv
    title?: string
  } = {},
): () => void {
  const stream = options.stream ?? process.stdout
  const env = options.env ?? process.env
  if (!stream.isTTY || env.OPENCONTINUE_NO_TITLE === "1") return () => {}

  const previous = process.title
  const title = options.title ?? terminalTitle(workspace)
  const folder = folderName(workspace, "Terminal")
  stream.write(terminalTitleSequence(title))
  try {
    process.title = title
  } catch {
    // Some platforms do not allow changing the process title.
  }

  return () => {
    stream.write(terminalTitleSequence(folder))
    try {
      process.title = previous
    } catch {
      // Ignore platforms that reject process.title.
    }
  }
}
