import { z } from "zod"

import type { Tool } from "./index.js"
import { htmlToText } from "./webfetch.js"

export type SearchResult = {
  title: string
  url: string
  snippet: string
}

const ENDPOINT = "https://html.duckduckgo.com/html/"
const DEFAULT_LIMIT = 8
const MAX_LIMIT = 20
const MAX_HTML_BYTES = 2_000_000
const TIMEOUT_MS = 20_000

function attribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(`${name}="([^"]*)"`, "i").exec(attrs)
  return match?.[1]
}

function decodeResultUrl(href: string): string {
  try {
    const url = new URL(href, "https://duckduckgo.com")
    const redirect = url.searchParams.get("uddg")
    if (redirect) return redirect
    if (href.startsWith("//")) return `https:${href}`
    return url.toString()
  } catch {
    return href
  }
}

/**
 * Reads DuckDuckGo's HTML result page. Anchors marked `result__a` are the
 * results, `result__snippet` anchors are their summaries in the same order.
 */
export function parseSearchResults(html: string): SearchResult[] {
  const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)]
  const results: SearchResult[] = []
  const snippets: string[] = []

  for (const [, attrs = "", inner = ""] of anchors) {
    const className = attribute(attrs, "class") ?? ""
    const href = attribute(attrs, "href")
    if (!href) continue
    if (className.includes("result__a")) {
      results.push({
        title: htmlToText(inner),
        url: decodeResultUrl(href.replace(/&amp;/g, "&")),
        snippet: "",
      })
    } else if (className.includes("result__snippet")) {
      snippets.push(htmlToText(inner))
    }
  }

  return results
    .map((result, index) => ({
      ...result,
      snippet: snippets[index] ?? "",
    }))
    .filter((result) => result.title && result.url)
}

const input = z.object({
  query: z.string().min(1).describe("Search query"),
  limit: z
    .number()
    .int()
    .positive()
    .max(MAX_LIMIT)
    .optional()
    .describe(`Maximum results (default ${DEFAULT_LIMIT})`),
})

export const websearchTool: Tool = {
  name: "websearch",
  description:
    "Search the public web and return titles, URLs, and snippets. Use it to find documentation, issues, or error explanations, then fetch a promising page with webfetch.",
  capability: "read",
  input,
  async execute(raw, context) {
    const { query, limit = DEFAULT_LIMIT } = input.parse(raw)
    if (context.signal?.aborted) throw new Error("Aborted")

    const signal = context.signal
      ? AbortSignal.any([context.signal, AbortSignal.timeout(TIMEOUT_MS)])
      : AbortSignal.timeout(TIMEOUT_MS)

    const response = await fetch(ENDPOINT, {
      method: "POST",
      signal,
      headers: {
        "user-agent":
          "Mozilla/5.0 (compatible; OpenContinue/0.0.1; +https://github.com/opencontinue)",
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
      },
      body: new URLSearchParams({ q: query }).toString(),
    })
    if (!response.ok) {
      throw new Error(`Search failed (${response.status} ${response.statusText})`)
    }

    const bytes = new Uint8Array(await response.arrayBuffer())
    const results = parseSearchResults(
      new TextDecoder().decode(bytes.subarray(0, MAX_HTML_BYTES)),
    ).slice(0, limit)
    if (results.length === 0) return "No search results found."

    return results
      .map(
        (result, index) =>
          `${index + 1}. ${result.title}\n   ${result.url}${
            result.snippet ? `\n   ${result.snippet}` : ""
          }`,
      )
      .join("\n\n")
  },
}
