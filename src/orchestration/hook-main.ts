import { runHook } from "./hook-cli"

runHook(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(JSON.stringify({ hook: "failed", error: (error as Error).message }))
    process.exit(1)
  },
)
