#!/usr/bin/env bash
# Run at the repository root. Requires the original v0.3.0 tag.
set -euo pipefail
umask 022
tag=refs/tags/v0.3.0
commit=b6f54fbfa6b5dd4f7167d84c3019712888448568
[[ $(git rev-parse "$tag") == "$commit" ]] || { echo "Unexpected v0.3.0 tag" >&2; exit 1; }
pkg=broompt-mcp-0.3.0.mcpb
tools="$PWD/.github/mcpb"
output="$PWD/$pkg"
[[ ! -e "$output" && ! -L "$output" ]] || { echo "Output already exists" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/source" "$tmp/stage"
git archive "$commit" | tar -xf - -C "$tmp/source"
for dir in "$tools" "$tmp/source"; do
  (cd "$dir" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
done
node --test "$tmp/source/test.mjs"
cp "$tmp/source/"{LICENSE,server.mjs,tools.mjs} "$tools/"{manifest.json,icon.png,.mcpbignore} "$tmp/stage/"
mv "$tmp/source/node_modules" "$tmp/stage/"
mcpb="$tools/node_modules/.bin/mcpb"
"$mcpb" validate "$tmp/stage/manifest.json"
node "$tools/pack.mjs" "$tmp/stage" "$tmp/$pkg"
(cd "$tmp" && shasum -a 256 -c "$tools/SHA256SUMS")
"$mcpb" unpack "$tmp/$pkg" "$tmp/Installed bundle"
cp "$tmp/source/test.mjs" "$tmp/Installed bundle/"
node --test "$tmp/Installed bundle/test.mjs"
cp "$tmp/$pkg" "$output"
