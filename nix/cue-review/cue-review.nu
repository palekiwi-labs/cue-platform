# cue-review: deterministic multi-agent code review driving cue-supervisor.
#
# Spec: palekiwi/palekiwi/cue-review-script/spec/index.md
# Interfaces: palekiwi/palekiwi/cue-review-script/note/concrete-interfaces.md
#
# Targets: pr <N|branch>, branch [<name>], commit <sha>, range <base>..<head>.
# Each target normalizes to resolved (base_sha, head_sha), a context name and
# a window name, then hands off to one engine. Detached (review tmux session)
# is the default; --foreground blocks. The engine always diffs tree-to-tree
# between the two resolved SHAs; merge-base semantics live in the targets
# (pr, branch, and the compat `run` alias), never in the engine.
#
# Exit codes: 0 all artifacts produced (or empty diff), 1 missing artifacts
# or a phase produced none, 2 validation error before any agent ran,
# 130 interrupted (mapped by the packaged bash wrapper, since nu aborts on
# SIGINT before it can report). Progress on stderr, summary on stdout.

const PHASES = [reviewers merge verifiers]
const ENTRY_FIELDS = [name agent prompt model groups]
const MAX_ENTRIES = 4
const MIN_GROUPED_CANDIDATES = 6
const DEFAULT_MANIFEST = "default"

# Manifests are global only: <config>/cue/review/<name>.json, prompts
# referenced relative to it. Project-specific manifests are name-prefixed
# (e.g. spabreaks-default). A value containing "/" or ending in ".json"
# is taken as a path instead of a name.
def manifest-dir [] {
  let xdg = ($env.XDG_CONFIG_HOME? | default "")
  let base = if $xdg == "" { $env.HOME | path join ".config" } else { $xdg }
  $base | path join cue review
}

# Stems of the manifests in manifest-dir, sorted; empty when the dir is missing.
def manifest-names [] {
  try { ls (manifest-dir) | where type == file and name =~ '\.json$' | get name | path parse | get stem | sort } catch { [] }
}

def resolve-manifest [value: string] {
  if ($value | str contains "/") or ($value | str ends-with ".json") {
    return ($value | path expand)
  }
  if ($value !~ '^[a-z0-9][a-z0-9-]*$') { die $"manifest name must match [a-z0-9-]+: ($value)" }
  let p = (manifest-dir | path join $"($value).json")
  if not ($p | path exists) {
    let known = (manifest-names | str join ", ")
    die $"no manifest named '($value)' in (manifest-dir) \(known: ($known)\)"
  }
  $p
}

def log [msg: string] { print -e $"cue-review: ($msg)" }

def die [msg: string, code: int = 2] {
  log $"error: ($msg)"
  exit $code
}

def main [] {
  print -e "usage: cue-review pr <number-or-branch>... [--foreground] [-C <dir>]"
  print -e "       cue-review branch [<name>]... [--base <integration-ref>] [--context <slug>] [--foreground] [-C <dir>]"
  print -e "       cue-review commit <sha>... [--context <slug>] [--foreground] [-C <dir>]"
  print -e "       cue-review range <base>..<head>... [--context <slug>] [--foreground] [-C <dir>]"
  print -e "       cue-review status"
  print -e "       cue-review manifests [--json]"
  print -e "detached (review tmux session) is the default; --foreground blocks"
  exit 2
}

# Resolve a string-or-{file} value relative to the manifest directory.
def resolve-text [value: any, dir: path, what: string] {
  match ($value | describe | str replace -r '<.*' '') {
    "string" => $value
    "record" => {
      if ($value | columns) != [file] { die $"($what): expected a string or { \"file\": ... }" }
      let p = ($dir | path join $value.file)
      if not ($p | path exists) { die $"($what): file not found: ($p)" }
      open --raw $p
    }
    _ => { die $"($what): expected a string or { \"file\": ... }" }
  }
}

# Validate the manifest and return { reviewers: [...], merge: [...], verifiers: [...] }
# with prompts resolved to strings.
def load-manifest [file: path] {
  if not ($file | path exists) { die $"manifest not found: ($file)" }
  let raw = try { open --raw $file | from json } catch { die $"manifest is not valid JSON: ($file)" }
  if ($raw | describe | str starts-with "record") == false { die "manifest: root must be an object" }
  let unknown = ($raw | columns | where {|k| $k not-in $PHASES })
  if ($unknown | is-not-empty) { die $"manifest: unknown keys: ($unknown | str join ', ')" }
  let dir = ($file | path dirname)

  $PHASES | each {|phase|
    let entries = ($raw | get -o $phase | default [])
    if ($entries | describe | str starts-with "list") == false and ($entries | describe | str starts-with "table") == false {
      die $"manifest: ($phase) must be a list"
    }
    let n = ($entries | length)
    if $phase == "reviewers" and $n == 0 { die $"manifest: ($phase) needs at least one entry" }
    if $n > $MAX_ENTRIES { die $"manifest: ($phase) has ($n) entries, max ($MAX_ENTRIES)" }

    let resolved = ($entries | enumerate | each {|it|
      let e = $it.item
      let at = $"($phase)[($it.index)]"
      if ($e | describe | str starts-with "record") == false { die $"manifest: ($at) must be an object" }
      let bad = ($e | columns | where {|k| $k not-in $ENTRY_FIELDS })
      if ($bad | is-not-empty) { die $"manifest: ($at): unknown keys: ($bad | str join ', ')" }
      for k in [name agent prompt] {
        if ($e | get -o $k) == null { die $"manifest: ($at): missing ($k)" }
      }
      if ($e.name !~ '^[a-z0-9-]+$') { die $"manifest: ($at): name must match [a-z0-9-]+" }
      let groups = ($e | get -o groups)
      if $groups != null {
        if $phase != "verifiers" { die $"manifest: ($at): groups is only valid on verifiers" }
        if $n != 1 { die $"manifest: ($at): groups requires exactly one verifiers entry" }
        if ($groups | describe) != "int" or $groups < 2 or $groups > $MAX_ENTRIES {
          die $"manifest: ($at): groups must be an integer from 2 to ($MAX_ENTRIES)"
        }
      }
      {
        groups: $groups
        name: $e.name
        agent: $e.agent
        prompt: (resolve-text $e.prompt $dir $"($at).prompt")
        model: ($e | get -o model)
      }
    })
    let names = ($resolved | get -o name | default [])
    if ($names | uniq | length) != ($names | length) { die $"manifest: ($phase): duplicate names" }
    { phase: $phase, entries: $resolved }
  } | reduce -f {} {|it, acc| $acc | insert $it.phase $it.entries }
}

