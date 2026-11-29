{
  config,
  lib,
  pkgs,
  ...
}:
let
  inherit (lib) mkDefault mkOption types;
  cfg = config.programs.cue-supervisor;

  thinking = types.enum [
    "off"
    "minimal"
    "low"
    "medium"
    "high"
    "xhigh"
    "max"
  ];

  storePath = value: if builtins.isPath value then "${value}" else toString value;

  inStore = value: lib.hasPrefix "${builtins.storeDir}/" value;

  model = types.submodule {
    options = {
      id = mkOption {
        type = types.nonEmptyStr;
        description = "pi model id passed to `--model`, as provider/id.";
      };
      thinking = mkOption {
        type = types.nullOr thinking;
        default = null;
        description = "Thinking level for runs on this model, unless the agent sets one.";
      };
    };
  };

  agent = {
    options = {
      description = mkOption {
        type = types.nonEmptyStr;
        description = "What the agent is for; shown to callers that present agents.";
      };
      models = mkOption {
        type = types.nonEmptyListOf types.nonEmptyStr;
        description = "Model aliases the agent may run on; the first is the default.";
      };
      systemPrompt = mkOption {
        type = types.nullOr types.lines;
        default = null;
        description = "System prompt text, written to the Nix store.";
      };
      systemPromptFile = mkOption {
        type = types.nullOr types.path;
        default = null;
        description = "System prompt file; a path literal is copied to the Nix store.";
      };
      tools = mkOption {
        type = types.nullOr (types.listOf types.nonEmptyStr);
        default = null;
        description = "pi tool allowlist; null keeps pi's defaults, an empty list disables every tool.";
      };
      thinking = mkOption {
        type = types.nullOr thinking;
        default = null;
        description = "Thinking level; overrides the model alias.";
      };
      extensions = mkOption {
        type = types.listOf types.path;
        default = [ ];
        description = "pi extensions loaded with `-e`; each must be a Nix store path.";
      };
      isolated = mkOption {
        type = types.bool;
        default = false;
        description = "Run pi without the user's extensions, skills, prompts and context files.";
      };
      timeoutSec = mkOption {
        type = types.nullOr types.ints.positive;
        default = null;
        description = "Run timeout; overrides the roster timeout.";
      };
    };
  };

  promptPath =
    name: a:
    if a.systemPrompt != null then
      "${pkgs.writeText "cue-agent-${name}-prompt.md" a.systemPrompt}"
    else if a.systemPromptFile != null then
      storePath a.systemPromptFile
    else
      null;

  withValue = name: value: lib.optionalAttrs (value != null) { ${name} = value; };

  rosterAgent =
    name: a:
    {
      inherit (a) description models;
    }
    // withValue "systemPromptFile" (promptPath name a)
    // withValue "tools" a.tools
    // withValue "thinking" a.thinking
    // lib.optionalAttrs (a.extensions != [ ]) { extensions = map storePath a.extensions; }
    // lib.optionalAttrs a.isolated { isolated = true; }
    // withValue "timeoutSec" a.timeoutSec;

  roster = {
    inherit (cfg) timeoutSec;
    models = lib.mapAttrs (_: m: { inherit (m) id; } // withValue "thinking" m.thinking) cfg.models;
    agents = lib.mapAttrs rosterAgent cfg.agents;
  };

  agentAssertions = lib.flatten (
    lib.mapAttrsToList (
      name: a:
      [
        {
          assertion = a.systemPrompt == null || a.systemPromptFile == null;
          message = "programs.cue-supervisor.agents.${name}: set systemPrompt or systemPromptFile, not both";
        }
        {
          assertion = a.systemPromptFile == null || inStore (storePath a.systemPromptFile);
          message = "programs.cue-supervisor.agents.${name}.systemPromptFile must be a path literal or store path, got ${toString a.systemPromptFile}";
        }
        {
          assertion = lib.unique a.models == a.models;
          message = "programs.cue-supervisor.agents.${name}.models lists an alias twice";
        }
      ]
      ++ map (alias: {
        assertion = cfg.models ? ${alias};
        message = "programs.cue-supervisor.agents.${name}.models: unknown model alias ${alias}";
      }) a.models
      ++ map (ext: {
        assertion = inStore (storePath ext);
        message = "programs.cue-supervisor.agents.${name}.extensions: ${toString ext} is not a store path";
      }) a.extensions
    ) cfg.agents
  );
in
{
  options.programs.cue-supervisor = {
    enable = lib.mkEnableOption "the cue-supervisor agent roster";
    timeoutSec = mkOption {
      type = types.ints.positive;
      default = 900;
      description = "Run timeout for agents that do not set their own.";
    };
    models = mkOption {
      type = types.attrsOf model;
      default = { };
      description = "Model aliases by name.";
    };
    agents = mkOption {
      type = types.attrsOf (types.submodule agent);
      default = { };
      description = "Agents by name.";
    };
    rosterFile = mkOption {
      type = types.path;
      readOnly = true;
      description = "The generated roster, linked to ~/.config/cue-platform/agents.json.";
    };
  };

  config = lib.mkIf cfg.enable {
    programs.cue-supervisor = {
      rosterFile = pkgs.writeText "cue-platform-agents.json" (builtins.toJSON roster);
      models = {
        haiku.id = mkDefault "9r/cc/claude-haiku-5-5";
        flash-lite = {
          id = mkDefault "google/gemini-3.5-flash-lite";
          thinking = mkDefault "medium";
        };
        hydrogen = {
          id = mkDefault "google/gemini-4-hydrogen";
          thinking = mkDefault "medium";
        };
      };
      agents.explore = {
        description = mkDefault "Fast read-only codebase exploration: find files, search code, answer questions about how things work. Say how thorough to be (quick, medium, very thorough).";
        models = mkDefault [
          "haiku"
          "flash-lite"
          "hydrogen"
        ];
        systemPromptFile = mkDefault ./agents/explore.md;
        tools = mkDefault [
          "read"
          "grep"
          "find"
          "ls"
          "bash"
        ];
      };
    };
    assertions = agentAssertions;
    xdg.configFile."cue-platform/agents.json".source = cfg.rosterFile;
  };
}
