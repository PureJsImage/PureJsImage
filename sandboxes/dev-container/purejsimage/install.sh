#!/bin/sh
# Dev Containers runs this as root and passes the options as VERSION and INTEGRITY.
# purejsimage.sh is a copy of sandboxes/install.sh. Later it can link a project:
#   sh /usr/local/share/purejsimage/install.sh --project .
set -eu
folder=$(cd "$(dirname "$0")" && pwd)
mkdir -p /usr/local/share/purejsimage
cp "$folder/purejsimage.sh" /usr/local/share/purejsimage/install.sh
chmod 755 /usr/local/share/purejsimage /usr/local/share/purejsimage/install.sh
if [ -n "${INTEGRITY:-}" ]; then
  sh "$folder/purejsimage.sh" --version "$VERSION" --integrity "$INTEGRITY"
else
  sh "$folder/purejsimage.sh" --version "$VERSION"
fi
