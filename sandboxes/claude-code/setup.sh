#!/bin/bash
# Claude Code on the web: paste this into Setup script in the settings of your cloud environment.
# It runs as root while the package registries are reachable. The result is cached for later
# sessions. A failure prints a message and does not stop the session.
(
  set -e
  export npm_config_loglevel=error npm_config_update_notifier=false
  cd "$(mktemp -d)"
  npm pack purejsimage@0.31.0
  echo "6cfece88872bca7f25f381d7c7dd39a2faba8c61ddc792794f57f71107163cc84396356e33486533b08ecdf3463df6d9bcd214688362d2f2dd6a7504b9a2fcd4  purejsimage-0.31.0.tgz" | sha512sum --check --quiet
  npm install --global --prefix /usr/local --engine-strict --ignore-scripts --no-audit --no-fund ./purejsimage-0.31.0.tgz
  # The guide in the package uses npx, which looks for commands next to Node.js.
  npx --offline purejsimage --version 2>/dev/null ||
    ln -s /usr/local/bin/purejsimage "$(npm prefix --global)/bin/purejsimage"
  purejsimage --version
)
[ $? -eq 0 ] || echo "purejsimage was not installed. The session starts without it." >&2
exit 0