def repo-of [dir: path] {
  let top = (do { ^git -C $dir rev-parse --show-toplevel } | complete)
  if $top.exit_code != 0 { die $"not a git repository: ($dir)" }
  $top.stdout | str trim
}

def rev-parse [dir: path, ref: string] {
  let r = (do { ^git -C $dir rev-parse --verify --quiet $"($ref)^{commit}" } | complete)
  if $r.exit_code != 0 { die $"cannot resolve ref: ($ref)" }
  $r.stdout | str trim
}

def merge-base-of [repo: path, a: string, b: string] {
  let r = (do { ^git -C $repo merge-base $a $b } | complete)
  if $r.exit_code != 0 {
    die $"no merge-base between ($a) and ($b); are they from unrelated histories?"
  }
  $r.stdout | str trim
}

# The default branch of origin, or the --base override. Never guesses:
# without origin/HEAD and without --base, fail with a hint.
def integration-ref [repo: path, base: any] {
  if $base != null { return $base }
  let r = (do { ^git -C $repo symbolic-ref --quiet refs/remotes/origin/HEAD } | complete)
  if $r.exit_code != 0 {
    die "cannot determine the default branch (origin/HEAD is unset); pass --base <integration-ref>"
  }
  $r.stdout | str trim | str replace -r '^refs/remotes/' ''
}

def slugify [name: string] {
  $name | str lowercase
  | str replace -a '/' '-'
  | str replace -a -r '[^a-z0-9._-]' '-'
  | str trim -c '-'
}

# Create the review context if missing. With strict, an existing context
# must carry exactly the requested parent; otherwise a default parent is
# only applied at creation and an existing context keeps its own parent.
def ensure-context [repo: path, slug: string, title: string, parent: any, strict: bool] {
  let status = (do { ^cue status -C $repo --context $slug --json } | complete)
  if $status.exit_code == 0 {
    # cue has no reparent: refuse a parent the existing context lacks
    # rather than silently ignoring it.
    let current = ($status.stdout | from json | get -o parent)
    if $strict and $parent != null and $parent != $current {
      let under = if $current == null { "no parent" } else { $current }
      die $"context ($slug) exists under ($under), not ($parent); pass --context with another name"
    }
  } else {
    let args = if $parent == null { [] } else { [--parent $parent] }
    let created = (do { ^cue context create $slug --title $title -C $repo ...$args } | complete)
    if $created.exit_code != 0 { die $created.stderr }
    log $"created context ($slug)"
  }
}

# The standing parent for PR review contexts: `pr-reviews`, a coord
# context in the repository's scope, created on first use.
def default-parent [repo: path] {
  let status = (do { ^cue status -C $repo --context pr-reviews --json } | complete)
  if $status.exit_code == 0 { return ($status.stdout | from json | get address) }
  let created = (do { ^cue context create pr-reviews --title "PR reviews" --kind coord -C $repo } | complete)
  if $created.exit_code != 0 { die $created.stderr }
  log "created context pr-reviews"
  let again = (do { ^cue status -C $repo --context pr-reviews --json } | complete)
  if $again.exit_code != 0 { die $again.stderr }
  $again.stdout | from json | get address
}

# Set @<key> window options on a tmux window: the given target, else the
# window running this process (no-op outside tmux). Links a window to its
# review for the picker and `status`.
def tag-window [opts: record, --target: string] {
  let target = ($target | default ($env.TMUX_PANE? | default ""))
  if ($target | is-empty) { return }
  for kv in ($opts | transpose k v) {
    do { ^tmux set -q -w -t $target $"@($kv.k)" $kv.v } | complete | ignore
  }
}

# Is a review window for this context still running?
def running-for [context: string] {
  if ((do { ^tmux has-session -t =review } | complete).exit_code != 0) { return false }
  let rows = (^tmux list-windows -t =review: -F "#{@review_context}\t#{@review_state}" | split row "\n")
  $rows | any {|l|
    let p = ($l | split column "\t" c s | first)
    $p.c == $context and $p.s == "running"
  }
}

def input-block [ctx: record, phase: string, name: string, inputs: list<string>, file: string] {
  let input_lines = if ($inputs | is-empty) { ["inputs: []"] } else {
    ["inputs:"] ++ ($inputs | each {|p| $"  - ($p)" })
  }
  [
    "<review-run>"
    $"phase: ($phase)"
    $"name: ($name)"
    $"context: ($ctx.slug)"
    $"run_id: ($ctx.run_id)"
    $"base: ($ctx.base)"
    $"head: ($ctx.head)"
    $"diff_command: ($ctx.diff_command)"
    $"store: ($ctx.store)"
    $"run_record: ($ctx.address)/review/runs/($ctx.run_id)/run.json"
    ...$input_lines
    "output:"
    "  tool: cue-review"
    $"  context: ($ctx.slug)"
    $"  filename: runs/($ctx.run_id)/($file).json"
    "</review-run>"
  ] | str join "\n"
}

def artifact-address [ctx: record, file: string] {
  $"($ctx.address)/review/runs/($ctx.run_id)/($file).json"
}

# Output stem of an entry: its own `file` when the engine set one, else
# <phase>-<name>.
def entry-file [phase: string, e: record] {
  $e | get -o file | default $"($phase)-($e.name)"
}

def supervisor-runs-dir [] {
  let root = ($env.CUE_SUPERVISOR_STATE? | default ($env.HOME | path join .local state cue-supervisor))
  $root | path join runs
}

