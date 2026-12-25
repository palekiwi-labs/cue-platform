---
name: cue-review
description: |
  Review sessions and the cue-review CLI. Use when the active task kind is
  review, when the operator asks to review a PR or branch, start or check
  review runs, or discuss/triage review findings.
---

# Review Sessions

A review session evaluates work it did not produce. It usually lives in a
dedicated review context and drives the `cue-review` CLI (on PATH wherever the
cue-platform tools are installed: the agent VM), which orchestrates multi-agent reviews
(reviewers -> merge -> verify) as `cue-supervisor submit` batches, one per
phase, and saves findings as cue review artifacts. Manifest entries name a
roster agent and optional model alias; the supervisor resolves both.

## Purpose and Outputs

- **Purpose**: Inspect diffs, analyse quality and correctness, record and
  verify findings, and triage them to resolution.
- **Outputs**: Review artifacts (`review/<RUN_ID>/`), traces (`trace/`),
  and milestone history (the context log).

## Boundaries

- Operates separately from `build` to avoid self-review bias.
- Record findings; do not silently fix them while reviewing. Addressing
  agreed findings is follow-up build work.

## Lifecycle

1. **Context**: PR reviews always use `<org>/<repo>/review-pr-<N>`;
   other targets use `review-<branch-slug>` (`cue context create ...`,
   or let cue-review create it). When you create it,
   parent it under the context of the work being reviewed, or the
   scope's review root if that work has no context. Sessions reviewing
   that work link to it (`cue-session-link`). Never run
   `cue context switch`; branches are linked only by `cue-worktree add`.
2. **Run**: fire the pipeline, do not babysit it. One command per review
   target; all are detached by default (a window in the `review` tmux
   session) and return immediately:

       cue-review pr 123 [124 ...]     [-C <dir>]
       cue-review branch [<name>]     [--base <integration-ref>] [-C <dir>]
       cue-review commit <sha>        [-C <dir>]
       cue-review range <base>..<head> [-C <dir>]

   - `pr`: resolves via `gh`, fetches refs. Context `review-pr-<N>`,
     fixed: `--context` is rejected. Station reads PR reviews from this
     context, so every producer for one PR (review runs, station
     comment rounds, walkthroughs) lands in one place.
   - `branch` (no name = current branch): pre-PR review, no gh needed.
     Base is the merge-base with `origin/HEAD` (or `--base`). Context
     `review-<branch-slug>`.
   - `commit`: reviews one commit against its first parent.
   - `range`: exact tree-to-tree diff of the two commits, no merge-base
     substitution.

   `branch`, `commit` and `range` share the naming scheme
   `review-<branch-slug>` of the branch the reviewed head belongs to
   (current branch first, then any local, then remote-tracking); pass
   `--context` to override (e.g. a commit with no branch).

   Refs are resolved to SHAs before anything detaches. Windows are named
   `pr-<N>` / `b-<tail>` / `c-<sha>` / `r-<sha>` and tagged with the
   context, title, target kind and SHAs. `--foreground` blocks (summary
   on stdout) only on explicit request; `--force` fires past a window
   already running for the same context; for non-PR targets `--context`
   overrides the automatic name (single target only).

   All four targets accept `--parent <org>/<repo>/<context>` (single
   target only). When operating inside a feature work context, pass
   `--parent <current-context-address>` to link the new review context
   to that work. The parent applies only when creating a context;
   existing contexts are reused without changing their parent.

   Manifests are selected by name: `--manifest <name>` reads
   `~/.config/cue/review/<name>.json` (global only; project-specific
   ones are name-prefixed, e.g. `spabreaks-...`). Default `default`
   (reviewers opus+sol, merger sol, verifier opus; ~$0.5, minutes/PR).
   Other manifests: `unslop` (AI-slop check against the slop registry,
   one cheap reviewer, no verify; use when asked for an unslop or slop
   review). List all with `cue-review manifests` (`--json` for
   name/path records); pick the one
   the operator names, else `default`.
3. **Collect**: `cue-review status` lists windows with
   `@review_state` (running/ok/failed/pending). When `ok`, read:
   - findings: `<scope>/<context>/review/runs/<RUN_ID>/verifiers-<name>.json`
     (verified findings; refuted ones stay, marked dismissed)
   - merge list `merge-<name>.json`; raw reviews `reviewers-<name>.json`
   - run record `run.json`: check target and resolved SHAs first; older
     runs may review a different revision. Version 1 records manifest,
     phase/entry inputs and artifacts, receipt metrics and errors (resolved
     agent, model id, system-prompt hash, usage, cost, run path; batch
     id, label and job per phase), and bounded observed model/tool
     activity. `receipt.model` is the resolved configuration; `observed.models` comes from runtime events.
     Missing receipts/streams are explicit, not zero-cost/no-activity.
     `observed.requests` are tool requests, not proof of files read or
     comprehension. Finding `source_ids` are `<artifact address>#<id>`;
     match them to entry artifacts for provenance; new agent artifacts
     do not repeat model metadata.
   - diff: not stored. Reproduce it with `diff_command` from `run.json`
     (`git diff --no-ext-diff <base> <head>`); both shas are pinned as
     `refs/review/runs/<RUN_ID>/{base,head}`. Traces `trace/agent/`.

   RUN_ID is the run's start time in Unix seconds. Runs carry their
   `base` and `head`; group runs by `head` to see what exists for a
   revision. The newest run for the current head serves as the
   actionable backlog.
4. **Discuss and triage**: walk findings with the operator
   (`file:line_start-line_end` locations). Triage means updating a
   finding's `status` (`applied`) or `dismiss_reason` (`dismissed`)
   in place in the latest verifier artifact. Agent artifacts otherwise
   stay immutable. The runner alone atomically updates `run.json` after
   each phase; never edit its provenance during triage. Addressing agreed
   findings happens as normal
   build work afterwards, logged as milestones.

Interrupted runs (window state `failed`, exit 130) may hold partial
artifacts. A hard interruption can leave `run.json` at its last completed
phase with state `running`; this is not proof of a live process or clean
cleanup. A reported abort is recorded as `aborted`; later phases are
skipped. Failed/incomplete runs may also contain usable artifacts.
