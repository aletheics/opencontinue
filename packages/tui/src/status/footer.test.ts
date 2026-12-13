import { describe, expect, it } from "vitest"

import { theme } from "../theme.js"
import { textWidth } from "../transcript/format/wrap.js"
import { footerLayout, modeLabel, modeTint } from "./footer.js"

function width(footer: ReturnType<typeof footerLayout>): number {
  return (
    (footer.branch ? textWidth(footer.branch) + 2 : 0) +
    textWidth(footer.left) +
    2 +
    textWidth(footer.right)
  )
}

describe("footer layout", () => {
  it("starts with the branch and keeps mode and help apart", () => {
    for (const columns of [80, 100, 120]) {
      const footer = footerLayout({ mode: "auto", branch: "main", columns })
      expect(footer.branch).toBe("main")
      expect(footer.left).toBe("▸▸ auto mode on (shift+tab to cycle)")
      expect(footer.right).toBe("? help")
      expect(width(footer)).toBeLessThanOrEqual(columns)
    }
  })

  it("uses Claude Code-style mode labels", () => {
    expect(modeLabel("confirm")).toBe("▸▸ manual mode")
    expect(modeLabel("plan")).toBe("▸▸ plan mode")
    expect(modeLabel("auto")).toBe("▸▸ auto mode on")
  })

  it("adds interrupt and agent details while busy", () => {
    const footer = footerLayout({
      mode: "auto",
      branch: "main",
      columns: 160,
      busy: true,
      agent: "build",
    })
    expect(footer.left).toBe(
      "▸▸ auto mode on (shift+tab to cycle) · esc to interrupt · agent build",
    )
  })

  it("tints auto gold, plan blue, and manual neutral", () => {
    expect(modeTint("auto")).toBe(theme.tool)
    expect(modeTint("plan")).toBe(theme.info)
    expect(modeTint("confirm")).toBe(theme.textSecondary)
  })

  it("drops help, then branch, then optional parts as space shrinks", () => {
    const compact = footerLayout({
      mode: "auto",
      branch: "main",
      columns: 28,
      busy: true,
      agent: "build",
    })
    expect(compact.branch).toBe("main")
    expect(compact.right).toBe("")
    expect(compact.left).toBe("▸▸ auto mode on")

    const narrow = footerLayout({ mode: "auto", branch: "main", columns: 18 })
    expect(narrow.branch).toBe("")
    expect(narrow.left).toBe("▸▸ auto mode on")
    expect(narrow.right).toBe("")

    const tiny = footerLayout({ mode: "auto", branch: "main", columns: 4 })
    expect(tiny.left.endsWith("…")).toBe(true)
    expect(tiny.branch).toBe("")
  })

  it("omits the branch separator when there is no branch", () => {
    expect(footerLayout({ mode: "plan", columns: 80 })).toEqual({
      branch: "",
      left: "▸▸ plan mode (shift+tab to cycle)",
      right: "? help",
    })
  })
})
