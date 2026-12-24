#!/bin/bash
# Codex cloud: paste this into the setup script of your environment. It needs Node.js 22 or newer
# under "Set package versions". The agent then has the command without internet access.
set -e
export npm_config_loglevel=error npm_config_update_notifier=false
(
  cd "$(mktemp -d)"
  npm pack purejsimage@0.30.0
  echo "dbf7d09b070a4917f33f3f3e6b992d2547cfcaed9f96f002b155808cd89ff936544c742c3479f4628a248134435bd32b9dd9a715e01829e3eba2d93f0be23f5e  purejsimage-0.30.0.tgz" | sha512sum --check --quiet
  npm install --global --prefix /usr/local --engine-strict --ignore-scripts --no-audit --no-fund ./purejsimage-0.30.0.tgz
)
# The guide in the package uses npx, which looks for commands next to Node.js.
npx --offline purejsimage --version 2>/dev/null ||
  ln -s /usr/local/bin/purejsimage "$(npm prefix --global)/bin/purejsimage"
purejsimage --version
