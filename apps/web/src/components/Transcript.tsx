import { useEffect, useRef } from "react"

import {
  toolArgument,
  toolDisplayName,
  type WebItem,
  type WebToolItem,
} from "../timeline.js"

function ToolCard({ item }: { item: WebToolItem }) {
  const args = toolArgument(item)
  const status =
    item.status === "running"
      ? "running"
      : item.status === "failed"
        ? "failed"
        : "done"

  return (
    <article className={`tool ${status}`}>
      <div className="tool-head">
        <span className="tool-name">
          ↳ {toolDisplayName(item.name)}
          {args ? `(${args})` : ""}
        </span>
        <span className={`pill ${status}`}>
          {status === "done" ? "done" : status}
        </span>
      </div>

      {item.exitCode !== undefined && item.exitCode !== null ? (
        <div className="tool-note">exit {item.exitCode}</div>
      ) : null}
      {item.timedOut ? <div className="tool-note">timed out</div> : null}

      {item.diff ? (
        <pre className="tool-output diff">{item.diff}</pre>
      ) : item.output ? (
        <pre className="tool-output">{item.output}</pre>
      ) : null}

      {item.error ? <pre className="tool-output error">{item.error}</pre> : null}
    </article>
  )
}

export function Transcript({ items }: { items: WebItem[] }) {
  const endRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" })
  }, [items])

  if (items.length === 0) {
    return (
      <div className="stage-empty">
        Select a session to watch its durable event stream. New runs appear here
        as they happen; reconnects replay anything missed.
      </div>
    )
  }

  return (
    <div className="transcript">
      {items.map((item) => {
        if (item.kind === "user") {
          return (
            <article key={item.id} className="msg user">
              <span className="marker">›</span>
              <div className="body">{item.text}</div>
            </article>
          )
        }

        if (item.kind === "assistant") {
          if (!item.text) return null
          return (
            <article key={item.id} className="msg assistant">
              <span className="marker">●</span>
              <div className="body">{item.text}</div>
            </article>
          )
        }

        if (item.kind === "tool") {
          return <ToolCard key={item.id} item={item} />
        }

        if (item.kind === "notice") {
          return (
            <article key={item.id} className={`notice ${item.tone}`}>
              {item.text}
            </article>
          )
        }

        if (item.kind === "usage") {
          return (
            <div key={item.id} className="usage-row">
              {item.totalTokens.toLocaleString()} tokens
            </div>
          )
        }

        return null
      })}
      <div ref={endRef} />
    </div>
  )
}
