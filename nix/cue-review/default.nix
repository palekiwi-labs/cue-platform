# Multi-agent code review driving cue-agent (nushell prototype). See
# README.md for the run.json provenance format.
#
# Carries gh in its closure; calls git, tmux, cue and cue-agent from
# PATH.
{ pkgs }:
let
  cue-review-nu = pkgs.writers.writeNuBin "cue-review-nu" ./cue-review.nu;
in
pkgs.writeShellApplication {
  name = "cue-review";
  runtimeInputs = [
    cue-review-nu
    pkgs.gh
  ];
  text = builtins.readFile ./wrapper.sh;
}