def read-json [path: path] {
  try { open --raw $path | from json } catch { null }
}

# One supervisor run as a receipt: run id, resolved agent and model, outcome,
# usage and timing. Response text stays in the run directory. `model` is the
# resolved configuration; observed models come from events.
def supervisor-receipt [batch_id: any, state: any] {
  if not ($state | describe | str starts-with "record") { return null }
  let run_path = (supervisor-runs-dir | path join ($state | get -o runId | default ""))
  let resolved = (read-json ($run_path | path join run.json) | get -o resolved)
  let started = (read-json ($run_path | path join started.json) | get -o startedAt)
  let finished = (read-json ($run_path | path join outcome.json) | get -o finalizedAt)
  let result = ($state | get -o result)
  let usage = ($result | get -o usage)
  {
    run_id: $state.runId
    batch_id: $batch_id
    state: ($state | get -o state)
    agent: ($resolved | get -o agent.name)
    model_alias: ($resolved | get -o model.alias)
    model: ($resolved | get -o model.id)
    system_prompt_sha256: ($resolved | get -o agent.systemPromptSha256)
    outcome: ($result | get -o outcome | default "unknown")
    partial: ($result | get -o partial)
    error: ($result | get -o error)
    turns: ($result | get -o turns)
    usage: $usage
    cost_usd: ($usage | get -o cost)
    duration_ms: (if $started != null and $finished != null { [0 ($finished - $started)] | math max } else { null })
    cleanup: ($state | get -o cleanup)
    run_path: $run_path
  }
}

# Observe requests, not successful reads or comprehension. Never retain raw
# arguments, command strings, search patterns or response text in the summary.
def observed-activity [run: any] {
  let run_path = ($run | get -o run_path)
  if $run_path == null { return { status: "unavailable", models: [], requests: [] } }
  let path = ($run_path | path join events.jsonl)
  let lines = try { open --raw $path | lines | first 10001 } catch {
    return { status: "unavailable", models: [], requests: [] }
  }
  mut models = []
  mut requests = []
  mut requests_limited = false
  mut malformed = 0
  for line in ($lines | first 10000) {
    let event = try { $line | from json } catch { null }
    if not ($event | describe | str starts-with "record") {
      $malformed = $malformed + 1
      continue
    }
    if $event.type? == "message_end" and (try { $event.message.role? } catch { null }) == "assistant" {
      let model = $event.message.model?
      if $model != null {
        $models = ($models | append { provider: $event.message.provider?, model: $model } | uniq)
      }
    }
    if $event.type? == "tool_execution_start" {
      let tool = $event.toolName?
      if $tool in [read grep find ls] {
        let path = try { $event.args.path? } catch { null }
        if ($path | describe) == "string" {
          let request = { tool: $tool, path: $path }
          if $request not-in $requests {
            if ($requests | length) < 500 {
              $requests = ($requests | append $request)
            } else { $requests_limited = true }
          }
        }
      }
    }
  }
  {
    status: "available"
    models: $models
    requests: $requests
    malformed_lines: $malformed
    events_limited: (($lines | length) > 10000)
    requests_limited: $requests_limited
    stream_truncated: ($run | get -o events_truncated)
  }
}

# Only this runner-owned summary is mutable. Agent artifacts remain write-once.
# Rename from the same directory so readers never observe partially written JSON.
def save-run-record [path: path, record: record] {
  let tmp = (^mktemp $"($path).XXXXXX" | str trim)
  try {
    $record | to json | save -f $tmp
    mv -f $tmp $path
  } catch {|err|
    rm -f $tmp
    error make { msg: $"cannot persist run summary: ($err.msg)" }
  }
}

# Run one phase as one supervisor batch, returning artifacts and durable entry data.
def run-phase [ctx: record, phase: string, entries: list, inputs: list<string>] {
  let tasks = ($entries | each {|e|
    let ins = ($e | get -o inputs | default $inputs)
    let block = (input-block $ctx $phase $e.name $ins (entry-file $phase $e))
    let prompt = $"($e.prompt | str trim --right)\n\n($block)\n"
    let run = {
      cwd: $ctx.repo
      context: $ctx.address
      prompt: $prompt
      agent: $e.agent
      worktree: { base: $ctx.head }
    }
    if $e.model == null { $run } else { $run | insert model $e.model }
  })
  let spec = {
    label: (batch-label $ctx $phase)
    job: $"review-($ctx.run_id)"
    runs: $tasks
  }
  let spec_file = (mktemp -t cue-review-spec.XXXXXX.json)
  let receipt_file = (mktemp -t cue-review-receipt.XXXXXX.json)
  $spec | to json | save -f $spec_file

  log $"phase ($phase): starting ($entries | length) agent\(s\): ($entries | get name | str join ', ')"
  let start = (date now)
  # stdout (receipt) to a file; cue-supervisor stderr passes through.
  let code = try {
    ^cue-supervisor submit $spec_file o> $receipt_file
    0
  } catch {|err| $env.LAST_EXIT_CODE? | default 1 }
  rm -f $spec_file

  let parsed = try { open --raw $receipt_file | from json } catch { null }
  let receipt = if ($parsed | describe | str starts-with "record") {
    let runs = ($parsed | get -o runs)
    if ($runs | describe | str starts-with "list") or ($runs | describe | str starts-with "table") {
      $parsed
    } else { null }
  } else { null }
  rm -f $receipt_file
  if $receipt == null {
    log $"phase ($phase): no readable supervisor receipt \(exit ($code)\)"
    # Missing receipts are not evidence of interruption. Still preserve any
    # artifacts produced before the supervisor failed.
  }

  let batch_id = ($receipt | get -o batchId)
  let runs = ($receipt | get -o runs | default [])
  let results = ($entries | enumerate | each {|it|
    let run = (supervisor-receipt $batch_id ($runs | get -o $it.index))
    let path = (artifact-address $ctx (entry-file $phase $it.item))
    let ok = ([$ctx.store $path] | path join | path exists)
    let outcome = ($run | get -o outcome | default "unknown")
    let secs = (($run | get -o duration_ms | default 0) / 1000 | math round)
    let cost = ($run | get -o cost_usd | default 0 | math round -p 3)
    let status = if $ok { "ok" } else { "MISSING artifact" }
    mut line = $"  ($phase)-($it.item.name): ($outcome), ($secs)s, $($cost), ($status)"
    let err = ($run | get -o error)
    if (not $ok) and $err != null { $line = $"($line) -- ($err)" }
    log $line
    let cleanup = ($run | get -o cleanup)
    if ($cleanup | describe | str starts-with "record") and ($cleanup | get -o status) == "failed" {
      log $"  cleanup: ($cleanup | get -o error | default 'failed')"
    }
    {
      ok: $ok, path: $path, outcome: $outcome
      entry: {
        name: $it.item.name
        agent: $it.item.agent
        requested_model: $it.item.model
        inputs: ($it.item | get -o inputs | default $inputs)
        artifact: $path
        artifact_present: $ok
        receipt_status: (if $run == null { "missing" } else { "available" })
        receipt: $run
        observed: (observed-activity $run)
      }
    }
  })
  let produced = ($results | where ok | get path)
  let interrupted = ($results | any {|r| $r.outcome == "cancelled" })
  let elapsed = ((date now) - $start | format duration sec | str replace -r '\.\d+' '')
  log $"phase ($phase): ($produced | length)/($entries | length) artifacts in ($elapsed)"
  {
    produced: $produced
    missing: (($entries | length) - ($produced | length))
    interrupted: ($interrupted or $code == 130)
    receipt_missing: ($results | any {|r| $r.entry.receipt_status == "missing" })
    provenance: {
      phase: $phase
      state: "finished"
      supervisor_exit_code: $code
      batch_id: $batch_id
      label: ($receipt | get -o label)
      job: ($receipt | get -o job)
      entries: ($results | get entry)
    }
  }
}

