import { describe, expect, test } from "bun:test"
import { anchorLinks, copyText, headingTitle, matchHeading, questionsSection, slug, sourceChunks } from "./chunks"

const texts = (source: string) => sourceChunks(source).map((c) => c.text)

describe("sourceChunks", () => {
  test("splits runs of non-blank lines at blank lines", () => {
    expect(texts("# Title\nintro\n\n\n  \npara one\nstill one\n\nlast")).toEqual([
      "# Title\nintro",
      "para one\nstill one",
      "last",
    ])
  })

  test("ignores leading and trailing blank lines and CRLF endings", () => {
    expect(texts("\n\r\na\r\nb\r\n\r\nc\n\n")).toEqual(["a\nb", "c"])
  })

  test("keeps a fenced code block with blank lines in one chunk of its own", () => {
    const source = "before\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nafter"
    expect(texts(source)).toEqual(["before", "```ts\nconst a = 1\n\nconst b = 2\n```", "after"])
  })

  test("splits a heading, a fence and a trailing sentence in tight Markdown", () => {
    const source = "## Deploy\n```bash\ngcloud run deploy api --region europe-west1\n```\nThen check the logs."
    expect(texts(source)).toEqual([
      "## Deploy",
      "```bash\ngcloud run deploy api --region europe-west1\n```",
      "Then check the logs.",
    ])
  })

  test("matches tilde fences and longer closing fences", () => {
    expect(texts("~~~\na\n\n```\nb\n~~~~\n\nc")).toEqual(["~~~\na\n\n```\nb\n~~~~", "c"])
    expect(texts("````\na\n```\n\nb\n````\n\nc")).toEqual(["````\na\n```\n\nb\n````", "c"])
  })

  test("an unclosed fence runs to the end", () => {
    expect(texts("```\na\n\nb")).toEqual(["```\na\n\nb"])
    expect(texts("para\n```\na\n\n- b")).toEqual(["para", "```\na\n\n- b"])
  })

  test("a four-backtick fence wraps a three-backtick fence", () => {
    const source = "````md\n```sh\nls\n```\n\nmore\n````\nafter"
    expect(texts(source)).toEqual(["````md\n```sh\nls\n```\n\nmore\n````", "after"])
  })

  test("keeps a blockquote with blank lines, items and a fence in one chunk", () => {
    const source = "> note:\n> - a\n> - b\n> ```\n> x\n>\n> y\n> ```\n\nafter"
    expect(texts(source)).toEqual(["> note:\n> - a\n> - b\n> ```\n> x\n>\n> y\n> ```", "after"])
  })

  test("a backtick line inside an indented code block does not open a fence", () => {
    expect(texts("para\n\n    code\n    ```\n    more\n\nafter")).toEqual([
      "para",
      "    code\n    ```\n    more",
      "after",
    ])
  })

  test("inline backticks at a line start are not a fence", () => {
    expect(texts("```a``` is code\n\nnext")).toEqual(["```a``` is code", "next"])
  })

  test("dedents indented chunks that continue a list item", () => {
    const source = "1. Step\n\n   More about it.\n\n   ```sh\n   ls\n\n   pwd\n   ```\n\n2. Next"
    expect(sourceChunks(source)).toEqual([
      { text: "1. Step", indent: 0 },
      { text: "More about it.", indent: 3 },
      { text: "```sh\nls\n\npwd\n```", indent: 3 },
      { text: "2. Next", indent: 0 },
    ])
  })

  test("splits a tight ordered list of ten items into ten chunks", () => {
    const items = Array.from({ length: 10 }, (_, i) => `${i + 1}. item ${i + 1}`)
    expect(texts(items.join("\n"))).toEqual(items)
  })

  test("splits task list items", () => {
    expect(texts("- [ ] a\n- [x] b")).toEqual(["- [ ] a", "- [x] b"])
  })

  test("keeps lazy continuation lines with their item", () => {
    expect(texts("- foo\nbar\n- baz")).toEqual(["- foo\nbar", "- baz"])
  })

  test("keeps indented continuation and nested lists with their item", () => {
    expect(texts("1. a\n   more a\n   - a.1\n   - a.2\n     1. deep\n2. b\n   - b.1\n- c\n  - c.1")).toEqual([
      "1. a\n   more a\n   - a.1\n   - a.2\n     1. deep",
      "2. b\n   - b.1",
      "- c\n  - c.1",
    ])
  })

  test("splits items of every bullet and ordered marker", () => {
    expect(texts("+ a\n+ b\n* c\n* d\n1) e\n2) f\n- g")).toEqual(["+ a", "+ b", "* c", "* d", "1) e", "2) f", "- g"])
  })

  test("a thematic break is not a list item", () => {
    expect(texts("- a\n\n* * *\n\nb")).toEqual(["- a", "* * *", "b"])
  })

  test("a lead-in sentence glued to a list is its own chunk", () => {
    expect(texts("Steps:\n1. a\n2. b")).toEqual(["Steps:", "1. a", "2. b"])
    expect(texts("Options:\n- a\n- b")).toEqual(["Options:", "- a", "- b"])
  })

  test("splits a fence out of a list item as an indented continuation", () => {
    expect(sourceChunks("1. Run:\n   ```sh\n   ls\n\n   pwd\n   ```\n   then this.\n2. Next")).toEqual([
      { text: "1. Run:", indent: 0 },
      { text: "```sh\nls\n\npwd\n```", indent: 3 },
      { text: "then this.", indent: 3 },
      { text: "2. Next", indent: 0 },
    ])
    expect(sourceChunks("- Run:\n  ~~~\n  ls\n  ~~~\n- Next")).toEqual([
      { text: "- Run:", indent: 0 },
      { text: "~~~\nls\n~~~", indent: 2 },
      { text: "- Next", indent: 0 },
    ])
  })

  test("a fence in an item opens only within three columns of the item content", () => {
    expect(texts("- a\n\n        ```\n        x\n\n- b")).toEqual(["- a", "      ```\n      x", "- b"])
  })

  test("an unclosed fence in a list item ends with the item", () => {
    expect(sourceChunks("1. a\n   ```\n   x\n\n   y\n2. b\n3. c")).toEqual([
      { text: "1. a", indent: 0 },
      { text: "```\nx\n\ny", indent: 3 },
      { text: "2. b", indent: 0 },
      { text: "3. c", indent: 0 },
    ])
  })

  test("a table followed directly by a list splits before the list", () => {
    expect(texts("| a | b |\n| - | - |\n| 1 | 2 |\n- item\n- next")).toEqual([
      "| a | b |\n| - | - |\n| 1 | 2 |",
      "- item",
      "- next",
    ])
  })

  test("an ATX heading line starts a chunk and marks it as a heading", () => {
    expect(sourceChunks("intro\n## One\nbody\n   # Two\n- item\n### Three")).toEqual([
      { text: "intro", indent: 0 },
      { text: "## One\nbody", indent: 0, heading: true },
      { text: "   # Two", indent: 0, heading: true },
      { text: "- item", indent: 0 },
      { text: "### Three", indent: 0, heading: true },
    ])
  })

  test("setext headings, fenced, indented, quoted and item lines are not headings", () => {
    const source = "Title\n=====\n\n```md\n# fenced\n```\n\n    # code\n\n> # quoted\n\n- a\n\n  # in item\n\n#tag"
    expect(sourceChunks(source).filter((c) => c.heading)).toEqual([])
  })

  test("leaves indented chunks alone outside a list", () => {
    expect(sourceChunks("para\n\n    code")).toEqual([
      { text: "para", indent: 0 },
      { text: "    code", indent: 0 },
    ])
    expect(sourceChunks("- item\n\npara\n\n  indented")).toEqual([
      { text: "- item", indent: 0 },
      { text: "para", indent: 0 },
      { text: "  indented", indent: 0 },
    ])
  })
})

