#!/bin/sh
# Put the purejsimage command and library into a sandbox image or dev container, so that they work
# later without a network. Guide: https://purejsimage.com/guides/offline-install/
set -eu
# With CDPATH, cd prints the folder, and "$(cd ... && pwd)" has two lines.
unset CDPATH

# The release on npm and its hash. After a release, run: node scripts/pin-sandboxes.ts VERSION
version=0.31.0
integrity=sha512-bP7OiIcryn8l84HXx905ovq6jGHdx5J5T1f3EQcWPMhDljVuM0hlM7COzfNGPfbZvNIUaINi0vLdanUEuaL81A==

usage() {
  cat <<EOF
Install purejsimage $version for every user of this machine, or with --check test an install.

  sh install.sh [--version X --integrity sha512-...] [--tarball FILE]
                [--prefix DIR] [--project DIR [--setup]]
  sh install.sh --check [--project DIR]

  --version X    Another version from npm. It needs its own --integrity.
                 npm view purejsimage@X dist.integrity prints it.
  --tarball FILE Use this file and no network. Its hash must match too.
  --prefix DIR   Where to install. Default: /usr/local for root, ~/.local for other users.
  --project DIR  Let the code in DIR import purejsimage, with links in DIR/node_modules. The
                 package.json and the lock file stay as they are.
  --setup        Also run "purejsimage setup" in that project. It adds one line to its AGENTS.md
                 or CLAUDE.md. Without --setup these files stay as they are.
  --check        Change nothing. Test the command, the library and the project.
EOF
}

fail() {
  echo "install.sh: $*" >&2
  exit 1
}
note() { echo "Note: $*" >&2; }

pinned=$version
own_integrity=
tarball=
prefix=
project=
setup=
check=
while [ $# -gt 0 ]; do
  case $1 in
    --setup) setup=1 ;;
    --check) check=1 ;;
    -h | --help) usage; exit 0 ;;
    --version | --integrity | --tarball | --prefix | --project)
      [ -n "${2-}" ] || fail "$1 needs a value."
      case $1 in
        --version) version=$2 ;;
        --integrity) own_integrity=$2 ;;
        --tarball) tarball=$2 ;;
        --prefix) prefix=$2 ;;
        --project) project=$2 ;;
      esac
      shift
      ;;
    *) fail "Unknown option $1. Run: sh install.sh --help" ;;
  esac
  shift
done
case $version in
  '' | *[!0-9A-Za-z.+-]*) fail "\"$version\" is not a version. Write it in full, such as $pinned." ;;
esac
if [ -n "$own_integrity" ]; then
  integrity=$own_integrity
elif [ "$version" != "$pinned" ] && [ -z "$check" ]; then
  fail "Version $version needs --integrity. Print it with: npm view purejsimage@$version dist.integrity"
fi
[ -z "$setup" ] || [ -n "$project" ] || fail "--setup needs --project DIR."
[ -z "$setup" ] || [ -z "$check" ] || fail "Use --check without --setup."
if [ -n "$project" ]; then
  project=$(cd "$project" 2>/dev/null && pwd) || fail "The project folder does not exist or is closed to this user."
fi

root=
[ "$(id -u)" != 0 ] || root=1

command -v node >/dev/null 2>&1 ||
  fail "There is no node command on the PATH of this user. Install Node.js 22 or newer first, or start from the image node:22-bookworm-slim. With sudo, keep the PATH: sudo env \"PATH=\$PATH\" sh install.sh"
node_version=$(node -p 'process.versions.node') || fail "$(command -v node) does not start."
[ "${node_version%%.*}" -ge 22 ] ||
  fail "purejsimage needs Node.js 22 or newer, and $(command -v node) is $node_version. Start from the image node:22-bookworm-slim, or with nvm run: nvm install 22 && nvm alias default 22"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
# Settings of npm, such as a registry or a proxy, still count. Its temporary files go away.
export npm_config_cache="$work/cache" npm_config_update_notifier=false TMPDIR="$work"

field() { # FILE NAME: one text field of a package.json
  node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]' "$1" "$2"
}

# The first folder on the way to $1 that only its owner can enter.
closed_folder() {
  folder=$1
  while :; do
    # shellcheck disable=SC2012 # The first ten letters of ls are the same everywhere.
    case $(ls -ld "$folder/" 2>/dev/null) in
      ?????????[xt]*) ;;
      *) echo "$folder"; return ;;
    esac
    [ "$folder" != / ] || return 0
    folder=$(dirname "$folder")
  done
}

