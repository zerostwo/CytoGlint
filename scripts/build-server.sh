#!/usr/bin/env bash
# Compile the hosted service's native helpers from this checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --locked --release -p flow-project --bins
target_dir="${CARGO_TARGET_DIR:-target}"
install -m 0755 "$target_dir/release/flow-review-source" server/flow-review-source
rustc --edition=2021 -Adead_code -O -o server/ncf/nrbf-reader - < scripts/nrbf-reader.rs
printf 'Set FLOW_CLI to %s/release/flow-project\n' "$(cd "$target_dir" && pwd)"