describe("questionsSection", () => {
  const section = (source: string) => questionsSection(sourceChunks(source))

  test("starts at the last Questions heading of any level or case and counts its list items", () => {
    const source = "# Questions\n\nold\n\nplan\n\n### questions ###\n\n1. one?\n   more\n2. two?\n   - sub\n3. three?"
    expect(section(source)).toEqual({ start: 3, first: 4, count: 3 })
  })

  test("without list items counts the chunks after the heading", () => {
    expect(section("x\n\n## Questions\n\nFirst?\n\nSecond?")).toEqual({ start: 1, first: 2, count: 2 })
    expect(section("x\n\n## Questions\nOnly this?")).toEqual({ start: 1, first: 1, count: 1 })
  })

  test("ignores bold lines, other titles, fenced and quoted headings, and an empty section", () => {
    expect(section("**Questions**\n\n1. a?")).toBeUndefined()
    expect(section("## Open questions\n\n1. a?")).toBeUndefined()
    expect(section("```md\n## Questions\n\n1. a?\n```")).toBeUndefined()
    expect(section("> ## Questions\n>\n> 1. a?")).toBeUndefined()
    expect(section("text\n\n## Questions")).toBeUndefined()
  })
})

describe("heading links", () => {
  test("slug lowercases, drops punctuation and joins spaces and hyphens", () => {
    expect(slug("Cache scope: `per-session` vs. *context*")).toBe("cache-scope-per-session-vs-context")
    expect(slug("  A  -- B ")).toBe("a-b")
  })

  test("headingTitle strips the marks of ATX headings only", () => {
    expect(headingTitle("## Cache scope ##")).toBe("Cache scope")
    expect(headingTitle("#")).toBe("")
    expect(headingTitle("#hashtag")).toBeUndefined()
    expect(headingTitle("plain")).toBeUndefined()
  })

  test("anchorLinks returns the slugs of in-page links in order, without repeats", () => {
    const text = "1. Keep [it](#Cache-Scope) or [that](<#two%20words>)? [web](https://x.y/#a) [again](#cache-scope)"
    expect(anchorLinks(text)).toEqual(["cache-scope", "two-words"])
    expect(anchorLinks("no links")).toEqual([])
  })

  test("matchHeading prefers an exact slug, then a prefix either way", () => {
    const titles = ["Plan", "Cache scope options", "Cache"]
    expect(matchHeading("cache", titles)).toBe(2)
    expect(matchHeading("cache-scope", titles)).toBe(1)
    expect(matchHeading("plan-details", titles)).toBe(0)
    expect(matchHeading("other", titles)).toBe(-1)
  })
})

