import { randomUUID } from "node:crypto"

import type { SessionStore } from "@opencontinue/core"
import type { QuestionAnswer, QuestionPrompt } from "@opencontinue/tools"

type Pending = {
  sessionId: string
  childSessionId?: string
  settle: (answer: QuestionAnswer) => void
}

const TIMEOUT_MS = 5 * 60_000

/**
 * Asks the user structured questions through the durable event log, the same
 * way the permission broker does. Child sessions in subagent runs show their
 * questions on the parent's card.
 */
export class QuestionBroker {
  private readonly pending = new Map<string, Pending>()
  private readonly parents = new Map<string, string>()

  constructor(private readonly store: SessionStore) {}

  linkSession(childSessionId: string, parentSessionId: string): void {
    this.parents.set(childSessionId, parentSessionId)
  }

  async ask(
    sessionId: string,
    questions: QuestionPrompt[],
    signal?: AbortSignal,
    timeoutMs = TIMEOUT_MS,
  ): Promise<QuestionAnswer> {
    if (signal?.aborted) return { answers: [], cancelled: true }

    const requestId = randomUUID()
    const target = this.parents.get(sessionId) ?? sessionId

    return await new Promise<QuestionAnswer>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const onAbort = () => settle({ answers: [], cancelled: true })
      const settle = (answer: QuestionAnswer) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
        this.pending.delete(requestId)
        this.store.append(target, {
          type: "question.resolved",
          requestId,
          answers: answer.answers,
          ...(answer.cancelled ? { cancelled: true } : {}),
        })
        resolve(answer)
      }

      timer = setTimeout(
        () => settle({ answers: [], cancelled: true }),
        Math.max(1, timeoutMs),
      )
      this.pending.set(requestId, {
        sessionId: target,
        ...(target === sessionId ? {} : { childSessionId: sessionId }),
        settle,
      })
      this.store.append(target, {
        type: "question.requested",
        requestId,
        questions,
      })

      if (signal?.aborted) {
        settle({ answers: [], cancelled: true })
        return
      }
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  resolve(
    requestId: string,
    answer: QuestionAnswer,
    sessionId?: string,
  ): boolean {
    const pending = this.pending.get(requestId)
    if (!pending) return false
    if (
      sessionId &&
      pending.sessionId !== sessionId &&
      pending.childSessionId !== sessionId
    ) {
      return false
    }
    pending.settle(answer)
    return true
  }
}