# Batch labels are printable ASCII up to 200 characters.
def batch-label [ctx: record, phase: string] {
  $"($phase): ($ctx.label)" | str replace -a " \u{b7} " " / " | str replace -a -r '[^\x20-\x7e]' "?" | str substring 0..199
}

def is-list [v: any] {
  let d = ($v | describe)
  ($d | str starts-with "list") or ($d | str starts-with "table")
}

def read-artifact [ctx: record, address: string] {
  try { open --raw ([$ctx.store $address] | path join) | from json } catch { null }
}

# Write a review artifact into this run's directory; returns its address.
def save-artifact [ctx: record, file: string, doc: record] {
  let tmp = (mktemp -t cue-review-artifact.XXXXXX.json)
  $doc | to json | save -f $tmp
  let r = (do { ^cue add -C $ctx.repo --type review --context $ctx.slug --file $tmp $"runs/($ctx.run_id)/($file).json" } | complete)
  rm -f $tmp
  if $r.exit_code != 0 {
    log $"cannot save ($file): ($r.stderr | str trim)"
    return null
  }
  artifact-address $ctx $file
}

# Split candidates into n groups by their merger-assigned `group`;
# candidates without a valid group go, one by one, to the smallest group.
def partition-candidates [candidates: list, n: int] {
  let valid = {|c|
    let g = ($c | get -o group)
    ($g | describe) == "int" and $g >= 1 and $g <= $n
  }
  mut groups = (1..$n | each {|g| $candidates | where {|c| (do $valid $c) and $c.group == $g } })
  for c in ($candidates | where {|c| not (do $valid $c) }) {
    let smallest = ($groups | enumerate | sort-by {|it| $it.item | length } | first | get index)
    $groups = ($groups | enumerate | each {|it|
      if $it.index == $smallest { $it.item | append $c } else { $it.item }
    })
  }
  $groups
}

def uncovered-finding [c: record, reason: string] {
  {
    id: null
    candidate_id: ($c | get -o id)
    source_ids: ($c | get -o source_ids | default [])
    title: ($c | get -o title)
    category: ($c | get -o category)
    severity: ($c | get -o severity)
    confidence: ($c | get -o confidence)
    status: "open"
    file: ($c | get -o file)
    line_start: ($c | get -o line_start)
    line_end: ($c | get -o line_end)
    snippet: ($c | get -o snippet)
    message: ($c | get -o message)
    suggested_fix: ($c | get -o suggested_fix)
    verification: { verdict: "unconfirmable", reasoning: $"Not verified: ($reason)." }
    dismiss_reason: null
  }
}

# Join per-group verifier reports into one report in the verifier schema.
# Findings keep group order and are renumbered; the summary is recomputed
# from them; every candidate the reports do not cover is added as
# unconfirmable so it is never silently dropped.
def collate-verifiers [ctx: record, parts: list, total: int] {
  mut findings = []
  mut unreadable = []
  mut uncovered = []
  for p in $parts {
    let doc = (read-artifact $ctx $p.part)
    let ok = ($doc | describe | str starts-with "record")
    let fs = if $ok and (is-list ($doc | get -o findings)) { $doc.findings } else { [] }
    if $ok {
      let u = ($doc | get -o analysis | default {} | get -o unreadable_inputs | default [])
      if (is-list $u) { $unreadable = ($unreadable ++ $u) }
    }
    $findings = ($findings ++ $fs)
    let covered = ($fs | each {|f| $f | get -o candidate_id } | compact)
    let reason = if $ok {
      $"verifier `($p.name)` returned no finding for this candidate"
    } else {
      $"verifier `($p.name)` produced no report"
    }
    for c in $p.candidates {
      if ($c | get -o id) not-in $covered {
        $findings = ($findings | append (uncovered-finding $c $reason))
        $uncovered = ($uncovered | append ($c | get -o id))
      }
    }
  }
  let findings = ($findings | enumerate | each {|it| $it.item | upsert id $"finding-($it.index + 1)" })
  let verdict = {|v| $findings | where {|f| ($f | get -o verification | default {} | get -o verdict) == $v } | length }
  let open = ($findings | where {|f| ($f | get -o status) == "open" })
  let sev = {|s| $open | where {|f| ($f | get -o severity) == $s } | length }
  {
    doc: {
      analysis: { unreadable_inputs: ($unreadable | uniq) }
      summary: {
        total_candidates: $total
        verified: (do $verdict verified)
        refuted: (do $verdict refuted)
        unconfirmable: (do $verdict unconfirmable)
        by_severity: {
          critical: (do $sev critical), high: (do $sev high)
          medium: (do $sev medium), low: (do $sev low)
        }
      }
      findings: $findings
    }
    uncovered: $uncovered
  }
}

