import { describe, expect, test } from "bun:test"
import { originScope } from "./origin-scope"

describe("originScope", () => {
  test("derives org/repo like cue", () => {
    expect(originScope("git@github.com:palekiwi-labs/cue.git")).toBe("palekiwi-labs/cue")
    expect(originScope("https://github.com/palekiwi/palekiwi")).toBe("palekiwi/palekiwi")
    expect(originScope("/srv/git/org/repo.git/")).toBe("org/repo")
    expect(originScope("repo")).toBeNull()
  })
})
