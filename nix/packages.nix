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
in
{
  pi = pkgs.pi-coding-agent;
  cue-review = import ./cue-review { inherit pkgs; };
  cue-supervisor = import ./cue-supervisor.nix { inherit pkgs; };
  cue-log-compaction = import ./cue-log-compaction.nix { inherit pkgs; };
  # Called by the pi cue-recall tool; resolves scope through cue.
  cue-recall = import ./cue-recall { inherit pkgs; };
  inherit (cue.packages.${system}) cue cue-agent;
  nvim = import ./nvim { inherit pkgs nvf; };
}
// import ./tmux { inherit pkgs; }
