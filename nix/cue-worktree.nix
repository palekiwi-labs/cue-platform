{ pkgs, cue }:
let
  source = builtins.path {
    path = ../src;
    name = "cue-worktree-source";
    filter =
      path: type:
      let
        rel = pkgs.lib.removePrefix (toString ../src + "/") (toString path);
      in
      !(pkgs.lib.hasSuffix ".test.ts" rel)
      && (
        rel == "worktree"
        || pkgs.lib.hasPrefix "worktree/" rel
        || rel == "lib"
        || rel == "lib/worktree-paths.ts"
      );
  };
  bundle = pkgs.runCommand "cue-worktree-bundle" { nativeBuildInputs = [ pkgs.bun ]; } ''
    mkdir -p $out
    cp -R ${source} src
    bun build --target=bun src/worktree/cli.ts --outfile=$out/cli.js
  '';
in
pkgs.writeShellApplication {
  name = "cue-worktree";
  runtimeInputs = [
    pkgs.bun
    pkgs.git
    cue
  ];
  text = ''
    exec bun ${bundle}/cli.js "$@"
  '';
}
