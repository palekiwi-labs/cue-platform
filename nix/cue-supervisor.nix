{ pkgs }:
let
  source = builtins.path {
    path = ../src;
    name = "cue-supervisor-source";
    filter =
      path: type:
      let
        rel = pkgs.lib.removePrefix (toString ../src + "/") (toString path);
        clientFiles = [
          "lib/worktree-paths.ts"
          "pi/lib/agent-env.ts"
          "pi/lib/cue-agent-compat.ts"
          "pi/lib/delegate-helpers.ts"
          "pi/lib/supervisor-client.ts"
          "pi/lib/supervisor-nats.ts"
        ];
      in
      !(pkgs.lib.hasSuffix ".test.ts" rel)
      && (
        rel == "supervisor"
        || pkgs.lib.hasPrefix "supervisor/" rel
        || (type == "directory" && (rel == "lib" || rel == "pi" || rel == "pi/lib"))
        || builtins.elem rel clientFiles
      );
  };
  dependencies = import ./npm-deps.nix { inherit pkgs; };
  bundle = pkgs.runCommand "cue-supervisor-bundle" { nativeBuildInputs = [ pkgs.bun ]; } ''
    mkdir -p node_modules/@nats-io $out
    ${pkgs.lib.concatStringsSep "\n" (
      pkgs.lib.mapAttrsToList (name: path: "cp -R ${path} node_modules/${name}") dependencies
    )}
    cp -R ${source} src
    bun build --target=bun src/supervisor/cli.ts --outfile=$out/cli.js
  '';
in
pkgs.writeShellApplication {
  name = "cue-supervisor";
  runtimeInputs = [
    pkgs.bun
    pkgs.coreutils
    pkgs.git
    pkgs.systemd
  ];
  text = ''
    exec bun ${bundle}/cli.js "$@"
  '';
}
