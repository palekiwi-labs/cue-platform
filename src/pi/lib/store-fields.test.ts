import { describe, expect, test } from "bun:test"
import { parseMetadataField } from "./store-fields"

const doc = (fm: string, body = "body\n") => `---\n${fm}\n---\n${body}`

describe("parseMetadataField", () => {
  test("reads plain values from the metadata map", () => {
    const text = doc("created_at: 1\nparent: a/b/c/task/x.md\nmetadata:\n  status: open\n  kind: build")
    expect(parseMetadataField(text, "status")).toBe("open")
    expect(parseMetadataField(text, "kind")).toBe("build")
  })

  test("decodes JSON-style double-quoted values", () => {
    const text = doc('metadata:\n  description: "a: \\"quoted\\" value"\n  kind: "review"')
    expect(parseMetadataField(text, "description")).toBe('a: "quoted" value')
    expect(parseMetadataField(text, "kind")).toBe("review")
  })

  test("decodes single-quoted values", () => {
    expect(parseMetadataField(doc("metadata:\n  description: 'it''s'"), "description")).toBe("it's")
  })

  test("ignores keys outside metadata", () => {
    expect(parseMetadataField(doc("kind: build\nmetadata:\n  status: open"), "kind")).toBeUndefined()
    expect(parseMetadataField(doc("metadata:\n  status: open\nkind: build"), "kind")).toBeUndefined()
    expect(parseMetadataField(doc("refs:\n  - kind: build\nmetadata:\n  status: open"), "kind")).toBeUndefined()
    expect(parseMetadataField(doc("created_at: 1", "metadata:\n  kind: build\n"), "kind")).toBeUndefined()
  })

  test("empty, missing and prefix-only keys are undefined", () => {
    expect(parseMetadataField(doc("metadata:\n  kind:"), "kind")).toBeUndefined()
    expect(parseMetadataField(doc('metadata:\n  kind: ""'), "kind")).toBeUndefined()
    expect(parseMetadataField(doc("metadata:\n  kinds: build"), "kind")).toBeUndefined()
    expect(parseMetadataField("no frontmatter", "kind")).toBeUndefined()
  })

  test("accepts CRLF line endings", () => {
    expect(parseMetadataField("---\r\nmetadata:\r\n  kind: build\r\n---\r\n", "kind")).toBe("build")
  })
})

describe("parseMetadataField block scalars", () => {
  const doc = "---\nmetadata:\n  description: |-\n    kind: project\n    more\n  status: open\n---\n"
  test("keys inside block-scalar content do not match", () => {
    expect(parseMetadataField(doc, "kind")).toBeUndefined()
  })
  test("a block-scalar value is returned as its text", () => {
    expect(parseMetadataField(doc, "description")).toBe("kind: project\nmore")
    expect(parseMetadataField(doc, "status")).toBe("open")
  })
})
