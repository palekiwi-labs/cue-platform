# cue-platform

pi integration of cue (TypeScript): extensions, tools, skills, prompts
and the nix packages for the agent VM. Used only in the VM.

- Before merging and after: `bun run typecheck` and `bun test ./src`.
- You own the whole cycle: merge to master, then `task bump-cue-platform`
  in `~/code/palekiwi/casm-home`. pi loads extensions and skills from
  the root checkout, so master is live in the next session. Never ask
  the operator to merge or roll out; only publishing master is theirs.
- cue is pinned from GitHub: `nix flake update cue` works only after
  the operator pushes cue.
