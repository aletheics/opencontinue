import type { QuestionPrompt } from "@opencontinue/protocol"
import { Box, Text } from "ink"

import { Input } from "../composer/editor/Input.js"
import { glyphs } from "../glyphs.js"
import { theme } from "../theme.js"
import { wrapText } from "../transcript/format/index.js"

export type QuestionFormProps = {
  columns: number
  questions: QuestionPrompt[]
  index: number
  optionIndex: number
  selected: readonly number[]
  text: string
  onText: (value: string) => void
  onSubmitText: (value: string) => void
}

/**
 * Claude Code-style question card: a prompt, numbered choices (or a text
 * input), and a one-line key hint.
 */
export function QuestionForm({
  columns,
  questions,
  index,
  optionIndex,
  selected,
  text,
  onText,
  onSubmitText,
}: QuestionFormProps) {
  const question = questions[index]
  if (!question) return null
  const options = question.options ?? []
  const multiple = question.multiple === true
  const width = Math.max(20, columns - 4)
  const header = question.header ?? "Question"

  return (
    <Box marginTop={1} paddingX={2} flexDirection="column">
      <Text bold wrap="truncate">
        <Text color={theme.warning}>{glyphs.approval}</Text> {header}
        {questions.length > 1 ? (
          <Text dimColor>
            {" "}
            ({index + 1}/{questions.length})
          </Text>
        ) : null}
      </Text>
      {wrapText(question.question, width).map((line, lineIndex) => (
        <Text key={lineIndex} wrap="truncate">
          {line}
        </Text>
      ))}

      {options.length > 0 ? (
        <Box marginTop={1} flexDirection="column">
          {options.map((option, optionIndex_) => {
            const active = optionIndex_ === optionIndex
            const checked = selected.includes(optionIndex_)
            const marker = multiple
              ? checked
                ? "[x]"
                : "[ ]"
              : active
                ? glyphs.pointer
                : " "
            return (
              <Text
                key={option.label}
                color={active ? theme.assistant : undefined}
                dimColor={!active && !checked}
                wrap="truncate"
              >
                {"  "}
                {marker} {optionIndex_ + 1}. {option.label}
                {option.description ? (
                  <Text dimColor> — {option.description}</Text>
                ) : null}
              </Text>
            )
          })}
        </Box>
      ) : (
        <Box marginTop={1} width={width}>
          <Input
            value={text}
            cursor={text.length}
            width={width}
            rows={1}
            placeholder="Type an answer…"
            prefix="> "
            menuOpen={false}
            onChange={(value) => onText(value)}
            onSubmit={onSubmitText}
          />
        </Box>
      )}

      <Text dimColor wrap="truncate">
        {options.length > 0
          ? multiple
            ? "↑/↓ move · space toggle · Enter confirm · esc skip"
            : "↑/↓ move · 1-9 or Enter confirm · esc skip"
          : "Enter submit · esc skip"}
      </Text>
    </Box>
  )
}
