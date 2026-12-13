import { randomUUID } from "node:crypto"

import type { SessionStore } from "@opencontinue/core"
import type {
  AssistantThinkingBlock,
  ChatMessage,
  ChatProvider,
  ReasoningEffort,
  ToolCall,
} from "@opencontinue/providers"
import type { PermissionGate, ToolRegistry } from "@opencontinue/tools"

import {
  composeSystemPrompt,
  resolveAgent,
  type AgentDefinition,
} from "./agents.js"
import type { BackgroundTaskManager } from "./background.js"
import { projectHistory } from "./history.js"
import type { QuestionBroker } from "./questions.js"

export const DEFAULT_SYSTEM_PROMPT =
  "You are OpenContinue, a concise coding assistant. Be concrete. Use the available tools when they help. For multi-step work with three or more meaningful steps, maintain a short task list with the todo tool and update it as items start and finish. Skip the todo list for simple questions. Shape the answer to the task: answer simple questions directly; explain code with the principle and a short example; use headings, tables, or a file tree for project analysis; describe bugs as symptom, cause, and fix; for code changes list the files changed, what changed, and the test result; section long reports. Do not force headings or tables onto every answer. Separate distinct ideas with blank lines and prefer short paragraphs or lists over dense blocks. Use websearch and webfetch to check public documentation, issues, or error messages when the answer depends on them; do not guess API behavior. When a requirement is genuinely ambiguous, ask with the question tool instead of guessing. Use bash with background:true only for processes that keep running, such as dev servers and watchers; ordinary builds and tests stay in the foreground. Answer in the user's language."

const DEFAULT_MAX_STEPS = 12

export type RunAgentOptions = {
  store: SessionStore
  sessionId: string
  provider: ChatProvider
  tools: ToolRegistry
  permissions: PermissionGate
  workspace: string
  systemPrompt?: string
  /** Selected agent: supplies the step budget and the run attribution. */
  agent?: AgentDefinition
  /** Agents a subagent tool may select. */
  agents?: readonly AgentDefinition[]
  /** System prompt without the agent prompt, for child sessions. */
  baseSystemPrompt?: string
  /** Nesting depth; child sessions start at 1 and cannot nest further. */
  depth?: number
  /** Model reference used for this run, when known. */
  model?: string
  signal?: AbortSignal
  maxSteps?: number
  reasoningEffort?: ReasoningEffort
  /** Sanitized environment for child processes, such as checks. */
  env?: NodeJS.ProcessEnv
  /** Absolute roots shell commands must not reference. */
  blockedPaths?: readonly string[]
  /** Owns shell tasks that outlive the tool call. */
  backgroundTasks?: BackgroundTaskManager
  /** Lets tools ask the user structured questions. */
  questions?: QuestionBroker
  /** Await external tool startup (MCP) before the first model call. */
  ready?: Promise<void>
  /** Retry policy for transparent provider failures before any output. */
  retry?: { maxRetries?: number; baseDelayMs?: number }
}

const LAST_STEP_PROMPT =
  "This is your final step and tools are unavailable. Do not request tools. Summarize what you completed, what remains, and any risks."

/**
 * One run: rebuild history, stream the model, execute tool calls, repeat until
 * the model answers without tools. Every step is durable in the event log.
 */
