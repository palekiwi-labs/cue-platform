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

  natsExtension = "${import ./pi-nats-extension.nix { inherit pkgs; }}/index.js";

  readOnlyTools = [
    "read"
    "grep"
    "find"
    "ls"
    "bash"
  ];

  defaultModels = {
    opus = {
      id = "9r/cc/claude-opus-5-5";
      thinking = "medium";
    };
    haiku.id = "9r/cc/claude-haiku-5-5";
    neon = {
      id = "google/gemini-4-neon";
      thinking = "medium";
    };
    glm = {
      id = "9ro/glm";
      thinking = "medium";
    };
    flash-lite = {
      id = "google/gemini-3.5-flash-lite";
      thinking = "medium";
    };
    hydrogen = {
      id = "google/gemini-4-hydrogen";
      thinking = "medium";
    };
  };

  defaultAgents = {
    explore = {
      description = "Fast read-only codebase exploration: find files, search code, answer questions about how things work. Say how thorough to be (quick, medium, very thorough).";
      models = [
        "haiku"
        "flash-lite"
        "hydrogen"
      ];
      systemPromptFile = ./agents/explore.md;
      tools = readOnlyTools;
    };
    consultant = {
      description = "Senior second opinion on plans, designs, and hard bugs. Read-only; challenges assumptions and recommends.";
      models = [
        "opus"
        "neon"
        "glm"
        "hydrogen"
      ];
      systemPromptFile = ./agents/consultant.md;
      tools = readOnlyTools ++ [ "delegate" ];
    };
    reviewer = {
      description = "Code diff reviewer without edits. Reviews a saved branch diff with adversarial, diff-anchored analysis; saves findings JSON via cue-review.";
      models = [
        "opus"
        "neon"
        "hydrogen"
        "glm"
      ];
      systemPromptFile = ./agents/reviewer.md;
      tools = readOnlyTools ++ [
        "cue-review"
        "delegate"
      ];
    };
    merger = {
      description = "Merges findings from several code diff reviewers into one deduplicated candidate list for verification; saves JSON via cue-review. Does not verify. Read-only.";
      models = [
        "opus"
        "glm"
        "hydrogen"
      ];
      systemPromptFile = ./agents/merger.md;
      tools = readOnlyTools ++ [ "cue-review" ];
    };
    verifier = {
      description = "Consolidates reviewer findings across models and verifies each against source (verified/refuted/unconfirmable); saves one findings JSON via cue-review. Read-only.";
      models = [
        "opus"
        "neon"
        "glm"
      ];
      systemPromptFile = ./agents/verifier.md;
      tools = readOnlyTools ++ [ "cue-review" ];
    };
    unslop = {
      description = "Lightweight AI-slop reviewer: loads the unslop skill, checks added lines against the slop registry, saves findings JSON via cue-review. Read-only.";
      models = [
        "flash-lite"
        "hydrogen"
        "glm"
      ];
      systemPromptFile = ./agents/unslop.md;
      tools = readOnlyTools ++ [ "cue-review" ];
    };
    readability = {
      description = "Readability and maintainability reviewer and comment sentinel: flags misleading names, dead code, obscure structure, wrong comments, and recommends targeted comments where highly advised. Saves findings JSON via cue-review. Read-only.";
      models = [ "haiku" ];
      systemPromptFile = ./agents/readability.md;
      tools = readOnlyTools ++ [ "cue-review" ];
    };
    builder = {
      description = "General-purpose build agent: writes code and scripts, runs commands and tests, calls APIs, saves cue artifacts. Use for implementation work the read-only agents cannot do.";
      models = [
        "opus"
        "glm"
        "hydrogen"
      ];
      systemPromptFile = ./agents/builder.md;
      tools = readOnlyTools ++ [
        "edit"
        "write"
        "cue-add"
        "cue-log"
      ];
    };
    compactor = {
      description = "Distills the older part of a cue context log into summary entries; replies with a compaction proposal JSON. Read-only.";
      models = [ "opus" ];
      systemPromptFile = ./agents/compactor.md;
      tools = [ "read" ];
      isolated = true;
      extensions = [ natsExtension ];
    };
  };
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
      models = lib.mapAttrs (_: lib.mapAttrs (_: mkDefault)) defaultModels;
      agents = lib.mapAttrs (_: lib.mapAttrs (_: mkDefault)) defaultAgents;
    };
    assertions = agentAssertions;
    xdg.configFile."cue-platform/agents.json".source = cfg.rosterFile;
  };
}
