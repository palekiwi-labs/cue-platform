# cue hooks

Executables run by cue after store writes (cue with hooks support). cue
discovers hooks in `$CUE_CONFIG_DIR/hooks/all.d/` (every event) and
`$CUE_CONFIG_DIR/hooks/<event>.d/` (one event); the config dir defaults
to `~/.config/cue`.

## nats-publish

Publishes every hook event to NATS, core publish, fire and forget:

    cue.evt.v1.<base64url(context address)>.<event>

The body is the hook payload plus `context`, `type`, `title`,
`origin_session` (the payload's `session_id`, else null), `parent_event_id`,
`root_event_id` and `depth`; artifacts may add `status`, contexts `kind`,
log entries `trace`.
`title` is the log entry title, or the file name on `artifact_create`,
else null; `status` and `kind` come from the frontmatter `metadata`. Lineage is also sent as the headers
`Cue-Root-Event-Id`, `Cue-Parent-Event-Id` (omitted at the root) and
`Cue-Depth`.

`context_update` is enriched as a context, just like `context_create`.
Mutation fields (`mutation_id`, `field`, `old`, `new`) pass through unchanged.
`move` events publish on the old address's context subject with type
`context` for a context move, else the artifact type; `kind`, `old`,
`new` and `rewritten` pass through. Linked sessions follow the move.
Update subjects have no field suffix. The publisher does not infer session
attribution from its own environment.

The actor does come from the environment: when `$CUE_ACTOR` is set (pi
sets `agent` on commands run by the agent's tool calls) and the payload
has no `actor`, the body gains `actor` and, from `$CUE_TOOL_CALL_ID`,
`tool_call_id`. Writes without the variable carry no actor.

Requires `bash`, `jq`, the `nats` CLI and `cue` on PATH (`nats` falls
back to `/run/current-system/sw/bin/nats`; `$CUE_BIN` overrides `cue`).
It finishes in well under the 3 s hook timeout; the publish itself is
capped at 2 s. The server is
`$CUE_NATS_URL`, default `nats://127.0.0.1:4222`. A failed publish exits
non-zero; cue keeps the write and records the stderr tail in
`$XDG_STATE_HOME/cue/hooks.jsonl`.

Install by symlink:

    mkdir -p ~/.config/cue/hooks/all.d
    ln -s "$PWD/hooks/nats-publish" ~/.config/cue/hooks/all.d/10-nats-publish

Watch the traffic:

    nats sub 'cue.evt.v1.>'

Test against a running server (`$CUE_NATS_URL`):

    tests/nats-publish.sh

## store-commit

Runs on `log_entry_add` only. When the store is the top of its own git
repository, it stages and commits the logged context's directory as
`<context address>: <log title>`. Other changes in the store are left
alone; a store that is not a git top level, or a context with nothing to
commit, is skipped. Never pushes. A busy `index.lock` is retried with
backoff. Requires `bash`, `jq` and `git`.

Installed by home-manager as `hooks/log_entry_add.d/20-store-commit`
(`programs.cue-platform.hooks.storeCommit.enable`).

## log compaction

`cue-log-compaction` (nix package, source `src/pi/compaction/hook.ts`)
runs on `log_entry_add`. When the context's live log is above the
compaction threshold, it starts the compaction pipeline as a detached
process and returns at once; the pipeline runs the `compactor` agent
through `cue-supervisor submit` and writes its output to `pipeline.log`
in a run directory under `$XDG_CACHE_HOME/cue/compaction/`. Requires
`cue` on PATH; the package carries `cue-supervisor`.

Installed by home-manager as `hooks/log_entry_add.d/30-log-compaction`
(`programs.cue-platform.hooks.logCompaction.enable`).
