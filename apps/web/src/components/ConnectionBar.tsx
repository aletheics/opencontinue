import type { ClientConnectionState } from "@opencontinue/client"

const LABELS: Record<ClientConnectionState, string> = {
  connecting: "Connecting…",
  connected: "Live",
  reconnecting: "Reconnecting…",
  closed: "No stream",
}

export function ConnectionBar({
  title,
  state,
  tokens,
  onSignOut,
}: {
  title: string | undefined
  state: ClientConnectionState
  tokens: number
  onSignOut: () => void
}) {
  return (
    <header className="topbar">
      <div className="identity">
        <span className="brand">◈</span>
        <span>OpenContinue</span>
      </div>

      <div className="session-name">{title ?? "Select a session"}</div>

      <div className="topbar-right">
        {tokens > 0 ? (
          <span className="tokens">{tokens.toLocaleString()} tokens</span>
        ) : null}
        <span className={`live ${state}`}>{LABELS[state]}</span>
        <button type="button" className="ghost" onClick={onSignOut}>
          Change token
        </button>
      </div>
    </header>
  )
}
