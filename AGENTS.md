# cue-platform

The pi-side integration of cue (TypeScript): extensions, tools,
skills and prompts, plus the nix package that ships the cue binaries
into the agent VM.

## Lifecycle (VM-only repository)

This repository is used only inside the agent VM: only casm-home
consumes it, as a local `git+file` input on master. No host builds or
runs it, so the agent owns the whole cycle:

- Work on a branch in a worktree made with
  `cue-worktree add <branch> --context <org>/<repo>/<context>`.
  Never commit on master directly; never write branch config by hand.
- QA on the branch: run pi from the worktree, or point a build at it
  with `--override-input` for the duration of the test.
- Run `bun run typecheck` (`tsc --noEmit`) and `bun test ./src` on the
  branch before merging, and on master after the merge.
- When it is done and checked, merge it into master in the root
  checkout with `--no-ff`, then remove the worktree and the branch.
  Keep branches small so they merge soon.
- pi loads extensions and skills from the root checkout, so master is
  live in the next session without a rebuild.
- Roll out the nix package yourself: `task bump-cue-platform` in
  `~/code/palekiwi/casm-home`.
- Never ask the operator to fetch, merge, switch or roll out on the
  host. The only operator action is publishing master to GitHub
  (`git fetch vm` then `git push` on the host); list it under
  "Operator actions" and keep going.
- Never point a consumer input at a feature branch.
