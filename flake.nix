{
  description = "Cue platform: pi, cue and the tools around them";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    flake-utils.url = "github:numtide/flake-utils";
    nvf.url = "github:NotAShelf/nvf";
    cue = {
      url = "github:palekiwi-labs/cue/master";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
      nvf,
      cue,
      ...
    }:
    {
      sections = {
        inherit (cue.sections) cue;
        cue-platform = ./sections/cue-platform.md;
      };

      homeModules.cue-platform = import ./nix/home-manager.nix {
        inherit (self) packages sections;
      };
    }
    // flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        platform = import ./nix/packages.nix {
          inherit
            pkgs
            nvf
            cue
            ;
        };
        station = import ./nix/station.nix { inherit pkgs; };
      in
      {
        tmuxFormats = import ./nix/tmux/formats.nix { inherit pkgs; };

        packages =
          platform
          // {
            inherit station;
            cue-github = import ./nix/cue-github.nix { inherit pkgs; };
            pi-nats-extension = import ./nix/pi-nats-extension.nix { inherit pkgs; };
            # Everything above in one package, so consumers add a single
            # entry and pick up new tools without editing their flake.
            default = pkgs.buildEnv {
              name = "cue-platform";
              # The picker stays off PATH: tmux binds it by store path.
              paths = builtins.attrValues (removeAttrs platform [ "tmux-window-picker" ]) ++ [ station ];
            };
          };

        devShells.default = pkgs.mkShell {
          packages = [
            platform.pi
            pkgs.bun
            pkgs.nats-server
            pkgs.nodejs
            pkgs.nats-server
            pkgs.python3
            pkgs.tmux
          ];
        };
      }
    );
}
