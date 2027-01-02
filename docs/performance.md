# Data processing benchmarks

All inputs below are generated. These checks separate import, gate computation and project serialization. Network latency, disk writes, device speed and UI painting can change the time a user sees. Measure on the same hardware and alternate runs when comparing revisions. Do not compare a local result against a server result as a measure of the improvement.

## Sample import

Use Node.js 24, the browser engine and Playwright with Chromium. Specify the path to Playwright's `index.mjs` in `PLAYWRIGHT_MODULE` if it is installed separately. A second checkout is optional. Give both checkouts the same generated browser engine and dependency versions to isolate the importer.

```sh
node scripts/bench-sample-import.mjs 5 18 /path/to/baseline
node scripts/bench-sample-import.mjs 5 64 /path/to/baseline
```

The first run checks raw FCS DATA, order, receipts, an invalid batch and cancellation. Each measured run imports six FCS files and processes six simulated `planes1` transfers for the hosted NCF import path. The latter begins with already prepared compressed samples, so it excludes opening the NCF archive and server-side work. Received FCS checksums use native SHA-256 where available for files up to 64 MiB. Larger transfers retain incremental hashing. Full interleaved blocks use a tiled transpose. Short final rows follow the original layout.

## End-to-end hosted NCF checks

Rebuild both engines, the native readers and the web bundle for the [hosted setup](hosting.md). With Playwright and Chromium installed locally, run the following from the repository root. Set `PYTHON` to a Python interpreter with the server dependencies. Each run starts its own loopback server in a new private temporary directory and removes its test data on exit.

```sh
node scripts/test-hosted-ncf.mjs smoke browser
node scripts/test-hosted-ncf.mjs plate server
node scripts/test-hosted-ncf.mjs twin browser
node scripts/test-hosted-ncf.mjs wide server
```

Each case accepts either `browser` or `server`. The test uploads through the file picker, checks the inventory and full SHA-256, verifies that only the selected acquisition was read, switches to the last well and checks the gate before and after saving. Server runs also restore the saved revision in the browser. Allow room for two copies of the generated file (about 2.15 GiB each for `plate`, 10.75 GiB each for `wide`), versions and the service's free-space reserve.

For manual checks, generate only the desired fixtures in a private temporary directory.

```sh
work=$(mktemp -d)
python3 scripts/synthetic-hosted-ncf.py "$work/plate.ncf" --wells 96 --events 3000000
python3 scripts/synthetic-hosted-ncf.py "$work/raw.ncf" --wells 12 --events 3500000 --raw
python3 scripts/synthetic-hosted-ncf.py "$work/twin.ncf" --wells 2 --events 50000000
# Optional 10.7 GiB run with additional nonconstant F32 columns.
python3 scripts/synthetic-hosted-ncf.py "$work/wide.ncf" --wells 96 --events 1250000 --channels 24
```

Record upload through the final receipt separately from navigation to an interactive workbench. Verify the source digest, number of acquisitions and selected SD. For the plate, switch from A2 to H12 and back. Each selected well has 3,000,000 events and the saved and live Low gate counts should both be 1,500,000. For the raw fixture, confirm the missing-analysis notice and load another record. For the twin fixture, check 25,000,000 Low events before and after saving. Exercise both **Open on server** and **Restore in browser** where available. Include a small combined import and a previously saved version as controls.

## Switching samples and editing six plots per sample

Run both engines with the same Node.js version and machine load. Replace
`ENGINE_ID` with the value from the corresponding build in `src/engine-version.ts`.

```sh
node scripts/bench-million.mjs public/wasm/ENGINE_ID 1000000 7
node scripts/bench-million.mjs server/gate-engine 1000000 7
```

Each trial visits two synthetic samples with one million events each. The
benchmark separates switching after undo from returning to a sample whose
statistics are still cached. It times gate and compensation previews, edits
and undo through the worker protocol, including plot reconstruction. The
timings exclude HTTP, browser scheduling, and painting. Compare the warmup
digests across builds with identical inputs. Each trial also checks the
committed statistics against the preview and restores the original gate counts
and statistics on undo. The memory figure covers the main WASM instance only.

For the browser test, use `scripts/test-sample-distribution.mjs` with a built
frontend and Playwright. It checks repeated well switches with simulated device
memory limits and counts requests while HTTP caching is disabled. In single-well
browser mode, the two most recent wells can remain editable. At most two more
clean wells can stay open, subject to the device and WASM heap budgets. Remote
analysis sessions keep the two-well limit.

## Gates and statistics

```sh
node scripts/bench-gate-delta.mjs public/wasm/ENGINE_ID 1000000 25
node scripts/bench-gate-delta.mjs server/gate-engine 1000000 25
```

Replace `ENGINE_ID` with the value in `src/engine-version.ts`. Use the same script on both versions of each engine. The benchmark uses a seeded eight-channel file, a rectangle and a dependent plot. It measures the WASM dispatch and encoding under Node, with three warm-up iterations. Compare the reported semantic digests across revisions. Each run also checks counts, statistics, matching preview and commit results, and the final membership of every event.

A matching final preview can supply the next accepted gate membership and statistics. The selected population and gate definitions must still match. A name-only edit preserves event membership. A different population with the same number of events must get its own statistics. Control edits, signal layer changes and undo/redo invalidate the applicable cache. On busy servers, compare upper percentiles as well as medians under the actual CPU allocation.

## Save, reopen and unmix

```sh
node scripts/bench-pack.mjs
cargo test --locked --release -p flow-core --test event_unmix benchmark_full_100000_events_with_no_subsampling -- --ignored --nocapture
```

The first command measures local serialization, restoration, gate updates and a second save. It checks the resulting projects for equality. The gzip case is a compression reference. The second measures weighted least squares on 100,000 synthetic events using four detectors and two sources. Compare representative workloads before changing the processing or storage format.
