import { Box, Text } from "ink"

import { glyphs } from "../glyphs.js"
import {
  formatDiffLines,
  toolDisplayName,
} from "../transcript/format/index.js"
import { theme } from "../theme.js"

export type PermissionPromptProps = {
  columns: number
  permission: { tool: string; detail: string; cwd?: string; diff?: string }
}

/**
 * Inline approval card in Claude Code's shape: the question, the exact tool
 * call, then numbered replies. Keys 1/2/3 (and y/a/n) answer it.
 */
export function PermissionPrompt({ columns, permission }: PermissionPromptProps) {
  const action = permission.tool === "bash" ? "execute" : "use"

  return (
    <Box marginTop={1} paddingX={2} flexDirection="column">
      <Text bold wrap="truncate">
        Do you want to proceed?
      </Text>
      <Text wrap="truncate">
        <Text color={theme.warning}>{glyphs.tool}</Text>{" "}
        <Text bold>{toolDisplayName(permission.tool)}</Text>
        <Text dimColor> ({action})</Text>
      </Text>
      <Text bold wrap="truncate">
        {"  "}
        {permission.detail || "(no details)"}
      </Text>
      {permission.cwd ? (
        <Text dimColor wrap="truncate">
          {"  "}Working directory: {permission.cwd}
        </Text>
      ) : null}
      {permission.diff
        ? formatDiffLines(permission.diff, Math.max(20, columns - 6), false)
            .slice(0, 6)
            .map((line, index) => (
              <Text
                key={index}
                color={line.color}
                dimColor={line.dim}
                wrap="truncate"
              >
                {"  "}
                {line.text}
              </Text>
            ))
        : null}
      <Box marginTop={1} flexDirection="column">
        <Text wrap="truncate">
          <Text color={theme.success}>{glyphs.pointer} 1.</Text> Yes
        </Text>
        <Text dimColor wrap="truncate">
          {"  "}2. Yes, and don't ask again for this tool in this session
        </Text>
        <Text dimColor wrap="truncate">
          {"  "}3. No, and tell OpenContinue what to do differently (esc)
        </Text>
      </Box>
    </Box>
  )
}
