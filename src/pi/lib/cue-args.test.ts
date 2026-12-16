import { describe, expect, test } from "bun:test"
import { provenanceFlags } from "./cue-args"

describe("provenanceFlags", () => {
  test("names the pi harness and session", () => {
    expect(provenanceFlags("s1")).toEqual([
      "--harness",
      "pi",
      "--session-id",
      "s1",
    ])
  })

  test("omits an empty session id", () => {
    expect(provenanceFlags(undefined)).toEqual(["--harness", "pi"])
    expect(provenanceFlags(" ")).toEqual(["--harness", "pi"])
  })
})
