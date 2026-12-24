# A tmux that always loads ./tmux.conf, and the fuzzy window picker that
# conf binds. The picker is referenced by store
# path, so the bindings do not depend on PATH.
{ pkgs }:
let
  formats = import ./formats.nix { inherit pkgs; };

  tmux-window-picker = pkgs.writeShellApplication {
    name = "tmux-window-picker";
    runtimeInputs = [
      pkgs.fzf
      pkgs.gawk
      pkgs.python3
      pkgs.tmux
    ];
    text = builtins.readFile ./window-picker.sh;
  };

  cue-project-session = pkgs.writeShellApplication {
    name = "cue-project-session";
    runtimeInputs = [
      pkgs.fzf
      pkgs.tmux
    ];
    text = builtins.readFile ./project-session.sh;
  };

  conf = pkgs.replaceVars ./tmux.conf {
    windowPicker = "${tmux-window-picker}/bin/tmux-window-picker";
    inherit (formats) windowStateStyle;
  };

  tmux = pkgs.symlinkJoin {
    name = "tmux-cue-platform";
    paths = [ pkgs.tmux ];
    nativeBuildInputs = [ pkgs.makeWrapper ];
    postBuild = ''
      wrapProgram $out/bin/tmux --add-flags "-f ${conf}"
    '';
  };
in
{
  inherit tmux tmux-window-picker cue-project-session;
}