# The verifiers phase. A single entry with `groups` fans out: the merge
# candidates are split by group, one verifier runs per group in one batch,
# and the partial reports are collated into verifiers-<name>.json. Any
# other shape, or too few candidates, runs the phase as written.
def run-verifiers [ctx: record, entries: list, inputs: list<string>] {
  let e = ($entries | first)
  let n = ($e | get -o groups)
  if $n == null { return (run-phase $ctx verifiers $entries $inputs) }
  let merges = ($inputs | where {|a| ($a | path basename) =~ '^merge-.+\.json$' })
  if ($merges | length) != 1 {
    log "verifiers: grouping needs exactly one merge artifact; running ungrouped"
    return (run-phase $ctx verifiers $entries $inputs)
  }
  let merge_addr = ($merges | first)
  let merge = (read-artifact $ctx $merge_addr)
  let candidates = ($merge | get -o candidates)
  if not (is-list $candidates) {
    log "verifiers: merge artifact has no candidates list; running ungrouped"
    return (run-phase $ctx verifiers $entries $inputs)
  }
  if ($candidates | length) < $MIN_GROUPED_CANDIDATES {
    log $"verifiers: ($candidates | length) candidates, below ($MIN_GROUPED_CANDIDATES); running ungrouped"
    return (run-phase $ctx verifiers $entries $inputs)
  }
  let groups = (partition-candidates $candidates $n | where {|g| $g | is-not-empty })
  if ($groups | length) < 2 {
    log "verifiers: candidates fall in one group; running ungrouped"
    return (run-phase $ctx verifiers $entries $inputs)
  }

  let others = ($inputs | where {|a| $a != $merge_addr })
  mut parts = []
  for g in ($groups | enumerate) {
    let i = $g.index + 1
    let doc = ($merge | upsert candidates $g.item | upsert group { index: $i, of: ($groups | length), source: $merge_addr })
    let addr = (save-artifact $ctx $"verify-group-($i)" $doc)
    if $addr == null {
      log "verifiers: cannot write group work lists; running ungrouped"
      return (run-phase $ctx verifiers $entries $inputs)
    }
    $parts = ($parts | append {
      name: $"($e.name)-($i)"
      group: $addr
      file: $"verify-part-($e.name)-($i)"
      candidates: $g.item
    })
  }
  let tasks = ($parts | each {|p|
    $e | reject groups | merge { name: $p.name, file: $p.file, inputs: ($others | append $p.group) }
  })
  log $"verifiers: ($candidates | length) candidates in groups of ($parts | each {|p| $p.candidates | length } | str join '/')"
  let r = (run-phase $ctx verifiers $tasks $inputs)
  if $r.interrupted or ($r.produced | is-empty) { return $r }

  let parts = ($parts | each {|p| $p | insert part (artifact-address $ctx $p.file) })
  let c = (collate-verifiers $ctx $parts ($candidates | length))
  let final = (save-artifact $ctx $"verifiers-($e.name)" $c.doc)
  if ($c.uncovered | is-not-empty) {
    log $"verifiers: ($c.uncovered | length) candidate\(s\) not verified, recorded as unconfirmable: ($c.uncovered | str join ', ')"
  }
  let grouping = {
    merge: $merge_addr
    collated: $final
    uncovered: $c.uncovered
    groups: ($parts | each {|p| {
      name: $p.name, work_list: $p.group, report: $p.part
      candidates: ($p.candidates | each {|x| $x | get -o id })
    } })
  }
  {
    produced: (if $final == null { [] } else { [$final] })
    missing: ($r.missing + (if $final == null { 1 } else { 0 }))
    interrupted: false
    receipt_missing: $r.receipt_missing
    incomplete: ($c.uncovered | is-not-empty)
    provenance: ($r.provenance | insert grouping $grouping)
  }
}

