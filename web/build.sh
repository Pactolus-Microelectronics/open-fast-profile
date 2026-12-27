#!/usr/bin/env bash
# Builds the playground into web/dist, the folder that GitHub Pages serves.
# Needs: rustup target add wasm32-unknown-unknown
#   bash web/build.sh
#   python -m http.server 8000 --directory web/dist
set -euo pipefail
cd "$(dirname "$0")"
cargo build --release --locked --target wasm32-unknown-unknown
rm -rf dist
mkdir dist
cp target/wasm32-unknown-unknown/release/ofp_web.wasm dist/ofp.wasm
# The page itself, as it is.
cp index.html *.css *.js *.svg *.woff dist/
# The starting card and file come from the suite and the examples, so there is no second copy to forget.
cp ../suite/card-a.hex dist/card.hex
cp ../examples/ddr5-6000-cl38.ofp.toml dist/example.ofp.toml
echo "web/dist is ready: $(du -sk dist | cut -f1) KB"
