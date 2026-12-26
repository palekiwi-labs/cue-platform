{
  pkgs,
  cue,
  cue-worktree,
}:
let
  source = builtins.path {
    path = ../src;
    name = "cue-thread-source";
    filter =
      path: type:
      let
        rel = pkgs.lib.removePrefix (toString ../src + "/") (toString path);
        files = [
          "lib/worktree-paths.ts"
          "pi/lib/delegate-helpers.ts"
          "pi/lib/supervisor-client.ts"
          "nats/client.ts"
        ];
      in
      !(pkgs.lib.hasSuffix ".test.ts" rel)
      && (
        rel == "thread"
        || pkgs.lib.hasPrefix "thread/" rel
        || rel == "orchestration"
        || pkgs.lib.hasPrefix "orchestration/" rel
        || rel == "supervisor"
        || pkgs.lib.hasPrefix "supervisor/" rel
        || (type == "directory" && (rel == "lib" || rel == "nats" || rel == "pi" || rel == "pi/lib"))
        || builtins.elem rel files
      );
  };
  dependencies = import ./npm-deps.nix { inherit pkgs; };
  bundle = pkgs.runCommand "cue-thread-bundle" { nativeBuildInputs = [ pkgs.bun ]; } ''
    mkdir -p node_modules/@nats-io $out
    ${pkgs.lib.concatStringsSep "\n" (
      pkgs.lib.mapAttrsToList (name: path: "cp -R ${path} node_modules/${name}") dependencies
    )}
    cp -R ${source} src
    bun build --target=bun src/thread/cli.ts --outfile=$out/cli.js
  '';
in
pkgs.writeShellApplication {
  name = "cue-thread";
  runtimeInputs = [
    pkgs.bun
    pkgs.git
    cue
    cue-worktree
  ];
  text = ''
    exec bun ${bundle}/cli.js "$@"
  '';
}
