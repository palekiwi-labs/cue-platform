# Open or switch to the tmux session of a cue project.
#
# Without an address, picks one of the unarchived kind: project contexts
# with fzf, marking projects whose session is running. The session is
# named by the project's canonical address and starts in the checkout
# ~/code/<org>/<repo> of the project's scope: station in the first
# window, a coordinator pi session injected with the project in the
# second.

def running-sessions []: nothing -> list<string> {
  let r = (do { ^tmux list-sessions -F '#{session_name}' } | complete)
  if $r.exit_code == 0 { $r.stdout | lines } else { [] }
}

def pick []: nothing -> string {
  let running = (running-sessions)
  let projects = (^cue context list --scope store --filter kind=project | lines)
  if ($projects | is-empty) { error make --unspanned { msg: "no projects in the store" } }
  let rows = ($projects | each {|a|
    let parts = ($a | split row "/")
    {
      slug: ($parts | last)
      scope: ($parts | first 2 | str join "/")
      mark: (if $a in $running { "running" } else { "" })
      address: $a
    }
  })
  let slug_w = ($rows | get slug | str length | math max)
  let scope_w = ($rows | get scope | str length | math max)
  let choice = ($rows
    | each {|r| $"($r.slug | fill -w $slug_w)  ($r.scope | fill -w $scope_w)  ($r.mark)\t($r.address)" }
    | str join "\n"
    | ^fzf --prompt 'project> ' --reverse --delimiter "\t" --with-nth 1
    | complete)
  if $choice.exit_code != 0 { exit 0 }
  $choice.stdout | str trim | split row "\t" | last
}

def enter [address: string] {
  if ($env.TMUX? | is-not-empty) {
    ^tmux switch-client -t $"=($address)"
  } else {
    ^tmux attach-session -t $"=($address)"
  }
}

def main [address?: string] {
  let address = if $address == null { pick } else { $address }

  if ($address | split row "/" | length) != 3 {
    error make --unspanned { msg: $"not a context address: ($address)" }
  }

  if $address in (running-sessions) {
    enter $address
    return
  }

  let scope = ($address | split row "/" | first 2 | str join "/")
  let dir = ($env.HOME | path join "code" $scope)
  if not ($dir | path exists) {
    error make --unspanned { msg: $"no checkout of ($scope) at ($dir)" }
  }

  if (do { ^cue status --context $address } | complete).exit_code != 0 {
    error make --unspanned { msg: $"no such context ($address)" }
  }

  let session = (^tmux new-session -d -P -F '#{session_id}' -s $address -n station -c $dir | str trim)
  let coordinator = (^tmux new-window -d -P -F '#{pane_id}' -t $"($session):" -n coordinator -c $dir | str trim)
  ^tmux send-keys -t $"($session):^" station Enter
  ^tmux send-keys -t $coordinator $"pi '/cue:context:inject ($address)'" Enter
  enter $address
}
