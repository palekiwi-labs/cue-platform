{ packages, cuePackages }:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  inherit (lib) mkDefault mkOption types;
  cfg = config.programs.cue-platform;
  sup = cfg.supervisor;
  json = pkgs.formats.json { };
  flakePackages = packages.${pkgs.stdenv.hostPlatform.system};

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

  withoutFrontmatter =
    name: file:
    pkgs.runCommand "cue-platform-section-${name}.md" { } ''
      ${pkgs.gawk}/bin/awk 'NR == 1 && /^---$/ { fm = 1; next } fm && /^---$/ { fm = 0; next } !fm' ${file} > $out
    '';

  shippedSections = {
    cue = withoutFrontmatter "cue" "${cuePackages.${pkgs.stdenv.hostPlatform.system}.cue-skills}/cue/SKILL.md";
    cue-platform = ../sections/cue-platform.md;
  };

  section = types.either (types.enum (lib.attrNames shippedSections)) (
    types.submodule {
      options = {
        name = mkOption {
          type = types.strMatching "[a-z][a-z0-9_-]*";
          description = "Section name, used as the tag wrapping its text.";
        };
        source = mkOption {
          type = types.path;
          description = "Markdown file holding the section text, without frontmatter.";
        };
      };
    }
  );

  sectionFile =
    entry: if builtins.isString entry then shippedSections.${entry} else entry.source;

  sectionName = entry: if builtins.isString entry then entry else entry.name;

  agentsMd = pkgs.runCommand "cue-platform-AGENTS.md" { } (
    lib.concatMapStringsSep "\n" (entry: ''
      { printf '<%s>\n' ${lib.escapeShellArg (sectionName entry)}
        cat ${sectionFile entry}
        printf '</%s>\n\n' ${lib.escapeShellArg (sectionName entry)}
      } >> $out
    '') cfg.pi.sections
  );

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
      "${pkgs.writeText "cue-platform-agent-${name}-prompt.md" a.systemPrompt}"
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
    inherit (sup) timeoutSec;
    models = lib.mapAttrs (_: m: { inherit (m) id; } // withValue "thinking" m.thinking) sup.models;
    agents = lib.mapAttrs rosterAgent sup.agents;
  }
  // lib.optionalAttrs (isolatedPrompts != [ ]) {
    isolatedSystemPromptFiles = isolatedPrompts;
  };

  isolatedPrompts =
    lib.optional (cfg.pi.sections != [ ]) "${agentsMd}" ++ map storePath sup.isolatedSystemPromptFiles;

  agentAssertions = lib.flatten (
    lib.mapAttrsToList (
      name: a:
      [
        {
          assertion = a.systemPrompt == null || a.systemPromptFile == null;
          message = "programs.cue-platform.supervisor.agents.${name}: set systemPrompt or systemPromptFile, not both";
        }
        {
          assertion = a.systemPromptFile == null || inStore (storePath a.systemPromptFile);
          message = "programs.cue-platform.supervisor.agents.${name}.systemPromptFile must be a path literal or store path, got ${toString a.systemPromptFile}";
        }
        {
          assertion = lib.unique a.models == a.models;
          message = "programs.cue-platform.supervisor.agents.${name}.models lists an alias twice";
        }
      ]
      ++ map (alias: {
        assertion = sup.models ? ${alias};
        message = "programs.cue-platform.supervisor.agents.${name}.models: unknown model alias ${alias}";
      }) a.models
      ++ map (ext: {
        assertion = inStore (storePath ext);
        message = "programs.cue-platform.supervisor.agents.${name}.extensions: ${toString ext} is not a store path";
      }) a.extensions
    ) sup.agents
  )
  ++ map (file: {
    assertion = inStore (storePath file);
    message = "programs.cue-platform.supervisor.isolatedSystemPromptFiles: ${toString file} must be a path literal or store path";
  }) sup.isolatedSystemPromptFiles;

  natsExtension = "${flakePackages.pi-nats-extension}/index.js";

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
      thinking = "low";
    };
    haiku.id = "9r/cc/claude-haiku-5-5";
    neon = {
      id = "google/gemini-4-neon";
      thinking = "low";
    };
    glm = {
      id = "9ro/glm";
      thinking = "low";
    };
    flash-lite = {
      id = "google/gemini-3.5-flash-lite";
      thinking = "low";
    };
    helium = {
      id = "google/gemini-4-helium";
      thinking = "low";
    };
    helium-fast = {
      id = "google/gemini-4-helium";
      thinking = "minimal";
    };
  };

  defaultAgents = {
    explore = {
      description = "Fast read-only codebase exploration: find files, search code, answer questions about how things work. Say how thorough to be (quick, medium, very thorough).";
      models = [
        "haiku"
        "flash-lite"
        "helium-fast"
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
        "helium"
      ];
      systemPromptFile = ./agents/consultant.md;
      tools = readOnlyTools ++ [ "delegate" ];
    };
    reviewer = {
      description = "Code diff reviewer without edits. Reviews a saved branch diff with adversarial, diff-anchored analysis; saves findings JSON with cue add.";
      models = [
        "opus"
        "neon"
        "helium"
        "glm"
      ];
      systemPromptFile = ./agents/reviewer.md;
      tools = readOnlyTools ++ [ "delegate" ];
    };
    merger = {
      description = "Merges findings from several code diff reviewers into one deduplicated candidate list for verification; saves JSON with cue add. Does not verify. Read-only.";
      models = [
        "opus"
        "glm"
        "helium"
      ];
      systemPromptFile = ./agents/merger.md;
      tools = readOnlyTools;
    };
    verifier = {
      description = "Consolidates reviewer findings across models and verifies each against source (verified/refuted/unconfirmable); saves one findings JSON with cue add. Read-only.";
      models = [
        "opus"
        "neon"
        "glm"
      ];
      systemPromptFile = ./agents/verifier.md;
      tools = readOnlyTools;
    };
    unslop = {
      description = "Lightweight AI-slop reviewer: loads the unslop skill, checks added lines against the slop registry, saves findings JSON with cue add. Read-only.";
      models = [
        "flash-lite"
        "helium-fast"
        "glm"
      ];
      systemPromptFile = ./agents/unslop.md;
      tools = readOnlyTools;
    };
    readability = {
      description = "Readability and maintainability reviewer and comment sentinel: flags misleading names, dead code, obscure structure, wrong comments, and recommends targeted comments where highly advised. Saves findings JSON with cue add. Read-only.";
      models = [ "haiku" ];
      systemPromptFile = ./agents/readability.md;
      tools = readOnlyTools;
    };
    builder = {
      description = "General-purpose build agent: writes code and scripts, runs commands and tests, calls APIs, saves cue artifacts. Use for implementation work the read-only agents cannot do.";
      models = [
        "opus"
        "glm"
        "helium"
      ];
      systemPromptFile = ./agents/builder.md;
      tools = readOnlyTools ++ [
        "edit"
        "write"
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
    walkthrough-preparer = {
      description = "Writes a station walkthrough of one pull request and saves it with the station save command. Run by station.";
      models = [ "opus" ];
      systemPromptFile = ./agents/walkthrough-preparer.md;
      tools = readOnlyTools;
      thinking = "low";
      isolated = true;
      timeoutSec = 3600;
    };
  };
  quoteEnvironment =
    name: value:
    let
      entry = "${name}=${value}";
    in
    if lib.hasInfix " " entry then "\"${entry}\"" else entry;

  servicePath = lib.concatStringsSep ":" (
    [
      "${config.home.profileDirectory}/bin"
      "/run/wrappers/bin"
      "/run/current-system/sw/bin"
    ]
    ++ [
      (lib.makeBinPath [
        pkgs.bash
        pkgs.bun
        pkgs.coreutils
        pkgs.curl
        pkgs.git
        pkgs.nix
        pkgs.nodejs
        pkgs.systemd
      ])
    ]
  );

  serviceEnvironment = {
    CUE_STORE = sup.store;
    CUE_SUPERVISOR_STATE = sup.stateDir;
    NIX_PROFILES = "/nix/var/nix/profiles/default /run/current-system/sw";
    NIX_USER_PROFILE_DIR = "/nix/var/nix/profiles/per-user/${config.home.username}";
    PATH = servicePath;
  }
  // sup.environment;
in
{
  imports = [
    (lib.mkRemovedOptionModule [ "programs" "cue-platform" "pi" "instructions" ]
      "Add the text as an entry of programs.cue-platform.pi.sections instead."
    )
  ];

  options.programs.cue-platform = {
    enable = lib.mkEnableOption "the cue-platform tools";

    packages = mkOption {
      type = types.listOf types.package;
      default = with flakePackages; [
        pi
        cue
        cue-recall
        cue-review
        station
        cue-project-session
        cue-worktree
      ];
      defaultText = lib.literalExpression "[ pi cue cue-recall cue-review station cue-project-session cue-worktree ]";
      description = "Platform tools installed into the user profile; the supervisor package is added by supervisor.enable.";
    };

    settings = mkOption {
      type = json.type;
      default = { };
      example = lib.literalExpression ''
        {
          context.thresholds = { soft = 120000; hard = 160000; };
        }
      '';
      description = "cue-platform settings, written to ~/.config/cue-platform/cue-platform.json when non-empty.";
    };

    styles = mkOption {
      type = types.attrsOf (types.either types.path types.lines);
      default = { };
      example = lib.literalExpression ''{ default = ./styles/default.md; voice = "Answer in short spoken sentences."; }'';
      description = "Response styles by name, written read-only to ~/.config/cue-platform/styles/<name>.md: a path or the text itself.";
    };

    tmux.formats = mkOption {
      type = types.attrsOf types.str;
      readOnly = true;
      default = import ./tmux/formats.nix { inherit pkgs; };
      defaultText = lib.literalExpression "import ./tmux/formats.nix { inherit pkgs; }";
      description = ''
        tmux format strings that render cue-platform's window options
        (@pi_state, @pi_unseen, @pi_task, @pi_context,
        @pi_workdir, @review_state), for use in a tmux configuration:
        windowLabel and windowStateStyle for window-status formats,
        detailRow (gitPart and cuePart) for a status-format row.
      '';
    };

    hooks.natsPublish.enable = lib.mkEnableOption "the cue hook that publishes store events to NATS" // {
      default = true;
    };

    hooks.storeCommit.enable = lib.mkEnableOption "the cue hook that commits a context in the store's git repo after each log entry" // {
      default = true;
    };

    hooks.logCompaction.enable = lib.mkEnableOption "the cue hook that starts background log compaction when a context's log grows past the threshold" // {
      default = true;
    };

    pi = {
      agentDir = mkOption {
        type = types.str;
        default = ".pi/agent";
        description = "pi agent directory relative to the home directory.";
      };
      keybindings = mkOption {
        type = json.type;
        default = { };
        example = lib.literalExpression ''{ "app.exit" = "ctrl+q"; "app.session.togglePath" = [ ]; }'';
        description = "pi keybindings, written read-only to <agentDir>/keybindings.json when non-empty.";
      };
      models = mkOption {
        type = json.type;
        default = { };
        description = ''
          pi providers and models, written read-only to <agentDir>/models.json when non-empty.
          The file lands in the world-readable nix store: reference secrets with "$VAR" or "!command".
        '';
      };
      sections = mkOption {
        type = types.listOf section;
        default = [
          "cue"
          "cue-platform"
        ];
        example = lib.literalExpression ''[ { name = "environment"; source = ./environment.md; } "cue" "cue-platform" ]'';
        description = ''
          Ordered system prompt sections, built read-only into <agentDir>/AGENTS.md, each wrapped
          in a tag named after it. A string names a section shipped with cue-platform (cue,
          cue-platform); an attribute set adds one from a file. Isolated supervisor runs get the
          same file. An empty list leaves AGENTS.md unmanaged.
        '';
      };
      settings = mkOption {
        type = json.type;
        default = { };
        example = lib.literalExpression ''{ defaultModel = "claude-opus"; defaultThinkingLevel = "low"; }'';
        description = ''
          pi settings, deep-merged over <agentDir>/settings.json on every switch.
          Declared keys win; arrays are replaced whole. The file stays writable,
          so keys pi writes itself survive and in-session changes last until the next switch.
        '';
      };
    };

    supervisor = {
      enable = lib.mkEnableOption "the cue-supervisor daemon and its agent roster" // {
        default = true;
      };
      package = mkOption {
        type = types.package;
        default = flakePackages.cue-supervisor;
        defaultText = lib.literalExpression "cue-platform.packages.\${system}.cue-supervisor";
        description = "The cue-supervisor package; installed and run by the user service.";
      };
      store = mkOption {
        type = types.str;
        default = "${config.home.homeDirectory}/cue";
        defaultText = lib.literalExpression "\"\${config.home.homeDirectory}/cue\"";
        description = "Cue store the daemon and its runs use (CUE_STORE).";
      };
      stateDir = mkOption {
        type = types.str;
        default = "${config.xdg.stateHome}/cue-supervisor";
        defaultText = lib.literalExpression "\"\${config.xdg.stateHome}/cue-supervisor\"";
        description = "Daemon state directory (CUE_SUPERVISOR_STATE).";
      };
      environment = mkOption {
        type = types.attrsOf types.str;
        default = { };
        description = "Extra environment for the daemon and its runs; overrides the module's own variables.";
      };
      environmentFiles = mkOption {
        type = types.listOf (types.either types.path types.str);
        default = [ ];
        description = "systemd EnvironmentFile entries for the daemon, in order; later files override earlier ones.";
      };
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
      isolatedSystemPromptFiles = mkOption {
        type = types.listOf types.path;
        default = [ ];
        description = "System prompt files appended, in order, to every isolated agent run after the AGENTS.md built from pi.sections.";
      };
      rosterFile = mkOption {
        type = types.path;
        readOnly = true;
        description = "The generated roster, linked to ~/.config/cue-platform/agents.json.";
      };
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      { home.packages = cfg.packages; }
      (lib.mkIf (cfg.settings != { }) {
        xdg.configFile."cue-platform/cue-platform.json".source =
          json.generate "cue-platform.json" cfg.settings;
      })
      {
        xdg.configFile = lib.mapAttrs' (
          name: style:
          lib.nameValuePair "cue-platform/styles/${name}.md" (
            if builtins.isPath style then { source = style; } else { text = style; }
          )
        ) cfg.styles;
      }
      (lib.mkIf cfg.hooks.natsPublish.enable {
        xdg.configFile."cue/hooks/all.d/10-nats-publish" = {
          source = ../hooks/nats-publish;
          executable = true;
        };
      })
      (lib.mkIf cfg.hooks.storeCommit.enable {
        xdg.configFile."cue/hooks/log_entry_add.d/20-store-commit" = {
          source = ../hooks/store-commit;
          executable = true;
        };
      })
      (lib.mkIf cfg.hooks.logCompaction.enable {
        xdg.configFile."cue/hooks/log_entry_add.d/30-log-compaction".source =
          lib.getExe flakePackages.cue-log-compaction;
      })
      (lib.mkIf (cfg.pi.settings != { }) {
        home.activation.cuePlatformPiSettings =
          let
            declared = json.generate "pi-settings.json" cfg.pi.settings;
            target = "${config.home.homeDirectory}/${cfg.pi.agentDir}/settings.json";
            jq = lib.getExe pkgs.jq;
          in
          lib.hm.dag.entryAfter [ "writeBoundary" ] ''
            target=${lib.escapeShellArg target}
            run mkdir -p "$(dirname "$target")"
            existing='{}'
            if [ -s "$target" ]; then
              if ${jq} -e 'type == "object"' "$target" >/dev/null 2>&1; then
                existing=$(cat "$target")
              else
                warnEcho "$target is not a JSON object; replacing it with the declared settings"
                run cp "$target" "$target.invalid"
              fi
            fi
            if [ -z "''${DRY_RUN:-}" ]; then
              tmp=$(mktemp "$target.XXXXXX")
              printf '%s' "$existing" | ${jq} --slurpfile d ${declared} '. * $d[0]' > "$tmp"
              chmod 644 "$tmp"
              mv "$tmp" "$target"
            fi
          '';
      })
      (lib.mkIf (cfg.pi.models != { }) {
        home.file."${cfg.pi.agentDir}/models.json".source = json.generate "pi-models.json" cfg.pi.models;
      })
      (lib.mkIf (cfg.pi.sections != [ ]) {
        home.file."${cfg.pi.agentDir}/AGENTS.md".source = agentsMd;
        assertions = [
          {
            assertion = lib.allUnique (map sectionName cfg.pi.sections);
            message = "programs.cue-platform.pi.sections names a section twice";
          }
        ];
      })
      (lib.mkIf (cfg.pi.keybindings != { }) {
        home.file."${cfg.pi.agentDir}/keybindings.json".source =
          json.generate "pi-keybindings.json" cfg.pi.keybindings;
      })
      (lib.mkIf sup.enable {
        programs.cue-platform.supervisor = {
          rosterFile = pkgs.writeText "cue-platform-agents.json" (builtins.toJSON roster);
          models = lib.mapAttrs (_: lib.mapAttrs (_: mkDefault)) defaultModels;
          agents = lib.mapAttrs (_: lib.mapAttrs (_: mkDefault)) defaultAgents;
        };
        assertions = agentAssertions;
        home.packages = [ sup.package ];
        home.sessionVariables.CUE_SUPERVISOR_STATE = sup.stateDir;
        xdg.configFile."cue-platform/agents.json".source = sup.rosterFile;
        systemd.user.services.cue-supervisor = {
          Unit.Description = "Cue run supervisor";
          Install.WantedBy = [ "default.target" ];
          Service = {
            ExecStart = "${lib.getExe sup.package} daemon";
            EnvironmentFile = map toString sup.environmentFiles;
            Environment = lib.mapAttrsToList quoteEnvironment serviceEnvironment;
            Restart = "on-failure";
            RestartSec = "5s";
            UMask = "0077";
          };
        };
      })
    ]
  );
}
