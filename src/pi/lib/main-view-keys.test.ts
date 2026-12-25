import { beforeEach, describe, expect, test } from "bun:test"
import { mainViewKeys, registerMainViewKey } from "./main-view-keys"

const entry = (key: string, label: string) => ({ key: key as never, label, group: "view" as const, run: () => {} })

describe("registerMainViewKey", () => {
  beforeEach(() => mainViewKeys().clear())

  test("registers a key", () => {
    registerMainViewKey(entry("c", "contexts"))
    expect(mainViewKeys().get("c")?.label).toBe("contexts")
  })

  test("re-registering the same action replaces it", () => {
    registerMainViewKey(entry("c", "contexts"))
    registerMainViewKey(entry("c", "contexts"))
    expect(mainViewKeys().size).toBe(1)
  })

  test("rejects a key taken by another action", () => {
    registerMainViewKey(entry("c", "contexts"))
    expect(() => registerMainViewKey(entry("c", "create"))).toThrow(/taken/)
  })

  test("rejects keys the editor reserves", () => {
    for (const key of ["i", "e", "q", "?"]) expect(() => registerMainViewKey(entry(key, "x"))).toThrow(/reserved/)
  })
})
