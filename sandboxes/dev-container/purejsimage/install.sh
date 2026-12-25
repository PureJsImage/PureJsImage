#!/bin/sh
# Dev Containers runs this as root and passes the options as VERSION and INTEGRITY.
# purejsimage.sh is a copy of sandboxes/install.sh. Later it can link a project:
#   sh /usr/local/share/purejsimage/install.sh --project .
set -eu
folder=$(cd "$(dirname "$0")" && pwd)
later=/usr/local/share/purejsimage/install.sh
mkdir -p "${later%/*}"
if [ -n "${INTEGRITY:-}" ]; then
  sh "$folder/purejsimage.sh" --version "$VERSION" --integrity "$INTEGRITY"
  # The copy must link this version, too. The line above has checked both values.
  sed -e "s|^version=.*|version=$VERSION|" -e "s|^integrity=.*|integrity=$INTEGRITY|" \
    "$folder/purejsimage.sh" >"$later"
else
  sh "$folder/purejsimage.sh" --version "$VERSION"
  cp "$folder/purejsimage.sh" "$later"
fi
chmod 755 "${later%/*}" "$later"
