#!/bin/sh
# build.sh - builds the editor: clean, pxt buildtarget, staticpkg, post-processing.
# Usage: scripts/build.sh [route]   (route = URL path prefix, e.g. espblocks-studio for GitHub Pages)
set -e
cd "$(dirname "$0")/.."
PXT="node node_modules/pxt-core/built/pxt.js"
rm -rf built
node scripts/build-version.js
node scripts/build-libs-list.js
node scripts/boards-docs.js --check
node scripts/build-runtime-bundle.js
node scripts/build-flasher-assets.js
if [ -n "$1" ]; then $PXT staticpkg --route "$1"; else $PXT staticpkg; fi
if [ -n "$1" ]; then node scripts/postbuild-static.js "built/packaged/$1"; else node scripts/postbuild-static.js; fi
