{ pkgs }:
let
  npm =
    name: version: hash:
    pkgs.fetchzip {
      url = "https://registry.npmjs.org/${name}/-/${builtins.baseNameOf name}-${version}.tgz";
      inherit hash;
    };
in
{
  "@nats-io/transport-node" =
    npm "@nats-io/transport-node" "3.4.0"
      "sha256-L8q5CPZdKWa+ImBS0uwqaQEDpFJ1C9eEpG3f7bkbF+Y=";
  "@nats-io/nats-core" =
    npm "@nats-io/nats-core" "3.4.0"
      "sha256-yUn/tfiOZq/22JoHZeZjKiiRM/jLGOdI2qKu09JlC/o=";
  "@nats-io/jetstream" =
    npm "@nats-io/jetstream" "3.4.0"
      "sha256-6PfHx8D+RJU8j9NRV6YwFQv4zb0BP2aIPqTLtHx0+eE=";
  "@nats-io/kv" = npm "@nats-io/kv" "3.4.0" "sha256-g0bW3nE656a0QwXD//y2UEAdlPg1I8oMii2KpKaj3LY=";
  "@nats-io/nkeys" =
    npm "@nats-io/nkeys" "2.0.3"
      "sha256-PGlY1hFAlA+8UiZkZAHLF6VsnXxn6D361OkeqyrV3pk=";
  "@nats-io/nuid" = npm "@nats-io/nuid" "3.0.0" "sha256-Zx8enKVumSJpP0jlzxtrlPQymisgNOh8rsQXaV7tjyA=";
  "yaml" = npm "yaml" "2.9.0" "sha256-QJxmt2NjQxHyPOE30xecm8jWSkLJ0VKb8l/XDi28h3U=";
  "tweetnacl" = npm "tweetnacl" "1.0.3" "sha256-6/GZEseS2C21pAvNOmJ5wBokji7Yd8bAuHnxPrYJAiU=";
}
