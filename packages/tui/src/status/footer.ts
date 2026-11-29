import { glyphs } from "../glyphs.js"
import { modeName, type PermissionMode } from "../permissions/types.js"
import { theme } from "../theme.js"
import { textWidth, truncateToWidth } from "../transcript/format/wrap.js"

export function modeLabel(mode: PermissionMode): string {
  const glyph = mode === "auto" ? glyphs.auto : mode === "plan" ? glyphs.plan : glyphs.confirm
  return `${glyph} ${modeName(mode)}`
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
 * Status strip: branch and mode on the left, help on the right. The groups
 * are spread apart instead of chained into one dense string. Help drops
 * first, then branch, then the mode is clipped, so narrow terminals never
 * wrap or collide. Tokens stay on the activity line, matching the runtime
 * readout instead of competing for footer space.
 */
export function footerLayout(options: {
  mode: PermissionMode
  branch?: string
  columns: number
}): FooterLayout {
  const left = modeLabel(options.mode)
  let branch = options.branch ?? ""
  let showHelp = true

  const right = () => (showHelp ? `${glyphs.approval} help` : "")
  const fits = () =>
    (branch ? textWidth(branch) + 2 : 0) +
      textWidth(left) +
      2 +
      textWidth(right()) <=
    options.columns

  while (!fits()) {
    if (showHelp) showHelp = false
    else if (branch) branch = ""
    else break
  }

  if (fits()) return { branch, left, right: right() }

  return {
    branch: "",
    left: truncateToWidth(left, Math.max(1, options.columns)),
    right: "",
  }
}
