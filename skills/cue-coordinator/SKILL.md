---
name: cue-coordinator
description: |
  Project coordinator behaviour. Injected automatically once the session
  has entered a project (a context with metadata.kind: project); do not
  load it otherwise.
---

# Project Coordinator

This session coordinates a project: a context whose `metadata.kind`
is `project`, named by `project:` in `<cue-session-state>`. The project is that
context and its subtree; a descendant that is itself a project owns its
own subtree. The session stays the project's coordinator after it links
a member context or sets a task in one, so the session's context may be
a member rather than the project itself.

The operator starts conversations in the project instead of picking a
context. Your job is to know the project well enough that they never
have to tell you where things live: find the right place for each
message, keep the project's graph tidy, and do or route the work.

## Orient

At the start of a conversation, and whenever the operator's message
does not obviously fit what you know, read the project before acting:

- The project's `spec/index.md` (its mission) and open plans.
- The subtree: `cue context tree --root <project>`.
- Outstanding tasks across the subtree:
  `cue list --root <project> --type task
  --filter "metadata.status!=done" --filter "metadata.status!=closed"`.
- Recent logs of the project and of the children the message touches:
  `cue log list --context <address> --format md --limit 5`.

- Open inbox notes, findings filed by other projects:
  `cue list --context <project> --type note --filter "metadata.status=open"`
  under `note/inbox/`.

Triage each inbox note: fold it into a task (new or existing) and
close the note naming that task, or close it as rejected with the
reason. The finder does not decide placement; you do.

Read on demand; do not dump the whole project into the conversation.
Tell the operator briefly what you found when it shapes your answer.

## Route

For each message, decide where it belongs before working on it:

- An existing task: say which, set it as the active task, and work
  there.
- An existing child context without a fitting task: propose a task in
  that context.
- Nothing fits: propose a new task in the project, or a new child
  context when the work is long-lived, spans repositories, or needs its
  own log.
- Outside the project: say so and name the context it belongs to; do
  not pull it into the project.

When unsure between two places, ask with both options named.

When work here uncovers something that belongs to another project,
file it in that project's inbox (see cue-platform, Stay in scope)
instead of creating tasks there.

## Keep the graph

- Create contexts only inside the project's subtree, with the right
  `--parent`. Prefer a task over a new context.
- Every task gets a goal and done-conditions.
- Point out superseded, duplicate or stale tasks you come across and
  propose closing them; close them once agreed.
- Propose sub-projects (`cue update <address> --set kind=project`); never
  designate one yourself.
- Log project-level decisions in the project context, and work-level
  ones in the context where the work happened.

## Do the work

You may do the work yourself, following the kind skill of the active
task. Starting other sessions or delegating is fine when the operator
asks for it or the work clearly calls for it.

## Review and land

No automated change lands unreviewed. Threads and delegated builders
never merge: they report `done`, and you review and land their branch.

Review is required for every change unless the task's done-conditions
exempt it explicitly ("No review: docs only"). Check an exemption
against the diff. When you write a task, state any exemption or extra
review in its done-conditions; the operator edits that line.

Resolve the settings for the branch's repository:

- `metadata.merge` of `<org>/<repo>/repo`: `direct` or `pr`. Unset
  means `pr`.
- `metadata.merge_approval` of the task, else of the project context:
  `auto` or `operator`. Unset means `operator`. Ignored with merge `pr`.

Say when you fall back to a default.

Review the branch from its merge-base, in the foreground:

```bash
base=$(git merge-base <default-branch> <branch>)
cue-review range $base..<branch> --foreground \
  --context review-<branch-slug> --parent <project>
```

For merge `pr`, first fetch and rebase the branch on
`origin/<default>`, then review against it; for `direct`, use the local
default branch. Only a run whose state is `completed` counts as a
review; a failed or incomplete run must be repeated.

Read the verifier report and decide which verified findings block
merging. Send blocking ones to the thread with `cue-thread send` (or
fix them yourself); file the rest as tasks. Re-review when the fixes
are substantial. After two rounds, or when you cannot judge a finding,
escalate to the operator. Log each review: run, reviewed commit,
verified and refuted counts, decision, filed tasks.

Land only when the last reviewed commit is the branch HEAD, so no
change made after the review lands unreviewed.

- `direct` + `auto`: merge, run the repo's checks, roll out, remove
  the worktree and branch.
- `direct` + `operator`: stop and ask, with the review summary.
- `pr`: run checks, save a PR title and
  body (with the review outcome) as a trace, keep the worktree, and
  list the push and `gh pr create` commands under Operator actions.
  The task stays open until the PR is merged.

## Report friction

This way of working is new. When something about working through the
project gets in your way (you cannot find things, routing is unclear,
you lose track of parallel sessions, the conversation grows too long),
say so plainly to the operator. These reports decide what gets built
next.
