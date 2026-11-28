import type { GlanceTask } from "./tasks"

/** Scope and context the sample tasks belong to. */
export const SAMPLE_CONTEXT = "palekiwi/palekiwi/review-station"

/**
 * Hardcoded tasks modelled on the review-station context, with made-up
 * kinds, an in-progress task and extra refs, to try the glance layout
 * before it reads the store.
 */
export const SAMPLE_TASKS: GlanceTask[] = [
  {
    name: "unify-tab-keys",
    title: "Unify keys across the changes, findings and walkthrough tabs",
    status: "in-progress",
    priority: "normal",
    kind: "build",
    refs: [
      "palekiwi/palekiwi/review-station/task/unify-scroll-keys.md",
      "palekiwi/palekiwi/review-station/task/walkthrough-cards-view.md",
      "palekiwi/palekiwi/review-station/note/scroll-keys-survey.md",
    ],
  },
  {
    name: "review-prompts-home",
    title: "Find a durable home for the cue-review prompts",
    status: "open",
    priority: "normal",
    kind: "research",
    refs: ["palekiwi/palekiwi/station-review-context/task/pr-review-layout.md", "palekiwi/palekiwi/cue-review-script"],
  },
  {
    name: "unify-scroll-keys",
    title: "Unify station scroll keys with the pi-side convention",
    status: "open",
    priority: "low",
    kind: "design",
    refs: ["palekiwi/palekiwi/review-station/note/scroll-keys-survey.md", "palekiwi/palekiwi/review-station/spec/index.md"],
  },
  {
    name: "station-keymap-help",
    title: "Show a keymap help overlay in every station view",
    status: "open",
    priority: "high",
    kind: "build",
    refs: [],
  },
  {
    name: "walkthrough-preparer",
    title: "Walkthrough preparer: save tool, agent, supervisor submission",
    status: "complete",
    priority: "high",
    kind: "build",
    refs: [
      "palekiwi/palekiwi/station-pr-list/task/launch-review-run.md",
      "palekiwi/palekiwi/review-station/task/walkthrough-cards-view.md",
      "palekiwi/palekiwi/review-station/trace/handoff-walkthrough-v2.md",
    ],
  },
  {
    name: "pr-list-review-status",
    title: "PR list shows review status per PR, with a preview pane",
    status: "complete",
    priority: "high",
    kind: "build",
    refs: [
      "palekiwi/palekiwi/station-pr-list/task/launch-review-run.md",
      "palekiwi/palekiwi/cue-review-script/task/investigate-review-orchestration-lifecycle.md",
    ],
  },
  {
    name: "git-activity-review",
    title: "Git activity dashboard in station (GIT_ACTIVITY stream)",
    status: "complete",
    priority: "high",
    kind: "build",
    refs: [
      "palekiwi/palekiwi/git-activity-feed/plan/v1-global-hooks.md",
      "palekiwi/palekiwi/review-station/note/git-activity-feed.md",
      "palekiwi/palekiwi/station-pr-list/task/local-range-entry.md",
      "palekiwi/palekiwi/station-pr-list/task/worktree-picker.md",
    ],
  },
  {
    name: "github-feedback-tab",
    title: "GitHub feedback tab in opened PR views",
    status: "complete",
    priority: "normal",
    refs: ["palekiwi/palekiwi/review-station/task/pr-view-tabs.md"],
  },
  {
    name: "pr-cache-service",
    title: "PR cache service in the VM for the pi PRs view and station",
    status: "closed",
    priority: "high",
    kind: "build",
    refs: ["palekiwi/palekiwi/nats-prototype"],
  },
]
