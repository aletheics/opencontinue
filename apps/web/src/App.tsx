import { useCallback, useEffect, useRef, useState } from "react"

import {
  HttpSessionClient,
  type ClientConnectionState,
  type SessionSubscription,
} from "@opencontinue/client"
import type { SessionSummary } from "@opencontinue/protocol"

import { ConnectionBar } from "./components/ConnectionBar.js"
import { SessionList } from "./components/SessionList.js"
import { TokenGate } from "./components/TokenGate.js"
import { Transcript } from "./components/Transcript.js"
import { reduceWebTimeline, type WebItem } from "./timeline.js"

const TOKEN_KEY = "opencontinue.web.token"
const BASE_URL = window.location.origin

export function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) ?? "")
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState("")
  const [connection, setConnection] =
    useState<ClientConnectionState>("closed")
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [items, setItems] = useState<WebItem[]>([])

  const clientRef = useRef<HttpSessionClient | null>(null)
  const subscriptionRef = useRef<SessionSubscription | null>(null)

  const disconnect = useCallback(() => {
    subscriptionRef.current?.close()
    subscriptionRef.current = null
    clientRef.current?.close()
    clientRef.current = null
    setConnection("closed")
  }, [])

  const openSession = useCallback((client: HttpSessionClient, id: string) => {
    subscriptionRef.current?.close()
    setSelected(id)
    setItems([])
    setError("")

    const subscription = client.subscribe(id, -1, (event) => {
      setItems((current) => reduceWebTimeline(current, event))
    })
    subscriptionRef.current = subscription
    void subscription.ready.catch((cause) => {
      setError(
        `Could not open session: ${cause instanceof Error ? cause.message : String(cause)}`,
      )
    })
  }, [])

  const refreshSessions = useCallback(
    async (client: HttpSessionClient): Promise<SessionSummary[]> => {
      setSessionsLoading(true)
      try {
        const list = await client.listSessions()
        setSessions(list)
        return list
      } finally {
        setSessionsLoading(false)
      }
    },
    [],
  )

  const connect = useCallback(
    async (nextToken: string) => {
      setConnecting(true)
      setError("")

      const client = new HttpSessionClient({
        baseUrl: BASE_URL,
        token: nextToken,
        onConnectionState: setConnection,
        onEventProblem: (problem) => {
          setItems((current) => [
            ...current,
            {
              kind: "notice",
              id: `problem:${Date.now()}:${Math.random().toString(36).slice(2)}`,
              tone: "warning",
              text: `Event stream warning: ${problem.message.slice(0, 300)}`,
            },
          ])
        },
      })

      try {
        await client.health()
        disconnect()
        clientRef.current = client
        sessionStorage.setItem(TOKEN_KEY, nextToken)
        setToken(nextToken)

        const list = await refreshSessions(client)
        if (list[0]) openSession(client, list[0].id)
      } catch (cause) {
        client.close()
        sessionStorage.removeItem(TOKEN_KEY)
        setToken("")
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not connect to the server.",
        )
      } finally {
        setConnecting(false)
      }
    },
    [disconnect, openSession, refreshSessions],
  )

  useEffect(() => {
    const saved = sessionStorage.getItem(TOKEN_KEY)
    if (saved) void connect(saved)
    return () => {
      subscriptionRef.current?.close()
      clientRef.current?.close()
    }
  }, [])

  const signOut = () => {
    sessionStorage.removeItem(TOKEN_KEY)
    disconnect()
    setToken("")
    setSessions([])
    setSelected(null)
    setItems([])
    setError("")
  }

  const refresh = () => {
    const client = clientRef.current
    if (!client) return
    void refreshSessions(client).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
  }

  if (!token) {
    return (
      <TokenGate onSubmit={connect} error={error} loading={connecting} />
    )
  }

  const selectedTitle = sessions.find((session) => session.id === selected)?.title
  const tokens = items.reduce(
    (sum, item) => (item.kind === "usage" ? sum + item.totalTokens : sum),
    0,
  )

  return (
    <div className="app">
      <ConnectionBar
        title={selectedTitle}
        state={connection}
        tokens={tokens}
        onSignOut={signOut}
      />

      <div className="layout">
        <SessionList
          sessions={sessions}
          selected={selected}
          loading={sessionsLoading}
          onSelect={(id) => {
            const client = clientRef.current
            if (client) openSession(client, id)
          }}
          onRefresh={refresh}
        />

        <main className="stage">
          {error ? <div className="error-banner">{error}</div> : null}
          <Transcript items={items} />
        </main>
      </div>
    </div>
  )
}
