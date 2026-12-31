#!/bin/bash
# Claude Code on the web: paste this into Setup script in the settings of your cloud environment.
# It runs as root while the package registries are reachable. The result is cached for later
# sessions. A failure prints a message and does not stop the session.
(
  set -e
  export npm_config_loglevel=error npm_config_update_notifier=false
  cd "$(mktemp -d)"
  npm pack purejsimage@0.34.0
  echo "3001b1247b641060cb18f3773f5af7c74ce28b70525061c596a0196ddb7c8cea98f07d144f4a18824d6505116684c67a5ddf31e64862493fb843f16e325f670b  purejsimage-0.34.0.tgz" | sha512sum --check --quiet
  npm install --global --prefix /usr/local --engine-strict --ignore-scripts --no-audit --no-fund ./purejsimage-0.34.0.tgz
  # The guide in the package uses npx, which looks for commands next to Node.js.
  npx --offline purejsimage --version 2>/dev/null ||
    ln -s /usr/local/bin/purejsimage "$(npm prefix --global)/bin/purejsimage"
  purejsimage --version
)
[ $? -eq 0 ] || echo "purejsimage was not installed. The session starts without it." >&2
exit 0