owner_of() {
  # shellcheck disable=SC2046 # Split the words of ls: mode, links, user, group.
  set -- $(ls -ldn "$1/")
  echo "$3:$4"
}
library() { # COMMAND: the folder of its package
  node -p 'require("node:path").resolve(require("node:fs").realpathSync(process.argv[1]), "../../../..")' "$1"
}

# Test an install. $1 is the command.
verify() {
  found=$("$1" --version) || fail "$1 does not start."
  lib=$(library "$1")
  [ "$found" = "$version" ] || fail "$1 is version $found. Expected $version."
  printf 'P6 2 1 255\n\377\0\0\0\377\0' >"$work/two.ppm"
  "$1" convert "$work/two.ppm" "$work/two.png" >"$work/log" 2>&1 && "$1" inspect "$work/two.png" >"$work/log" 2>&1 ||
    fail "$1 cannot convert a small picture: $(cat "$work/log")"
  imports "$lib/dist/index.js" / || fail "Node.js cannot import $lib: $(cat "$work/log")"
  echo "Command: $1, version $found, Node.js $node_version"
  echo "Library: $lib/dist/index.js"
}
imports() { # MODULE FOLDER
  (cd "$2" && node --input-type=module -e '
    const { inspect } = await import(process.argv[1])
    if ((await inspect(process.argv[2])).status !== "open") throw new Error("inspect failed")
  ' "$1" "$work/two.png") >"$work/log" 2>&1
}
# A project that lists purejsimage in its package.json has its own version.
lists_it() {
  [ -f "$project/package.json" ] && node -e '
    const project = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
    const lists = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
    process.exit(lists.some((list) => project[list]?.purejsimage) ? 0 : 1)
  ' "$project/package.json"
}
verify_project() {
  imports purejsimage "$project" ||
    fail "Code in $project cannot import purejsimage. If its package.json lists purejsimage, run npm ci --ignore-scripts there. Otherwise run install.sh --project $project again after each npm install or npm ci, because they remove the links."
  found=$(cd "$project" && node --input-type=module -e '
    import { readFileSync } from "node:fs"
    const path = new URL("../package.json", import.meta.resolve("purejsimage"))
    console.log(JSON.parse(readFileSync(path, "utf8")).version)
  ')
  [ "$found" = "$version" ] || lists_it ||
    fail "Code in $project imports version $found, and the command is version $version. Delete $project/node_modules/purejsimage and run install.sh --project $project again."
  echo "Project: $project imports version $found"
}

# The guide of the package says "npx purejsimage". Without a network, npx looks for the command in
# the project and in the global folder of npm.
verify_npx() {
  command -v npm >/dev/null 2>&1 || return 0
  global=$(npm prefix --global)/bin
  # -f also replaces a link of an earlier install that leads nowhere now.
  [ -n "$check" ] || [ -e "$global/purejsimage" ] || [ ! -w "$global" ] ||
    ln -sfn "$prefix/bin/purejsimage" "$global/purejsimage" || :
  [ -e "$global/purejsimage" ] || [ -e "$project/node_modules/.bin/purejsimage" ] ||
    note "npx purejsimage needs a network here. Use purejsimage without npx."
}

if [ -n "$check" ]; then
  command=${prefix:+$prefix/bin/purejsimage}
  command=${command:-$(command -v purejsimage || :)}
  [ -n "$command" ] || fail "There is no purejsimage command on this PATH: $PATH"
  verify "$command"
  [ -z "$project" ] || verify_project
  verify_npx
  exit 0
fi

# npm replaces the whole folder, so .integrity always belongs to the version next to it.
installed() { [ -x "$1/bin/purejsimage" ] && [ "$(cat "$1/$modules/.integrity" 2>/dev/null)" = "$integrity" ]; }
modules=lib/node_modules/purejsimage

if [ -z "$prefix" ]; then
  if [ -n "$root" ]; then prefix=/usr/local; else prefix=${HOME:?}/.local; fi
  # Another user can link a project to the install of root.
  first=$(command -v purejsimage || :)
  if [ -n "$first" ]; then
    first=$(library "$first")
    ! installed "${first%"/$modules"}" || prefix=${first%"/$modules"}
  fi
fi
umask 022
if installed "$prefix"; then
  prefix=$(cd "$prefix" && pwd)
  lib=$prefix/$modules
  echo "Nothing to install. This version is there already."
else
  mkdir -p "$prefix/bin" 2>/dev/null && [ -w "$prefix/bin" ] ||
    fail "This user cannot write to $prefix. Run install.sh as root, or choose a folder with --prefix DIR."
  prefix=$(cd "$prefix" && pwd)
  lib=$prefix/$modules
  command -v npm >/dev/null 2>&1 || fail "There is no npm command. It comes with Node.js from nodejs.org and with the node images."
  if [ -n "$tarball" ]; then
    [ -f "$tarball" ] || fail "$tarball does not exist."
    cp "$tarball" "$work/package.tgz"
  else
    mkdir "$work/download"
    (cd "$work/download" && npm pack "purejsimage@$version" --ignore-scripts --loglevel=error >/dev/null) ||
      fail "npm could not download purejsimage@$version. Run this step while the network is on, or pass --tarball FILE. For another registry, set npm_config_registry."
    mv "$work"/download/*.tgz "$work/package.tgz"
  fi
  hash=$(node -p '"sha512-" + require("node:crypto").createHash("sha512").update(require("node:fs").readFileSync(process.argv[1])).digest("base64")' "$work/package.tgz")
  [ "$hash" = "$integrity" ] ||
    fail "Nothing was installed, because the hash is wrong. Expected $integrity. Got $hash."
  (cd "$work" && npm install --global --prefix "$prefix" --offline --ignore-scripts --no-audit --no-fund ./package.tgz >"$work/npm.log" 2>&1) ||
    fail "npm could not install the package: $(cat "$work/npm.log")"
  echo "$integrity" >"$lib/.integrity"
fi
# A tarball with its own hash can hold any version.
[ -z "$own_integrity" ] || [ "$version" != "$pinned" ] || version=$(field "$lib/package.json" version)
verify "$prefix/bin/purejsimage"

if [ -n "$project" ]; then
  link=$project/node_modules/purejsimage
  owner=$(owner_of "$project")
  if lists_it; then
    echo "$project/package.json lists purejsimage, so its own version counts."
  elif [ ! -e "$link" ] || [ -L "$link/package.json" ]; then
    # A link to the whole folder would add an entry to package-lock.json at the next npm install.
    for folder in "$project/node_modules" "$project/node_modules/.bin" "$link"; do
      [ -d "$folder" ] || {
        mkdir "$folder" || fail "This user cannot write to $project."
        [ -z "$root" ] || chown "$owner" "$folder"
      }
    done
    # Links of an earlier install can lead to another folder with another version.
    [ "$link/package.json" -ef "$lib/package.json" ] ||
      for to in "$link"/* "$project/node_modules/.bin/purejsimage"; do
        [ ! -L "$to" ] || rm "$to"
      done
    for file in "$lib"/* "$prefix/bin/purejsimage"; do
      to=$link/${file##*/}
      [ "$file" != "$prefix/bin/purejsimage" ] || to=$project/node_modules/.bin/purejsimage
      [ -e "$to" ] || {
        ln -sfn "$file" "$to"
        [ -z "$root" ] || chown -h "$owner" "$to"
      }
    done
    if [ -e "$project/.git" ] && ! grep -q node_modules "$project/.gitignore" 2>/dev/null; then
      note "Add node_modules/ to $project/.gitignore, so that nobody commits the links."
    fi
  fi
  verify_project
  if [ -n "$setup" ]; then
    "$prefix/bin/purejsimage" --help | grep -q '"setup' ||
      fail "purejsimage $version has no setup command. Everything else is done. Add this line to AGENTS.md yourself: For images, use purejsimage and read node_modules/purejsimage/AGENTS.md first."
    had=
    [ ! -e "$project/AGENTS.md" ] || had=1
    (cd "$project" && "$prefix/bin/purejsimage" setup)
    [ -z "$root" ] || [ -n "$had" ] || [ ! -e "$project/AGENTS.md" ] || chown "$owner" "$project/AGENTS.md"
  fi
fi

verify_npx

# What can still go wrong for the agent, which often is another user in another shell.
first=$(command -v purejsimage || :)
[ -n "$first" ] || note "$prefix/bin is not on the PATH of this shell. Add this to the profile of the agent: export PATH=\"$prefix/bin:\$PATH\""
[ -z "$first" ] || [ "$first" -ef "$prefix/bin/purejsimage" ] 2>/dev/null ||
  note "Another purejsimage comes first on the PATH: $first"
if [ -n "$root" ]; then
  closed=$(closed_folder "$(dirname "$(node -p 'process.execPath')")")
  [ -z "$closed" ] || note "Only root can start this Node.js, because other users cannot enter $closed. If the agent is another user, install Node.js in /usr/local."
  closed=$(closed_folder "$lib")
  [ -z "$closed" ] || note "Other users cannot enter $closed, so they cannot use this install."
fi
echo "Done. In the shell of the agent, this tests it without a network: purejsimage --version"