# The engine. base and head are resolved SHAs; the diff is exactly
# tree-to-tree between them. target (optional) records lineage for run.json.
def run-review [
  manifest: path, context: string, base_sha: string, head_sha: string,
  dir: path, target: record = { kind: run }
] {
  let repo = (repo-of $dir)

  let status = (do { ^cue status -C $repo --context $context --json } | complete)
  if $status.exit_code != 0 { die $"context not found in this repository's scope: ($context)" }
  let st = ($status.stdout | from json)

  let m = (load-manifest ($manifest | path expand))

  let diff = (do { ^git -C $repo diff $base_sha $head_sha } | complete)
  if $diff.exit_code != 0 { die $"git diff failed: ($diff.stderr | str trim)" }
  if ($diff.stdout | str trim | is-empty) {
    log $"nothing to review: ($base_sha | str substring 0..9)..($head_sha | str substring 0..9) is empty"
    return 0
  }
  let dirty = (^git -C $repo status --porcelain | str trim)
  if ($dirty | is-not-empty) {
    log "warning: working tree is dirty; uncommitted changes are not reviewed"
  }

  let run_id = (date now | format date "%s")
  if ([$st.store $st.address review runs $run_id] | path join | path exists) {
    die $"run ($run_id) already exists in ($st.address); retry in a second"
  }
  for side in [[base $base_sha] [head $head_sha]] {
    let pinned = (do { ^git -C $repo update-ref $"refs/review/runs/($run_id)/($side.0)" $side.1 } | complete)
    if $pinned.exit_code != 0 { die $"pinning ($side.0) failed: ($pinned.stderr | str trim)" }
  }
  let diff_command = $"git diff --no-ext-diff ($base_sha) ($head_sha)"

  # Lineage record: what was fired, what it resolved to. Never trust older
  # runs' findings just because the context matches.
  let record_file = (mktemp -t cue-review-run.XXXXXX.json)
  mut record = {
    schema_version: 1
    state: "running"
    manifest: { name: ($manifest | path parse | get stem), path: ($manifest | path expand) }
    phases: ($PHASES | each {|phase|
      { phase: $phase, state: "pending", entries: [] }
    })
    target: (target-record $target)
    base: $base_sha
    head: $head_sha
    context: $st.address
    run_id: $run_id
    diff_command: $diff_command
  }
  $record | to json | save -f $record_file
  let rec = (do { ^cue add -C $repo --type review --context $context --file $record_file $"runs/($run_id)/run.json" } | complete)
  rm -f $record_file
  if $rec.exit_code != 0 { die $"run record failed: ($rec.stderr | str trim)" 1 }
  let record_path = ([$st.store $st.address review runs $run_id run.json] | path join)

  let ctx = {
    slug: $context
    address: $st.address
    store: $st.store
    repo: $repo
    run_id: $run_id
    base: $base_sha
    head: $head_sha
    diff_command: $diff_command
    manifest_name: ($manifest | path parse | get stem)
    # What the monitor shows for this run's job: target, context, manifest.
    label: ([
      ($target.subject? | default $"($base_sha | str substring 0..6)..($head_sha | str substring 0..6)")
      $context
      ($manifest | path parse | get stem)
    ] | str join " \u{b7} ")
  }
  tag-window { review_context: $context, review_run: $run_id }
  log $"run ($run_id): ($base_sha | str substring 0..9)..($head_sha | str substring 0..9) in ($st.address)"

  mut inputs = []
  mut summary = []
  mut missing = 0
  mut receipt_missing = false
  mut uncovered = false
  for phase in $PHASES {
    let entries = ($m | get $phase)
    if ($entries | is-empty) {
      $record.phases = ($record.phases | each {|p|
        if $p.phase == $phase { $p | update state "skipped" } else { $p }
      })
      continue
    }
    let r = if $phase == "verifiers" {
      run-verifiers $ctx $entries $inputs
    } else {
      run-phase $ctx $phase $entries $inputs
    }
    $receipt_missing = ($receipt_missing or $r.receipt_missing)
    $uncovered = ($uncovered or ($r | get -o incomplete | default false))
    $record.phases = ($record.phases | each {|p|
      if $p.phase == $phase { $r.provenance } else { $p }
    })
    $record.state = (if $r.interrupted { "aborted" } else if ($r.produced | is-empty) { "failed" } else { "running" })
    if $record.state != "running" {
      $record.phases = ($record.phases | each {|p|
        if $p.state == "pending" { $p | update state "skipped" } else { $p }
      })
    }
    save-run-record $record_path $record
    $summary = ($summary | append { phase: $phase, produced: $r.produced })
    $missing = $missing + $r.missing
    if $r.interrupted {
      log $"interrupted during ($phase); not starting further phases"
      print-summary $ctx $summary
      return 130
    }
    if ($r.produced | is-empty) {
      log $"phase ($phase) produced no artifacts; stopping"
      print-summary $ctx $summary
      return 1
    }
    $inputs = ($inputs ++ $r.produced)
  }

  let incomplete = ($missing > 0 or $receipt_missing or $uncovered)
  $record.state = (if $incomplete { "incomplete" } else { "completed" })
  save-run-record $record_path $record
  print-summary $ctx $summary
  return (if $incomplete { 1 } else { 0 })
}

# The lineage a run records: what was asked for, not how it was dispatched.
def target-record [t: record] {
  $t | select -o kind subject refs pr | compact-record
}

def compact-record [] {
  let r = $in
  $r | columns | reduce -f {} {|k, acc| if ($r | get $k) == null { $acc } else { $acc | insert $k ($r | get $k) } }
}

# Single-quote a string for sh.
def sh-quote [s: string] {
  $"'($s | str replace -a "'" "'\\''")'"
}

# Take a fully normalized target and either run it here (--foreground) or
# fire a review tmux window. Detached success means accepted, not reviewed.
# t: { kind, base_sha, head_sha, refs, context, title, window, pr? }
def dispatch [repo: path, manifest: path, t: record, --foreground, --force] {
  ensure-context $repo $t.context $t.title $t.parent ($t | get -o strict_parent | default false)
  if $foreground {
    exit (run-review $manifest $t.context $t.base_sha $t.head_sha $repo $t)
  }
  if not $force and (running-for $t.context) {
    die $"a review window for ($t.context) is already running; pass --force to fire anyway"
  }
  if ((do { ^tmux has-session -t =review } | complete).exit_code != 0) {
    ^tmux new-session -d -s review
  }
  let target = (sh-quote (target-record $t | to json -r))
  let cmd = $"cue-review run --manifest ($manifest) --context ($t.context) --base ($t.base_sha) --head ($t.head_sha) --target ($target) -C ($repo); exec bash"
  let win = (^tmux new-window -t =review: -n $t.window -P -F '#{window_id}' $cmd | str trim)
  mut tags = {
    review_target: $t.kind
    review_context: $t.context
    review_title: $t.title
    review_base: ($t.base_sha | str substring 0..9)
    review_head: ($t.head_sha | str substring 0..9)
  }
  if $t.pr? != null { $tags = ($tags | insert review_pr $t.pr) }
  tag-window --target $win $tags
  print $"fired review window: ($t.window) \(($t.context)\) [($t.refs)] run ($win)"
}

def check-single-context [context: any, n: int] {
  if $context != null and $n > 1 {
    die "--context names one context; give it with a single target only"
  }
}

def resolve-parent [parent: any, n: int, repo: path] {
  if $parent == null { return null }
  if $n > 1 { die "--parent requires a single target" }
  let status = (do { ^cue status -C $repo --context $parent --json } | complete)
  if $status.exit_code != 0 { die $status.stderr }
  $status.stdout | from json | get address
}

