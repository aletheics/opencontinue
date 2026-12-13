import { existsSync, globSync, readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import type { Tool } from "@opencontinue/tools"
import { z } from "zod"

import { parseFrontmatter } from "./project.js"

export type SkillDefinition = {
  id: string
  name: string
  description: string
  body: string
  /** Workspace-relative path, or the absolute global path. */
  file: string
  files: string[]
}

const SKILL_ROOTS = [
  ".opencontinue/skills",
  ".continue/skills",
  ".claude/skills",
]

/**
 * Discovers `SKILL.md` directories in the workspace and the user's global
 * skill folders. A skill needs a name and description; malformed files are
 * skipped.
 */
export function discoverSkills(
  workspace: string,
  options: { home?: string } = {},
): SkillDefinition[] {
  const root = path.resolve(workspace)
  const home = options.home ?? os.homedir()
  const directories = [
    ...SKILL_ROOTS.map((directory) => path.join(root, directory)),
    path.join(home, ".opencontinue", "skills"),
    path.join(home, ".claude", "skills"),
  ]

  const skills = new Map<string, SkillDefinition>()
  for (const directory of directories) {
    if (!existsSync(directory)) continue
    const files = globSync("**/SKILL.md", { cwd: directory })
      .map((file) => path.resolve(directory, String(file)))
      .sort()
    for (const file of files) {
      const skill = readSkill(file, root)
      if (!skill) continue
      // Workspace skills win over global ones with the same id.
      if (!skills.has(skill.id)) skills.set(skill.id, skill)
    }
  }
  return [...skills.values()].sort((left, right) =>
    left.name.localeCompare(right.name),
  )
}

function readSkill(file: string, root: string): SkillDefinition | undefined {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch {
    return undefined
  }
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const { meta, body } = parseFrontmatter(clean)
  const name =
    typeof meta.name === "string" && meta.name.trim()
      ? meta.name.trim()
      : path.basename(path.dirname(file))
  const description =
    typeof meta.description === "string" ? meta.description.trim() : ""
  if (!name || !description || !body) return undefined
  const directories = path.dirname(file)
  const relative = path.relative(root, file).replace(/\\/g, "/")
  return {
    id: name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, ""),
    name,
    description,
    body,
    file: relative.startsWith("..") ? file : relative,
    files: globSync("**/*", { cwd: directories })
      .map((entry) => String(entry).replace(/\\/g, "/"))
      .filter((entry) => entry !== "SKILL.md")
      .sort(),
  }
}

/** A compact skill catalog for the system prompt. */
export function skillsPrompt(skills: readonly SkillDefinition[]): string {
  if (skills.length === 0) return ""
  return [
    "Available skills. When a skill's description matches the task, call the skill tool with its name before proceeding.",
    ...skills.map((skill) => `- ${skill.name}: ${skill.description}`),
  ].join("\n")
}

export function createSkillTool(skills: readonly SkillDefinition[]): Tool {
  const byName = new Map<string, SkillDefinition>()
  for (const skill of skills) {
    byName.set(skill.id, skill)
    byName.set(skill.name.toLowerCase(), skill)
  }

  const input = z.object({
    name: z
      .string()
      .min(1)
      .describe("Skill name from the available skills list"),
  })

  return {
    name: "skill",
    description:
      "Load a skill's instructions. Use when the skill description matches the task, then follow the returned guidance.",
    capability: "read",
    input,
    async execute(raw) {
      const { name } = input.parse(raw)
      const skill = byName.get(name) ?? byName.get(name.toLowerCase())
      if (!skill) {
        throw new Error(
          `Unknown skill: ${name}. Available: ${skills.map((item) => item.name).join(", ") || "none"}`,
        )
      }
      return [
        `Skill: ${skill.name}`,
        skill.description,
        "",
        skill.body,
        ...(skill.files.length
          ? ["", `Files: ${skill.files.join(", ")}`]
          : []),
      ].join("\n")
    },
  }
}
