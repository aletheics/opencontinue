import { glyphs } from "../glyphs.js"
import { modeName, type PermissionMode } from "../permissions/types.js"
import { theme } from "../theme.js"
import { textWidth, truncateToWidth } from "../transcript/format/wrap.js"
import { formatTokens } from "./format.js"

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
  left: string
  center: string
  right: string
}

/**
 * Three-group status strip: mode on the left, branch and tokens in the
 * middle, help on the right. The groups are spread apart instead of chained
 * into one dense string. Help drops first, then tokens, then branch, then the
 * mode is clipped, so narrow terminals never wrap or collide.
 */
export function footerLayout(options: {
  mode: PermissionMode
  branch?: string
  tokens?: number
  columns: number
}): FooterLayout {
  const left = modeLabel(options.mode)
  const centerParts = [
    options.branch,
    options.tokens && options.tokens > 0
      ? `↓ ${formatTokens(options.tokens)} tokens`
      : undefined,
  ].filter((part): part is string => Boolean(part))
  let showHelp = true

  const center = () => centerParts.join(" · ")
  const right = () => (showHelp ? `${glyphs.approval} help` : "")
  const fits = () =>
    textWidth(left) + 2 + textWidth(center()) + 2 + textWidth(right()) <=
    options.columns

  while (!fits()) {
    if (showHelp) showHelp = false
    else if (centerParts.length > 0) centerParts.pop()
    else break
  }

  if (fits()) return { left, center: center(), right: right() }

  return {
    left: truncateToWidth(left, Math.max(1, options.columns)),
    center: "",
    right: "",
  }
}