describe("copyText", () => {
  test("strips the fences of a chunk that is one fenced code block", () => {
    expect(copyText("```\nbun run context --latest /home/pl/code/palekiwi/palekiwi\n```")).toBe(
      "bun run context --latest /home/pl/code/palekiwi/palekiwi",
    )
  })

  test("strips a language annotation or info string", () => {
    expect(copyText("```sh\nls -la\n```")).toBe("ls -la")
    expect(copyText("``` bash title=x\npwd\n```")).toBe("pwd")
    expect(copyText("~~~nu\nls\n~~~")).toBe("ls")
  })

  test("keeps inner lines, blank lines and indentation", () => {
    const source = "```sh\nif true; then\n  echo a\n\n  echo b\nfi\n```"
    expect(copyText(source)).toBe("if true; then\n  echo a\n\n  echo b\nfi")
  })

  test("accepts longer closing fences and nested shorter fences", () => {
    expect(copyText("```\na\n`````")).toBe("a")
    expect(copyText("````md\n```\nx\n```\n````")).toBe("```\nx\n```")
  })

  test("removes the fence indent from inner lines", () => {
    expect(copyText("  ```\n  ls\n    pwd\n  ```")).toBe("ls\n  pwd")
  })

  test("leaves mixed prose and code unchanged", () => {
    for (const source of ["Run this:\n```sh\nls\n```", "```sh\nls\n```\nthen check.", "```\na\n```\n```\nb\n```"]) {
      expect(copyText(source)).toBe(source)
    }
  })

  test("leaves unclosed, mismatched or empty fences unchanged", () => {
    for (const source of ["```sh\nls\n\npwd", "```\nls\n~~~", "````\nls\n```", "```\nls\n``` x", "```\n```"]) {
      expect(copyText(source)).toBe(source)
    }
  })

  test("strips the backticks of a chunk that is one inline code span", () => {
    expect(copyText("`git status --short`")).toBe("git status --short")
    expect(copyText("`` echo `date` ``")).toBe("echo `date`")
    expect(copyText("``echo `date` ``")).toBe("echo `date` ")
    expect(copyText("`` `x` ``")).toBe("`x`")
  })

  test("strips the marker and backticks of a list item that is only inline code", () => {
    expect(copyText("- `git status`")).toBe("git status")
    expect(copyText("3. `` echo `date` ``")).toBe("echo `date`")
    expect(copyText("* `ls`  ")).toBe("ls")
  })

  test("leaves list items with prose or several lines unchanged", () => {
    for (const source of ["- run `ls`", "- `ls` now", "- `ls`\n  more", "- [ ] `ls`", "-`ls`"]) {
      expect(copyText(source)).toBe(source)
    }
  })

  test("copies each fenced command of a tight heading, fence and sentence", () => {
    const source = "## Deploy\n```bash\ngcloud run deploy api --region europe-west1\n```\nThen check the logs."
    expect(sourceChunks(source).map((c) => copyText(c.text))).toEqual([
      "## Deploy",
      "gcloud run deploy api --region europe-west1",
      "Then check the logs.",
    ])
  })

  test("leaves inline code mixed with prose or other spans unchanged", () => {
    for (const source of ["Run `ls` now", "`ls` and `pwd`", "`ls`.", "`unclosed", "``", "` `", "`a`\n`b`", "**bold** `code`"]) {
      expect(copyText(source)).toBe(source)
    }
  })
})
