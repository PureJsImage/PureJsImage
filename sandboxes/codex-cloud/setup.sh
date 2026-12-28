#!/bin/bash
# Codex cloud: paste this into the setup script of your environment. It needs Node.js 22 or newer
# under "Set package versions". The agent then has the command without internet access.
set -e
export npm_config_loglevel=error npm_config_update_notifier=false
(
  cd "$(mktemp -d)"
  npm pack purejsimage@0.32.0
  echo "7730d233729c39eeeea7562e18149e09fdd408c8c8213568e2d76e9b9db0245fd1d9d02e0b3c26b6d5056dbf6a9acd931752858146e3c77c279e44b70a68bedf  purejsimage-0.32.0.tgz" | sha512sum --check --quiet
  npm install --global --prefix /usr/local --engine-strict --ignore-scripts --no-audit --no-fund ./purejsimage-0.32.0.tgz
)
# The guide in the package uses npx, which looks for commands next to Node.js.
npx --offline purejsimage --version 2>/dev/null ||
  ln -s /usr/local/bin/purejsimage "$(npm prefix --global)/bin/purejsimage"
purejsimage --version