# Review GitHub PRs by number or branch. gh resolves the PR; refs are
# resolved to SHAs here, before anything detaches.
def "main pr" [
  ...prs: string     # PR numbers or branch names
  --manifest: string = $DEFAULT_MANIFEST  # Manifest name (or path)
  --context: string  # Rejected: PR reviews always use review-pr-<number>
  --parent: string   # Parent canonical context address for a new context; single target only
  --foreground       # Run in this shell instead of the review tmux session
  --force            # Fire even if a window for the context is already running
  -C: path           # Repository directory (default: current)
] {
  if ($prs | is-empty) { die "give at least one PR number or branch" }
  if $context != null { die "--context is not accepted for pr targets; PR reviews always use review-pr-<number>" }
  let resolved_parent = (resolve-parent $parent ($prs | length) ($C | default $env.PWD | path expand))
  let manifest = (resolve-manifest $manifest)
  let repo = (repo-of ($C | default $env.PWD | path expand))

  mut rc = 0
  for pr in $prs {
    # gh -R wants OWNER/REPO, not a path: run gh from the checkout instead.
    let view = (do { cd $repo; ^gh pr view $pr --json number,headRefName,baseRefName,title } | complete)
    if $view.exit_code != 0 {
      log $"pr ($pr): gh pr view failed: ($view.stderr | str trim)"
      $rc = 1
      continue
    }
    let info = ($view.stdout | from json)
    # Fetch the base too: a stale origin/<base> yields an older merge-base,
    # and the diff then includes commits already on the base branch.
    let fetch = (do { ^git -C $repo fetch origin $info.headRefName $info.baseRefName } | complete)
    if $fetch.exit_code != 0 { log $"pr ($pr): fetch failed: ($fetch.stderr | str trim)"; $rc = 1; continue }
    let head_sha = (rev-parse $repo $"origin/($info.headRefName)")
    let base_sha = (merge-base-of $repo $"origin/($info.baseRefName)" $head_sha)
    dispatch $repo $manifest {
      kind: pr
      parent: (if $resolved_parent != null { $resolved_parent } else { default-parent $repo })
      strict_parent: ($resolved_parent != null)
      pr: $pr
      subject: $"PR #($info.number)"
      base_sha: $base_sha
      head_sha: $head_sha
      refs: $"($info.baseRefName)..($info.headRefName)"
      context: $"review-pr-($info.number)"
      title: $"Review: ($info.title)"
      window: $"pr-($pr)"
    } --foreground=$foreground --force=$force
  }
  exit $rc
}

# Review a local branch (default: the current branch) before any PR exists.
# Base is the merge-base with the integration ref (--base or origin/HEAD).
def "main branch" [
  ...names: string    # Branch names; default: the current branch
  --base: string      # Integration ref for the merge-base (default: origin/HEAD)
  --manifest: string = $DEFAULT_MANIFEST
  --context: string   # Context slug; default review-<branch-slug>. Single target only
  --parent: string    # Parent canonical context address for a new context; single target only
  --foreground        # Run in this shell instead of the review tmux session
  --force             # Fire even if a window for the context is already running
  -C: path            # Repository directory (default: current)
] {
  let branches = if ($names | is-empty) {
    let cur = (do { ^git -C ($C | default $env.PWD | path expand) rev-parse --abbrev-ref HEAD } | complete)
    if $cur.exit_code != 0 { die $"cannot determine current branch: ($cur.stderr | str trim)" }
    [($cur.stdout | str trim)]
  } else { $names }
  check-single-context $context ($branches | length)
  let resolved_parent = (resolve-parent $parent ($branches | length) ($C | default $env.PWD | path expand))
  let manifest = (resolve-manifest $manifest)
  let repo = (repo-of ($C | default $env.PWD | path expand))
  let integ = (integration-ref $repo $base)
  # A stale origin/<base> yields an older merge-base and an oversized diff.
  # Only origin refs are fetched; a local --base is used as given.
  if ($integ | str starts-with 'origin/') {
    let f = (do { ^git -C $repo fetch origin ($integ | str replace 'origin/' '') } | complete)
    if $f.exit_code != 0 { log $"warning: fetch of ($integ) failed, using local ref: ($f.stderr | str trim)" }
  }

  for name in $branches {
    let head_sha = (rev-parse $repo $name)
    let base_sha = (merge-base-of $repo $integ $head_sha)
    let tail = ($name | split row '/' | last | str substring 0..15)
    dispatch $repo $manifest {
      kind: branch
      subject: $"branch ($name)"
      parent: $resolved_parent
      base_sha: $base_sha
      head_sha: $head_sha
      refs: $"($integ)..($name)"
      context: ($context | default $"review-(slugify $name)")
      title: $"Review branch ($name)"
      window: $"b-($tail)"
    } --foreground=$foreground --force=$force
  }
}

# The branch a commit belongs to: a local branch containing it (the current
# branch wins ties), else a remote-tracking one. Reviews of commits and
# ranges file into that branch's context so a body of work keeps one
# context instead of fragmenting per-revision ones.
def branch-of [repo: path, sha: string] {
  let local = (do { ^git -C $repo branch --format '%(refname:short) %(HEAD)' --contains $sha } | complete
    | get stdout | lines | each {|l| ($l | parse '{name} {head}' | first) })
  let cur = ($local | where {|b| $b.head == '*' } | get -o name | default [] | first)
  if $cur != null { return $cur }
  let first_local = ($local | get -o name | default [] | first)
  if $first_local != null { return $first_local }
  let remote = (do { ^git -C $repo branch -r --format '%(refname:short)' --contains $sha } | complete
    | get stdout | lines | where {|l| $l != 'origin/HEAD' } | each {|l| $l | str replace -r '^origin/' '' } | first)
  $remote
}

