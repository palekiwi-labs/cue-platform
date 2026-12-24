# Open or switch to the tmux session of a cue project.
#
# Usage: cue-project-session [<project address>]
# Without an address, picks one of the unarchived kind: project contexts
# with fzf. The session is named by the project's canonical address and
# starts in the checkout ~/code/<org>/<repo> of the project's scope,
# with a coordinator pi session injected with the project in window 0.

address=${1:-}
if [ -z "$address" ]; then
  address=$(cue context list --scope store --filter kind=project |
    fzf --prompt 'project> ' --height 40% --reverse) || exit 0
fi

if [ "$(tr -cd / <<<"$address" | wc -c)" -ne 2 ]; then
  echo "cue-project-session: not a context address: $address" >&2
  exit 1
fi

enter() {
  if [ -n "${TMUX:-}" ]; then
    tmux switch-client -t "=$address"
  else
    tmux attach-session -t "=$address"
  fi
}

if tmux has-session -t "=$address" 2>/dev/null; then
  enter
  exit
fi

scope=${address%/*}
dir="$HOME/code/$scope"
if [ ! -d "$dir" ]; then
  echo "cue-project-session: no checkout of $scope at $dir" >&2
  exit 1
fi

if ! cue status --context "$address" >/dev/null 2>&1; then
  echo "cue-project-session: no such context $address" >&2
  exit 1
fi

tmux new-session -d -s "$address" -n coordinator -c "$dir" \
  "direnv exec '$dir' pi '/cue:context:inject $address'"
enter
