import { describe, expect, it } from "vitest"

import { parseUnifiedDiff } from "./diff-view.js"

const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,2 +1,2 @@",
  " const a = 1",
  "-const b = 2",
  "+const b = 3",
  "diff --git a/new.md b/new.md",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/new.md",
  "@@ -0,0 +1,2 @@",
  "+hello",
  "+world",
  "diff --git a/old.md b/old.md",
  "deleted file mode 100644",
  "--- a/old.md",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-gone",
].join("\n")

describe("diff view", () => {
  it("splits a patch into files with status and stats", () => {
    const files = parseUnifiedDiff(PATCH)

    expect(files).toHaveLength(3)
    expect(files[0]).toMatchObject({
      path: "src/app.ts",
      status: "modified",
      added: 1,
      removed: 1,
    })
    expect(files[1]).toMatchObject({
      path: "new.md",
      status: "added",
      added: 2,
      removed: 0,
    })
    expect(files[2]).toMatchObject({
      path: "old.md",
      status: "deleted",
      added: 0,
      removed: 1,
    })
  })

  it("returns no files for an empty patch", () => {
    expect(parseUnifiedDiff("")).toEqual([])
  })
})
