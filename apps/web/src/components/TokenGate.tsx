import { useState, type FormEvent } from "react"

export function TokenGate({
  onSubmit,
  error,
  loading,
}: {
  onSubmit: (token: string) => void
  error?: string
  loading: boolean
}) {
  const [value, setValue] = useState("")

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const token = value.trim()
    if (token) onSubmit(token)
  }

  return (
    <main className="gate">
      <form className="gate-card" onSubmit={submit}>
        <h1>
          <span className="brand">◈</span> OpenContinue
        </h1>
        <p className="lede">
          Watch a live agent session from the browser. The server owns the
          transcript; this client only subscribes.
        </p>

        <label className="field">
          <span>Auth token</span>
          <input
            type="password"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="Paste the token printed by opencontinue serve"
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        {error ? <p className="error">{error}</p> : null}

        <button type="submit" disabled={loading || value.trim().length === 0}>
          {loading ? "Connecting…" : "Connect"}
        </button>

        <p className="hint">
          Run <code>opencontinue serve</code> and paste the printed{" "}
          <code>auth token</code>. The Vite dev server proxies{" "}
          <code>/health</code> and <code>/v1</code> to the API.
        </p>
      </form>
    </main>
  )
}