# Review a single commit. Base is its first parent; merge commits review
# against their first parent, root commits are rejected.
def "main commit" [
  ...shas: string     # Commits (SHAs or anything rev-parse resolves)
  --manifest: string = $DEFAULT_MANIFEST
  --context: string   # Context slug; default review-<branch-slug> of the branch containing the commit. Single target only
  --parent: string    # Parent canonical context address for a new context; single target only
  --foreground        # Run in this shell instead of the review tmux session
  --force             # Fire even if a window for the context is already running
  -C: path            # Repository directory (default: current)
] {
  if ($shas | is-empty) { die "give at least one commit" }
  check-single-context $context ($shas | length)
  let resolved_parent = (resolve-parent $parent ($shas | length) ($C | default $env.PWD | path expand))
  let manifest = (resolve-manifest $manifest)
  let repo = (repo-of ($C | default $env.PWD | path expand))

  for sha in $shas {
    let head_sha = (rev-parse $repo $sha)
    let first_parent = (do { ^git -C $repo rev-parse --verify --quiet $"($head_sha)^" } | complete)
    if $first_parent.exit_code != 0 { die $"commit ($sha | str substring 0..9) has no parent (root commit?); use range <empty-tree>..<sha> instead" }
    let base_sha = ($first_parent.stdout | str trim)
    let s10 = ($head_sha | str substring 0..9)
    let br = (branch-of $repo $head_sha)
    if $br == null { die "commit ($s10) is on no branch; pass --context to name one" }
    dispatch $repo $manifest {
      kind: commit
      subject: $"commit ($s10)"
      parent: $resolved_parent
      base_sha: $base_sha
      head_sha: $head_sha
      refs: $"($base_sha | str substring 0..9)..($s10)"
      context: ($context | default $"review-(slugify $br)")
      title: $"Review commit ($s10)"
      window: $"c-($head_sha | str substring 0..6)"
    } --foreground=$foreground --force=$force
  }
}

# Review an explicit commit range, tree-to-tree: exactly what you typed,
# no merge-base substitution. Two-dot syntax only.
def "main range" [
  ...ranges: string   # Ranges as <base>..<head>
  --manifest: string = $DEFAULT_MANIFEST
  --context: string   # Context slug; default review-<branch-slug> of the branch containing the head. Single target only
  --parent: string    # Parent canonical context address for a new context; single target only
  --foreground        # Run in this shell instead of the review tmux session
  --force             # Fire even if a window for the context is already running
  -C: path            # Repository directory (default: current)
] {
  if ($ranges | is-empty) { die "give at least one range as <base>..<head>" }
  check-single-context $context ($ranges | length)
  let resolved_parent = (resolve-parent $parent ($ranges | length) ($C | default $env.PWD | path expand))
  let manifest = (resolve-manifest $manifest)
  let repo = (repo-of ($C | default $env.PWD | path expand))

  for r in $ranges {
    if $r =~ '\.\.\.' { die $"range ($r): three-dot syntax is not supported; this diff is exact, use ($r | str replace '...' '..')" }
    let parts = ($r | split row '..')
    if ($parts | length) != 2 or ($parts | any {|p| $p | is-empty}) {
      die $"range ($r): expected <base>..<head>"
    }
    let base_sha = (rev-parse $repo $parts.0)
    let head_sha = (rev-parse $repo $parts.1)
    let b10 = ($base_sha | str substring 0..9)
    let h10 = ($head_sha | str substring 0..9)
    let br = (branch-of $repo $head_sha)
    if $br == null { die "head ($h10) is on no branch; pass --context to name one" }
    dispatch $repo $manifest {
      kind: range
      subject: $"range ($b10)..($h10)"
      parent: $resolved_parent
      base_sha: $base_sha
      head_sha: $head_sha
      refs: $"($b10)..($h10)"
      context: ($context | default $"review-(slugify $br)")
      title: $"Review range ($b10)..($h10)"
      window: $"r-($head_sha | str substring 0..6)"
    } --foreground=$foreground --force=$force
  }
}

# Compat alias: blocking engine call with merge-base semantics, matching the
# historical three-dot behaviour. Prefer the target subcommands.
def "main run" [
  --manifest: string  # Manifest name (or path)
  --context: string  # Existing cue context slug in the repo's scope
  --base: string     # Base ref; the diff is merge-base(<base>,<head>)..<head>
  --head: string = "HEAD"  # Head ref to review
  --target: string   # Target lineage as JSON (set by the target subcommands)
  -C: path           # Repository directory (default: current)
] {
  if $manifest == null { die "--manifest is required" }
  if $context == null { die "--context is required" }
  if $base == null { die "--base is required" }
  let repo = (repo-of ($C | default $env.PWD | path expand))
  let head_sha = (rev-parse $repo $head)
  let base_sha = (merge-base-of $repo $base $head_sha)
  let t = if $target == null { { kind: run } } else {
    try { $target | from json } catch { die $"--target is not JSON: ($target)" }
  }
  exit (run-review (resolve-manifest $manifest) $context $base_sha $head_sha $repo $t)
}

# State of review windows in the review tmux session.
def "main status" [] {
  if ((do { ^tmux has-session -t =review } | complete).exit_code != 0) {
    log "no review session"
    return
  }
  ^tmux list-windows -t =review: -F "#{@review_state}#{?@review_state,,pending}\t#{window_name}\t#{@review_target}\t#{@review_context}\t#{@review_run}\t#{@review_title}"
  | lines | each {|l| $l | split column "\t" state name target context run title } | flatten
}

# List the manifest names available to --manifest (global dir only).
def "main manifests" [
  --json  # Print a JSON array of {name, path}
] {
  let dir = (manifest-dir)
  let rows = (manifest-names | each {|n| {name: $n, path: ($dir | path join $"($n).json")} })
  if $json { $rows | to json } else { $rows | get name | str join "\n" }
}

def print-summary [ctx: record, summary: list] {
  print $"run_id: ($ctx.run_id)"
  print $"diff: ($ctx.diff_command)"
  for s in $summary {
    print $"($s.phase):"
    for p in $s.produced {
      print $"  ($p)"
    }
  }
}
