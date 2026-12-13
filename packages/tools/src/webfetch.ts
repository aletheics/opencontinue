import { z } from "zod"

import type { Tool } from "./index.js"

const MAX_BYTES = 2_000_000
const MAX_OUTPUT_CHARS = 50_000
const MAX_REDIRECTS = 5
const DEFAULT_TIMEOUT_MS = 30_000

const webfetchInput = z.object({
  url: z.string().url().describe("HTTP or HTTPS URL to fetch"),
  format: z
    .enum(["text", "markdown", "html"])
    .optional()
    .describe("Return text (default), light Markdown, or raw HTML"),
  timeoutMs: z
    .number()
    .int()
    .positive()
    .max(120_000)
    .optional()
    .describe("Timeout in milliseconds, default 30000"),
})

type WebfetchInput = z.infer<typeof webfetchInput>

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#(x?)([0-9a-f]+);/gi, (_match, hex: string, value: string) => {
      const code = Number.parseInt(value, hex ? 16 : 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ""
    })
}

/**
 * A small HTML reader: drops scripts and styles, keeps heading and list
 * structure, and collapses tags to readable text. It deliberately does not
 * aim to be a full HTML parser.
 */
export function htmlToText(html: string): string {
  const withoutNoise = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")

  const structured = withoutNoise
    .replace(/<h([1-6])\b[^>]*>/gi, (_match, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replace(/<\/(h[1-6])>/gi, "\n\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|section|article|header|footer|tr|table|ul|ol|blockquote)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")

  return decodeEntities(structured)
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n...(truncated ${text.length - MAX_OUTPUT_CHARS} chars)`
}

async function readBounded(response: Response): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  let truncated = false
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (bytes + value.byteLength > MAX_BYTES) {
      chunks.push(value.subarray(0, MAX_BYTES - bytes))
      bytes = MAX_BYTES
      truncated = true
      await reader.cancel().catch(() => {})
      break
    }
    chunks.push(value)
    bytes += value.byteLength
  }
  const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))
  return { text: new TextDecoder().decode(buffer), truncated }
}

async function fetchWithRedirects(
  url: string,
  signal: AbortSignal,
): Promise<Response> {
  let current = new URL(url)
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    const response = await fetch(current, {
      redirect: "manual",
      signal,
      headers: {
        "user-agent": "OpenContinue/0.0.1 (+https://github.com/opencontinue)",
        accept: "text/html,application/xhtml+xml,text/plain,application/json,*/*;q=0.8",
      },
    })
    if (response.status < 300 || response.status >= 400) return response
    const location = response.headers.get("location")
    if (!location) return response
    const next = new URL(location, current)
    if (next.protocol !== "http:" && next.protocol !== "https:") {
      throw new Error(`Refusing to follow redirect to ${next.protocol}`)
    }
    current = next
  }
  throw new Error(`Too many redirects (${MAX_REDIRECTS})`)
}

export const webfetchTool: Tool = {
  name: "webfetch",
  description:
    "Fetch a public HTTP or HTTPS URL and return readable text. Use for documentation, issues, and references. Prefer this over curl.",
  capability: "read",
  input: webfetchInput,
  async execute(raw, context) {
    const { url, format = "text", timeoutMs = DEFAULT_TIMEOUT_MS } =
      webfetchInput.parse(raw)

    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Only http and https URLs are supported")
    }
    if (context.signal?.aborted) throw new Error("Aborted")

    const signal = context.signal
      ? AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs)

    const response = await fetchWithRedirects(url, signal)
    if (!response.ok) {
      throw new Error(`Fetch failed (${response.status} ${response.statusText})`)
    }

    const contentType = response.headers.get("content-type") ?? ""
    const { text, truncated } = await readBounded(response)
    const isHtml = contentType.includes("html")
    const output =
      format === "html"
        ? text
        : isHtml
          ? htmlToText(text)
          : text

    return `${truncate(output)}${truncated ? "\n...(response truncated)" : ""}`
  },
}
