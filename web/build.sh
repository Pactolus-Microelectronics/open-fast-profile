#!/usr/bin/env bash
# Builds the playground into web/dist, the folder that GitHub Pages serves.
# Needs: rustup target add wasm32-unknown-unknown
#   bash web/build.sh
#   python -m http.server 8000 --directory web/dist
set -euo pipefail
cd "$(dirname "$0")"
# Rust writes the path of a source file into its messages for a crash. The start of that path is the
# folder of whoever builds, so it becomes a dot. Windows programs know the folder by another name than Bash.
here=$(cd .. && pwd)
if command -v cygpath > /dev/null; then here=$(cygpath -w "$here"); fi
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$here=."
cargo build --release --locked --target wasm32-unknown-unknown
rm -rf dist
mkdir dist
cp target/wasm32-unknown-unknown/release/ofp_web.wasm dist/ofp.wasm
# The page itself, as it is.
cp index.html *.css *.js *.svg *.woff dist/
# The starting card and file come from the suite and the examples, so there is no second copy to forget.
cp ../suite/card-a.hex dist/card.hex
cp ../examples/ddr5-6000-cl38.ofp.toml dist/example.ofp.toml
# 40 bytes of the card come from a public dump under the MIT licence. It wants its text next to every copy.
if ! grep -q "Permission is hereby granted" ../LICENSES/MIT-ubihazard.txt; then
  rm -rf dist
  echo "LICENSES/MIT-ubihazard.txt is missing or incomplete. The page may not be published without it." >&2
  exit 1
fi
cp ../LICENSES/MIT-ubihazard.txt dist/
# The files become public, so none may name a folder of the person who built them.
if found=$(grep -raoiE '[/\\](users|home|root)[/\\][[:print:]]{0,60}' dist); then
  rm -rf dist
  echo "web/dist would name a folder of this computer, so it was deleted:" >&2
  echo "$found" >&2
  exit 1
fi
echo "web/dist is ready: $(du -sk dist | cut -f1) KB"
