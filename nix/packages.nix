# Everything cue-platform ships through nix, for one system. The pi
# package itself (extensions, skills, prompts) is not here: it is
# installed with pi's own mechanism (see README).
{
  pkgs,
  nvf,
  cue,
}:
let
  system = pkgs.stdenv.hostPlatform.system;
  cue-supervisor = import ./cue-supervisor.nix { inherit pkgs; };
  cue-worktree = import ./cue-worktree.nix {
    inherit pkgs;
    inherit (cue.packages.${system}) cue;
  };
in
{
  pi = pkgs.pi-coding-agent;
  cue-review = import ./cue-review { inherit pkgs; };
  inherit cue-supervisor;
  inherit cue-worktree;
  cue-thread = import ./cue-thread.nix {
    inherit pkgs cue-worktree;
    inherit (cue.packages.${system}) cue;
  };
  cue-log-compaction = import ./cue-log-compaction.nix { inherit pkgs cue-supervisor; };
  # Called by agents over bash; resolves scope through cue.
  cue-recall = import ./cue-recall { inherit pkgs; };
  inherit (cue.packages.${system}) cue;
  nvim = import ./nvim { inherit pkgs nvf; };
}
// import ./tmux { inherit pkgs; }
