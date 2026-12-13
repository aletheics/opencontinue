import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { createSkillTool, discoverSkills, skillsPrompt } from "./skills.js"

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(
    temporary.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  )
})

async function workspace(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencontinue-skills-"))
  temporary.push(directory)
  return directory
}

async function writeSkill(
  root: string,
  id: string,
  frontmatter: string,
  body: string,
): Promise<void> {
  const directory = path.join(root, ".opencontinue", "skills", id)
  await mkdir(directory, { recursive: true })
  await writeFile(
    path.join(directory, "SKILL.md"),
    `---\n${frontmatter}\n---\n\n${body}`,
  )
}

describe("skills", () => {
  it("discovers SKILL.md files and their files", async () => {
    const root = await workspace()
    await writeSkill(
      root,
      "checks",
      "name: checks\ndescription: Use when running checks.",
      "# Checks\n\nRun checks.",
    )
    await writeFile(
      path.join(root, ".opencontinue", "skills", "checks", "run.sh"),
      "echo ok",
    )
    await writeSkill(root, "broken", "name: broken", "body")

    const skills = discoverSkills(root, { home: root })
    expect(skills.map((skill) => skill.id)).toEqual(["checks"])
    expect(skills[0]).toMatchObject({
      name: "checks",
      description: "Use when running checks.",
      body: "# Checks\n\nRun checks.",
    })
    expect(skills[0]?.files).toContain("run.sh")
  })

  it("builds a catalog and a working tool", async () => {
    const root = await workspace()
    await writeSkill(
      root,
      "unit-tests",
      "name: unit-tests\ndescription: Use when adding tests.",
      "Prefer Vitest.",
    )
    const skills = discoverSkills(root, { home: root })
    expect(skillsPrompt(skills)).toContain("- unit-tests: Use when adding tests.")

    const tool = createSkillTool(skills)
    const output = await tool.execute(
      { name: "unit-tests" },
      { workspace: root, sessionId: "test" },
    )
    expect(String(output)).toContain("Skill: unit-tests")
    expect(String(output)).toContain("Prefer Vitest.")
    await expect(
      tool.execute({ name: "missing" }, { workspace: root, sessionId: "test" }),
    ).rejects.toThrow(/Unknown skill/)
  })

  it("returns an empty catalog when nothing is found", () => {
    expect(skillsPrompt([])).toBe("")
  })
})
