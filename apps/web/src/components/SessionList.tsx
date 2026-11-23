import type { SessionSummary } from "@opencontinue/protocol"

function updatedLabel(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

export function SessionList({
  sessions,
  selected,
  loading,
  onSelect,
  onRefresh,
}: {
  sessions: SessionSummary[]
  selected: string | null
  loading: boolean
  onSelect: (id: string) => void
  onRefresh: () => void
}) {
  return (
    <aside className="sessions">
      <div className="sessions-head">
        <h2>Sessions</h2>
        <button
          type="button"
          className="ghost"
          onClick={onRefresh}
          disabled={loading}
          title="Refresh sessions"
          aria-label="Refresh sessions"
        >
          ↻
        </button>
      </div>

      {loading && sessions.length === 0 ? (
        <p className="empty">Loading sessions…</p>
      ) : sessions.length === 0 ? (
        <p className="empty">
          No sessions yet. Create one from the TUI or CLI, then refresh.
        </p>
      ) : (
        <ul className="session-list">
          {sessions.map((session) => (
            <li key={session.id}>
              <button
                type="button"
                className={session.id === selected ? "session active" : "session"}
                onClick={() => onSelect(session.id)}
              >
                <span className="session-title">{session.title}</span>
                <span className="session-meta">
                  {updatedLabel(session.updatedAt)} · {session.id.slice(0, 8)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
