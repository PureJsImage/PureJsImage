#!/bin/sh
# Real work in the shell of an agent after an install, without a network:
#   sh check.sh PICTURE PDF [PROJECT]
# PROJECT is a folder whose code must be able to import purejsimage.
set -eu
picture=$1
paper=$2
project=${3:-}
folder=$(mktemp -d)
cd "$folder"

node --input-type=module -e '
  const online = await fetch("https://registry.npmjs.org/purejsimage").then(() => true, () => false)
  if (online) throw new Error("This shell has a network, so the test would prove nothing.")
'
echo "User $(id -u), Node.js $(node --version), purejsimage $(purejsimage --version)"
[ "$(npx purejsimage --version)" = "$(purejsimage --version)" ]

purejsimage inspect "$picture" | grep -q '"status":"open"'
purejsimage convert "$picture" small.webp --width 480 --max-bytes 20000 >/dev/null
[ "$(wc -c <small.webp)" -le 20000 ]
purejsimage view "$paper" --page 1 --output page.png >/dev/null
purejsimage inspect page.png | grep -q '"format":"PNG"'

if [ -n "$project" ]; then
  cd "$project"
  node --input-type=module -e '
    import { inspect } from "purejsimage"
    const { image } = await inspect(process.argv[1])
    console.log(`Imported. The page is ${image.width} x ${image.height} pixels.`)
  ' "$folder/page.png"
fi
echo "inspect, convert and view work without a network."
