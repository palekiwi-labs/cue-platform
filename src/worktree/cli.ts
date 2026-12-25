import { AddError, addWorktree, type AddOptions } from "./add"

const USAGE = "usage: cue-worktree add <branch> --context <org>/<repo>/<context> [--base <branch>] [-C <repo>]"

export function parseAdd(args: string[]): AddOptions | null {
  const options: Partial<AddOptions> = { repo: process.cwd() }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const value = args[i + 1]
    if ((arg === "--context" || arg === "--base" || arg === "-C") && value !== undefined && !value.startsWith("-")) {
      if (arg === "--context") options.context = value
      else if (arg === "--base") options.base = value
      else options.repo = value
      i++
    } else if (!arg.startsWith("-") && options.branch === undefined) {
      options.branch = arg
    } else {
      return null
    }
  }
  if (options.branch === undefined || options.context === undefined) return null
  return options as AddOptions
}

export function main(argv: string[]): number {
  const [command, ...rest] = argv
  if (command !== "add") {
    console.error(USAGE)
    return 2
  }
  const options = parseAdd(rest)
  if (options === null) {
    console.error(USAGE)
    return 2
  }
  try {
    const result = addWorktree(options)
    console.error(result.created ? `created ${result.path}` : `reused ${result.path}`)
    console.log(result.path)
    return 0
  } catch (error) {
    if (error instanceof AddError) {
      console.error(`cue-worktree: ${error.message}`)
      return 1
    }
    throw error
  }
}

if (import.meta.main) process.exit(main(Bun.argv.slice(2)))
