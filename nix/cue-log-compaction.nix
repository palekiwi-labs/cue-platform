{ pkgs, cue-supervisor }:
let
  source = builtins.path {
    path = ../src/pi;
    name = "cue-log-compaction-source";
    filter =
      path: type:
      let
        rel = pkgs.lib.removePrefix (toString ../src/pi + "/") (toString path);
      in
      !(pkgs.lib.hasSuffix ".test.ts" rel)
      && (
        rel == "compaction"
        || pkgs.lib.hasPrefix "compaction/" rel
        || (type == "directory" && rel == "lib")
        || rel == "lib/supervisor-cli.ts"
        || rel == "lib/store-fields.ts"
        || rel == "lib/metadata.ts"
      );
  };
  dependencies = import ./npm-deps.nix { inherit pkgs; };
  bundle = pkgs.runCommand "cue-log-compaction-bundle" { nativeBuildInputs = [ pkgs.bun ]; } ''
    mkdir -p node_modules $out
    cp -R ${dependencies.yaml} node_modules/yaml
    cp -R ${source} pi
    bun build --target=bun pi/compaction/hook.ts --outfile=$out/hook.js
  '';
in
pkgs.writeShellApplication {
  name = "cue-log-compaction";
  runtimeInputs = [
    pkgs.bun
    cue-supervisor
  ];
  text = ''
    exec bun ${bundle}/hook.js "$@"
  '';
}
