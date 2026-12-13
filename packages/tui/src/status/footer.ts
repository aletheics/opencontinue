import { glyphs } from "../glyphs.js"
import { modeName, type PermissionMode } from "../permissions/types.js"
import { theme } from "../theme.js"
import { textWidth, truncateToWidth } from "../transcript/format/wrap.js"

/** Claude Code-style mode strip: `▸▸ auto mode on`. */
export function modeLabel(mode: PermissionMode): string {
  const name = modeName(mode).toLowerCase()
  return `${glyphs.mode} ${name} mode${mode === "auto" ? " on" : ""}`
}

/** Auto is warm gold, Plan is soft blue, Manual stays neutral. */
export function modeTint(mode: PermissionMode): string | undefined {
  if (mode === "auto") return theme.tool
  if (mode === "plan") return theme.info
  return theme.textSecondary
}

export type FooterLayout = {
  branch: string
  left: string
  right: string
}

/**
 * Status strip: branch and mode on the left, help on the right. The mode line
 * follows Claude Code: `▸▸ auto mode on (shift+tab to cycle) · esc to
 * interrupt · agent build`. Optional parts drop from the right as the terminal
 * narrows; help drops first, then the branch, then the mode is clipped.
 */
export function footerLayout(options: {
  mode: PermissionMode
  branch?: string
  columns: number
  agent?: string
  busy?: boolean
}): FooterLayout {
  const mode = modeLabel(options.mode)
  const cycle = "(shift+tab to cycle)"
  const interrupt = options.busy ? "esc to interrupt" : undefined
  const agent = options.agent ? `agent ${options.agent}` : undefined

  const base = `${mode} ${cycle}`
  const candidates: readonly string[] = [
    [base, interrupt, agent]
      .filter((part): part is string => Boolean(part))
      .join(" · "),
    [base, interrupt]
      .filter((part): part is string => Boolean(part))
      .join(" · "),
    base,
    mode,
  ]

  let branch = options.branch ?? ""
  let showHelp = true

  const right = () => (showHelp ? `${glyphs.approval} help` : "")
  const fits = (left: string) =>
    (branch ? textWidth(branch) + 2 : 0) +
      textWidth(left) +
      2 +
      textWidth(right()) <=
    options.columns

  while (true) {
    for (const left of candidates) {
      if (fits(left)) return { branch, left, right: right() }
    }
    if (showHelp) showHelp = false
    else if (branch) branch = ""
    else break
  }

  return {
    branch: "",
    left: truncateToWidth(candidates[0]!, Math.max(1, options.columns)),
    right: "",
  }
}
