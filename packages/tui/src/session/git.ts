import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)

const MAX_PATCH_BYTES = 8_000_000

export type WorkspaceDiff = {
  status: string
  stat: string
  /** Unified patch for tracked changes and untracked files. */
  patch: string
}

async function git(
  workspace: string,
  args: string[],
  maxBuffer = 1_000_000,
): Promise<string> {
  const { stdout } = await exec("git", args, {
    cwd: workspace,
    timeout: 5_000,
    maxBuffer,
    windowsHide: true,
  })
  return stdout.trimEnd()
}

/** `git diff --no-index` exits 1 when files differ; that is the useful case. */
async function diffCommand(workspace: string, args: string[]): Promise<string> {
  try {
    return await git(workspace, args, MAX_PATCH_BYTES)
  } catch (error) {
    const failure = error as { code?: number; stdout?: string }
    if (failure.code === 1 && typeof failure.stdout === "string") {
      return failure.stdout.trimEnd()
    }
    throw error
  }
}

/**
 * Read-only view of the working tree. Uses git plumbing directly so the TUI
 * never shells through the agent permission gate for a display command.
 */
export async function workspaceDiff(workspace: string): Promise<WorkspaceDiff> {
  const common = ["-c", "core.quotepath=false", "-c", "color.ui=false"]
  const status = await git(workspace, [...common, "status", "--short"])
  const stat = await git(workspace, [...common, "diff", "--stat"])
  const tracked = await diffCommand(workspace, [
    ...common,
    "diff",
    "--no-color",
    "--patch",
  ])

  const untracked = (
    await git(workspace, [...common, "ls-files", "--others", "--exclude-standard"])
  )
    .split(/\r?\n/)
    .filter(Boolean)

  const patches: string[] = [tracked].filter(Boolean)
  for (const file of untracked) {
    try {
      const patch = await diffCommand(workspace, [
        ...common,
        "diff",
        "--no-color",
        "--no-index",
        "--",
        "/dev/null",
        file,
      ])
      if (patch.trim()) patches.push(patch)
    } catch {
      // A file that cannot be diffed is skipped.
    }
  }

  return { status, stat, patch: patches.join("\n") }
}

export function formatWorkspaceDiff(diff: WorkspaceDiff): string {
  const lines = [diff.status, diff.stat].filter((part) => part.length > 0)
  return lines.length > 0 ? lines.join("\n") : "No working tree changes."
}
