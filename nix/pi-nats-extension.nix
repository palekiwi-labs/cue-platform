{ pkgs }:
let
  source = builtins.path {
    path = ../src;
    name = "pi-nats-extension-source";
    filter =
      path: type:
      let
        rel = pkgs.lib.removePrefix (toString ../src + "/") (toString path);
      in
      !(pkgs.lib.hasSuffix ".test.ts" rel)
      && (
        rel == "nats"
        || pkgs.lib.hasPrefix "nats/" rel
        || (type == "directory" && (rel == "pi" || rel == "pi/lib"))
        || pkgs.lib.hasPrefix "pi/lib/" rel
        || rel == "pi/session-move.ts"
        || rel == "pi/session-name.ts"
      );
  };
  dependencies = import ./npm-deps.nix { inherit pkgs; };
in
pkgs.runCommand "pi-nats-extension" { nativeBuildInputs = [ pkgs.bun ]; } ''
  mkdir -p node_modules/@nats-io $out
  ${pkgs.lib.concatStringsSep "\n" (
    pkgs.lib.mapAttrsToList (name: path: "cp -R ${path} node_modules/${name}") dependencies
  )}
  cp -R ${source} src
  bun build --target=node --format=esm --external '@earendil-works/*' \
    src/nats/index.ts --outfile=$out/index.js
''
