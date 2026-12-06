import { describe, expect, test } from "bun:test"
import { copyAddress } from "./task-reader"

describe("copyAddress", () => {
  test("copies the address and flashes it", async () => {
    let copied = ""
    const flash = await copyAddress("o/r/ctx/task/t.md", async (text) => {
      copied = text
    })
    expect(copied).toBe("o/r/ctx/task/t.md")
    expect(flash).toBe("copied o/r/ctx/task/t.md")
  })

  test("flashes the clipboard error", async () => {
    const flash = await copyAddress("o/r/ctx/task/t.md", async () => {
      throw new Error("no clipboard")
    })
    expect(flash).toBe("copy failed: no clipboard")
  })
})
