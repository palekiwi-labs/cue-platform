import { expect, test } from "bun:test"
import { workdirBranchCache } from "./footer"

test("workdir branch is looked up in the background and cached per directory", async () => {
  let t = 0
  let renders = 0
  const lookups: string[] = []
  const cache = workdirBranchCache(
    () => renders++,
    async (dir) => {
      lookups.push(dir)
      return `br-${dir}`
    },
    () => t,
  )
  expect(cache.get("/a")).toBeUndefined()
  expect(cache.get("/a")).toBeUndefined()
  await Promise.resolve()
  expect(cache.get("/a")).toBe("br-/a")
  expect(renders).toBe(1)
  expect(lookups).toEqual(["/a"])
  expect(cache.get("/b")).toBeUndefined()
  await Promise.resolve()
  expect(cache.get("/b")).toBe("br-/b")
  t = 10_000
  expect(cache.get("/b")).toBe("br-/b")
  await Promise.resolve()
  expect(lookups).toEqual(["/a", "/b", "/b"])
  expect(renders).toBe(2)
})
