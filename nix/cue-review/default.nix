# Multi-agent code review driving cue-supervisor (nushell prototype). See
# README.md for the run.json provenance format.
#
# Calls gh, git, tmux, cue and cue-supervisor from PATH.
{ pkgs }:
let
  cue-review-nu = pkgs.writers.writeNuBin "cue-review-nu" ./cue-review.nu;
in
pkgs.writeShellApplication {
  name = "cue-review";
  runtimeInputs = [ cue-review-nu ];
  text = builtins.readFile ./wrapper.sh;
}