export async function runAgent(options: RunAgentOptions): Promise<void> {
  const { store, sessionId, provider, tools, permissions, workspace, systemPrompt, signal } =
    options

  if (options.ready) await options.ready.catch(() => {})
  const history = projectHistory(store.events(sessionId))
  if (systemPrompt) history.unshift({ role: "system", content: systemPrompt })

  const runId = randomUUID()
  const depth = options.depth ?? 0
  const subagent =
    depth >= 1
      ? undefined
      : {
          async run(request: {
            description: string
            prompt: string
            agent?: string
          }) {
            const candidates =
              options.agents ?? (options.agent ? [options.agent] : [])
            const childAgent = resolveAgent(
              candidates,
              request.agent,
              options.agent?.id,
            )
            if (request.agent && childAgent.id !== request.agent) {
              throw new Error(`Unknown subagent agent: ${request.agent}`)
            }

            const child = store.create(`Subagent: ${request.description}`)
            store.append(child.id, {
              type: "agent.selected",
              agent: childAgent.id,
            })
            if (options.model) {
              store.append(child.id, {
                type: "model.selected",
                model: options.model,
              })
            }
            store.append(child.id, {
              type: "message.user",
              text: request.prompt,
            })
            options.permissions.linkSession?.(child.id, sessionId)
            options.questions?.linkSession(child.id, sessionId)

            await runAgent({
              ...options,
              sessionId: child.id,
              agent: childAgent,
              depth: depth + 1,
              maxSteps: childAgent.steps,
              systemPrompt: request.agent
                ? composeSystemPrompt(
                    options.baseSystemPrompt ?? options.systemPrompt ?? "",
                    childAgent,
                    "",
                  )
                : (options.systemPrompt ?? ""),
            })

            const output =
              [...projectHistory(store.events(child.id))]
                .reverse()
                .find((message) => message.role === "assistant")?.content ??
              "(the subagent produced no output)"
            return { sessionId: child.id, output }
          },
        }

  try {
    store.append(sessionId, {
      type: "run.started",
      runId,
      ...(options.agent === undefined ? {} : { agent: options.agent.id }),
      ...(options.model === undefined ? {} : { model: options.model }),
    })

    const maxSteps =
      options.maxSteps ?? options.agent?.steps ?? DEFAULT_MAX_STEPS
    const maxRetries = options.retry?.maxRetries ?? 2
    const baseDelayMs = options.retry?.baseDelayMs ?? 500
    let finished = false

    for (let step = 0; step < maxSteps; step++) {
      throwIfAborted(signal)
      const lastStep = step === maxSteps - 1
      const stepStartedAt = Date.now()
      let thinkingStarted = false
      let text = ""
      const calls: ToolCall[] = []
      const thinking: AssistantThinkingBlock[] = []

      const messages = lastStep
        ? [...history, { role: "user" as const, content: LAST_STEP_PROMPT }]
        : history
      const definitions = lastStep ? [] : tools.definitions()

      let attempt = 0
      for (;;) {
        let emitted = false
        try {
          for await (const event of provider.streamChat({
            model: provider.model,
            messages,
            tools: definitions,
            signal,
            reasoningEffort: options.reasoningEffort,
          })) {
            emitted = true
            if (event.type === "text") {
              text += event.text
              store.append(sessionId, { type: "message.assistant.delta", runId, text: event.text })
            } else if (event.type === "thinking") {
              thinking.push(event.block)
              if (!thinkingStarted) {
                thinkingStarted = true
                store.append(sessionId, {
                  type: "thinking.started",
                  runId,
                  step,
                })
              }
            } else if (event.type === "tool_call") {
              calls.push(event.call)
            } else {
              store.append(sessionId, {
                type: "usage",
                runId,
                inputTokens: event.inputTokens,
                outputTokens: event.outputTokens,
                totalTokens: event.totalTokens,
              })
            }
          }
          break
        } catch (error) {
          if (signal?.aborted) throw error
          if (
            emitted ||
            attempt >= maxRetries ||
            !retryableProviderError(error)
          ) {
            throw error
          }
          attempt++
          const delayMs = Math.min(8_000, baseDelayMs * 2 ** (attempt - 1))
          store.append(sessionId, {
            type: "run.retrying",
            runId,
            attempt,
            delayMs,
            error: error instanceof Error ? error.message : String(error),
          })
          await sleep(delayMs, signal)
        }
      }

      if (thinking.length > 0) {
        store.append(sessionId, {
          type: "thinking.completed",
          runId,
          step,
          text: thinking.map((block) => block.text).join("\n\n").trim(),
          durationMs: Math.max(0, Date.now() - stepStartedAt),
        })
      }

      if (lastStep) {
        if (text === "" && calls.length > 0) {
          store.append(sessionId, {
            type: "message.assistant.delta",
            runId,
            text: "(no final summary)",
          })
          text = "(no final summary)"
        }
        history.push({
          role: "assistant",
          content: text,
          ...(thinking.length ? { thinking } : {}),
        })
        finished = true
        break
      }

      if (text === "" && calls.length === 0) {
        store.append(sessionId, {
          type: "message.assistant.delta",
          runId,
          text: "(empty response)",
        })
      }

      const assistant: ChatMessage = {
        role: "assistant",
        content: text,
        ...(calls.length ? { toolCalls: calls } : {}),
        ...(thinking.length ? { thinking } : {}),
      }
      history.push(assistant)

      if (calls.length === 0) {
        finished = true
        break
      }

      throwIfAborted(signal)
      for (const call of calls) {
        store.append(sessionId, {
          type: "tool.started",
          runId,
          callId: call.id,
          name: call.name,
          input: parseArguments(call.arguments),
        })
      }

      for (const call of calls) {
        throwIfAborted(signal)
        const result = await tools.execute(
          call.name,
          call.arguments,
          {
            workspace,
            sessionId,
            runId,
            callId: call.id,
            signal,
            env: options.env,
            blockedPaths: options.blockedPaths,
            background: options.backgroundTasks,
            ...(subagent === undefined ? {} : { subagent }),
            ...(options.questions === undefined
              ? {}
              : {
                  question: {
                    ask: (questions: Parameters<QuestionBroker["ask"]>[1]) =>
                      options.questions!.ask(sessionId, questions, signal),
                  },
                }),
          },
          permissions,
        )
        throwIfAborted(signal)

        if (result.ok) {
          store.append(sessionId, {
            type: "tool.completed",
            runId,
            callId: call.id,
            output: result.output,
            ...(result.diff === undefined ? {} : { diff: result.diff }),
            ...(result.failed ? { failed: true } : {}),
            ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
            ...(result.timedOut ? { timedOut: true } : {}),
            ...(result.backgroundTaskId === undefined
              ? {}
              : { backgroundTaskId: result.backgroundTaskId }),
            ...(result.authorization === undefined ? {} : { authorization: result.authorization }),
          })
          history.push({ role: "tool", toolCallId: call.id, content: result.output })
        } else {
          store.append(sessionId, {
            type: "tool.failed",
            runId,
            callId: call.id,
            error: result.error,
          })
          history.push({ role: "tool", toolCallId: call.id, content: `Error: ${result.error}` })
        }
      }
    }

    if (!finished) throw new Error("Maximum tool steps reached")
    store.append(sessionId, { type: "run.completed", runId })
  } catch (error) {
    store.append(sessionId, {
      type: "run.failed",
      runId,
      error: error instanceof Error ? error.message : String(error),
      ...(signal?.aborted ? { interrupted: true } : {}),
    })
  }
}

/**
 * Transient provider failures worth retrying before any output is emitted.
 * Authentication, invalid requests, and content policy errors fail fast.
 */
export function retryableProviderError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (
    /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network/i.test(
      message,
    )
  ) {
    return true
  }
  const status = /\((\d{3})\)/.exec(message)?.[1]
  if (status) {
    const code = Number(status)
    return code === 408 || code === 409 || code === 425 || code === 429 || code >= 500
  }
  return /rate limit|overloaded|temporarily unavailable|try again/i.test(message)
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted"))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, Math.max(0, ms))
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return
  throw signal.reason instanceof Error ? signal.reason : new Error("Aborted")
}

function parseArguments(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}
