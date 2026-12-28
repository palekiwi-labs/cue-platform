import { describe, expect, test } from "bun:test"
import { defaultMetadataFlags, meta, metadataOf } from "./metadata"

describe("metadataOf", () => {
  test("returns the metadata map of a row", () => {
    expect(metadataOf({ created_at: 1, metadata: { status: "open" } })).toEqual({ status: "open" })
  })

  test("is empty for missing or non-object metadata", () => {
    expect(metadataOf(undefined)).toEqual({})
    expect(metadataOf(null)).toEqual({})
    expect(metadataOf({})).toEqual({})
    expect(metadataOf({ metadata: null })).toEqual({})
    expect(metadataOf({ metadata: "x" })).toEqual({})
    expect(metadataOf({ metadata: ["a"] })).toEqual({})
  })
})

describe("meta", () => {
  test("reads a non-empty string value", () => {
    expect(meta({ metadata: { kind: "project" } }, "kind")).toBe("project")
  })

  test("ignores top-level keys, empty and non-string values", () => {
    expect(meta({ kind: "project" }, "kind")).toBeUndefined()
    expect(meta({ metadata: { kind: "" } }, "kind")).toBeUndefined()
    expect(meta({ metadata: { kind: 3 } }, "kind")).toBeUndefined()
    expect(meta(undefined, "kind")).toBeUndefined()
  })
})

describe("defaultMetadataFlags", () => {
  test("tasks start open at normal priority, plans and notes open, others bare", () => {
    expect(defaultMetadataFlags("task")).toEqual(["-f", "status=open", "-f", "priority=normal"])
    expect(defaultMetadataFlags("plan")).toEqual(["-f", "status=open"])
    expect(defaultMetadataFlags("note")).toEqual(["-f", "status=open"])
    expect(defaultMetadataFlags("trace")).toEqual([])
  })
})

test("meta renders number and boolean values as strings and skips lists", () => {
  const row = { metadata: { priority: 1, flag: true, tags: ["a"] } }
  expect(meta(row, "priority")).toBe("1")
  expect(meta(row, "flag")).toBe("true")
  expect(meta(row, "tags")).toBeUndefined()
})
