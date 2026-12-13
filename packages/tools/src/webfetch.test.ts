import { createServer, type Server } from "node:http"

import { afterEach, describe, expect, it } from "vitest"

import { htmlToText, webfetchTool } from "./webfetch.js"

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        }),
    ),
  )
})

async function serve(
  handler: Parameters<typeof createServer>[1],
): Promise<string> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (typeof address !== "object" || address === null) throw new Error("no address")
  return `http://127.0.0.1:${address.port}`
}

const context = { workspace: process.cwd(), sessionId: "test" }

describe("htmlToText", () => {
  it("keeps headings and lists while dropping scripts", () => {
    const text = htmlToText(
      "<h1>Title</h1><script>bad()</script><p>Hello <b>world</b></p><ul><li>one</li><li>two</li></ul>",
    )
    expect(text).toContain("# Title")
    expect(text).toContain("Hello world")
    expect(text).toContain("- one")
    expect(text).not.toContain("bad()")
  })

  it("decodes common entities", () => {
    expect(htmlToText("<p>a &amp; b &lt;c&gt; &#65;</p>")).toContain("a & b <c> A")
  })
})

describe("webfetch", () => {
  it("returns readable text for HTML", async () => {
    const base = await serve((_request, response) => {
      response.setHeader("content-type", "text/html; charset=utf-8")
      response.end("<h2>Docs</h2><p>Read this.</p>")
    })
    const output = await webfetchTool.execute({ url: base }, context)
    expect(String(output)).toContain("## Docs")
    expect(String(output)).toContain("Read this.")
  })

  it("follows a redirect and returns plain text", async () => {
    const base = await serve((request, response) => {
      if (request.url === "/start") {
        response.statusCode = 302
        response.setHeader("location", "/final")
        response.end()
        return
      }
      response.setHeader("content-type", "text/plain")
      response.end("final body")
    })
    const output = await webfetchTool.execute({ url: `${base}/start` }, context)
    expect(output).toBe("final body")
  })

  it("rejects non-http protocols and failed responses", async () => {
    await expect(
      webfetchTool.execute({ url: "file:///etc/passwd" }, context),
    ).rejects.toThrow(/http/)
    const base = await serve((_request, response) => {
      response.statusCode = 500
      response.end("boom")
    })
    await expect(
      webfetchTool.execute({ url: base }, context),
    ).rejects.toThrow(/Fetch failed/)
  })

  it("returns raw HTML when asked", async () => {
    const base = await serve((_request, response) => {
      response.setHeader("content-type", "text/html")
      response.end("<p>raw</p>")
    })
    const output = await webfetchTool.execute(
      { url: base, format: "html" },
      context,
    )
    expect(output).toBe("<p>raw</p>")
  })
})
