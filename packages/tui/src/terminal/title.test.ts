import { describe, expect, it } from "vitest"

import {
  setTerminalTitle,
  terminalTitle,
  terminalTitleSequence,
} from "./title.js"

describe("terminal title", () => {
  it("puts the OpenContinue mark and folder in the title", () => {
    expect(terminalTitle("D:\\soft\\vscodefiles\\opencontinue")).toBe(
      "◈ OpenContinue · opencontinue",
    )
  })

  it("sets both the icon name and the tab title", () => {
    expect(terminalTitleSequence("◈ OpenContinue")).toBe(
      "\x1b]0;◈ OpenContinue\x07\x1b]1;◈ OpenContinue\x07\x1b]2;◈ OpenContinue\x07",
    )
  })

  it("strips control characters and restores the folder on exit", () => {
    const chunks: string[] = []
    const restore = setTerminalTitle(
      "D:\\work\\project",
      {
        stream: { isTTY: true, write: (chunk) => chunks.push(chunk) },
        env: {},
      },
    )
    restore()

    expect(chunks[0]).toContain("◈ OpenContinue · project")
    expect(chunks.at(-1)).toContain("project")
    expect(terminalTitleSequence("bad\x07\u001b[31m title")).toBe(
      "\x1b]0;bad [31m title\x07\x1b]1;bad [31m title\x07\x1b]2;bad [31m title\x07",
    )
  })

  it("does nothing without a TTY or when disabled", () => {
    const chunks: string[] = []
    setTerminalTitle("D:\\work", {
      stream: { isTTY: false, write: (chunk) => chunks.push(chunk) },
      env: {},
    })()
    setTerminalTitle("D:\\work", {
      stream: { isTTY: true, write: (chunk) => chunks.push(chunk) },
      env: { OPENCONTINUE_NO_TITLE: "1" },
    })()
    expect(chunks).toEqual([])
  })
})
