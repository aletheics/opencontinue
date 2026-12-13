import { afterEach, describe, expect, it, vi } from "vitest"

import { parseSearchResults, websearchTool } from "./websearch.js"

const HTML = `
<div class="result results_links">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs&amp;rut=abc">Example <b>Docs</b></a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs">Read <b>this</b> first.</a>
</div>
<div class="result results_links">
  <h2 class="result__title">
    <a class="result__a" href="https://example.org/issue/1">Issue 1</a>
  </h2>
  <a class="result__snippet" href="https://example.org/issue/1">A reported error.</a>
</div>
`

const context = { workspace: process.cwd(), sessionId: "test" }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("websearch", () => {
  it("parses titles, redirect URLs, and snippets", () => {
    expect(parseSearchResults(HTML)).toEqual([
      {
        title: "Example Docs",
        url: "https://example.com/docs",
        snippet: "Read this first.",
      },
      {
        title: "Issue 1",
        url: "https://example.org/issue/1",
        snippet: "A reported error.",
      },
    ])
  })

  it("returns a formatted result list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        statusText: "OK",
        arrayBuffer: async () => Buffer.from(HTML),
      })),
    )

    const output = await websearchTool.execute(
      { query: "example docs", limit: 1 },
      context,
    )
    expect(String(output)).toContain("1. Example Docs")
    expect(String(output)).toContain("https://example.com/docs")
    expect(String(output)).toContain("Read this first.")
    expect(String(output)).not.toContain("Issue 1")
  })

  it("reports a failed search", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        arrayBuffer: async () => Buffer.from(""),
      })),
    )
    await expect(
      websearchTool.execute({ query: "anything" }, context),
    ).rejects.toThrow(/Search failed/)
  })
})
