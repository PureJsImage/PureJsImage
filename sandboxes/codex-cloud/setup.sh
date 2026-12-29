#!/bin/bash
# Codex cloud: paste this into the setup script of your environment. It needs Node.js 22 or newer
# under "Set package versions". The agent then has the command without internet access.
set -e
export npm_config_loglevel=error npm_config_update_notifier=false
(
  cd "$(mktemp -d)"
  npm pack purejsimage@0.33.0
  echo "b6d9fd854dc2acfe1ca839dbf780b1f6ea90edb283af87bfe9a667aa6c8c7ecd2be6782c9aa7944541d35c5227330e76ed83ee1bf92cdd9e0798bcd77f9e37c2  purejsimage-0.33.0.tgz" | sha512sum --check --quiet
  npm install --global --prefix /usr/local --engine-strict --ignore-scripts --no-audit --no-fund ./purejsimage-0.33.0.tgz
)
# The guide in the package uses npx, which looks for commands next to Node.js.
npx --offline purejsimage --version 2>/dev/null ||
  ln -s /usr/local/bin/purejsimage "$(npm prefix --global)/bin/purejsimage"
purejsimage --version
