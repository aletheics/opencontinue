import { describe, expect, it } from "vitest"

import {
  formatHelpText,
  HELP_TEXT,
  matchSlashCommands,
  SLASH_COMMANDS,
} from "./commands.js"

describe("slash commands", () => {
  it("matches a bare prefix", () => {
    expect(matchSlashCommands("/re").map((command) => command.name)).toEqual([
      "/resume",
      "/reasoning",
      "/rewind",
    ])
  })

  it("lists commands for a bare slash and closes on arguments", () => {
    expect(matchSlashCommands("/").length).toBe(5)
    expect(matchSlashCommands("/help now")).toEqual([])
    expect(matchSlashCommands("help")).toEqual([])
  })

  it("builds help from the same source and documents keys", () => {
    expect(HELP_TEXT.split("\n").filter((line) => line.startsWith("/"))).toHaveLength(
      SLASH_COMMANDS.length,
    )
    expect(HELP_TEXT).toContain("/resume — resume a session")
    expect(HELP_TEXT).toContain("Shift+Tab  cycle Plan/Manual/Auto")
    expect(HELP_TEXT).toContain("Ctrl+O     expanded transcript")
    expect(HELP_TEXT).toContain("Ctrl+T     show or hide the model task list")
    expect(HELP_TEXT).toContain("!command   run a shell command without the model")
  })

  it("adds project commands without overriding built-ins", () => {
    const extra = [
      { name: "/check", description: "Run checks" },
      { name: "/help", description: "shadowed" },
    ]
    const commands = [
      ...SLASH_COMMANDS,
      ...extra.filter(
        (command) =>
          !SLASH_COMMANDS.some((builtin) => builtin.name === command.name),
      ),
    ]

    expect(matchSlashCommands("/check", 5, commands)).toContainEqual({
      name: "/check",
      description: "Run checks",
    })
    const help = formatHelpText(extra)
    expect(help).toContain("/check — Run checks")
    expect(help.match(/\/help —/g)).toHaveLength(1)
  })
})
