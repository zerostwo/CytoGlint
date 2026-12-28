# Contributing to CytoGlint

Use a development checkout with synthetic data. Keep instrument exports, project archives, account files, tokens, local host settings and service state out of changes and issue reports.

## Before submitting

Follow the build instructions in [README.md](README.md). Install the service dependencies using [the hosted setup](docs/hosting.md) for Python checks. The default test paths are relative to the repository root.

```sh
python3 scripts/prepare-fixtures.py
python3 scripts/prepare-fixtures.py --check
npm run build
npm test
node scripts/test-ncf-identity.mjs
cargo test --workspace --locked
npm run build:server
FLOW_CLI="$PWD/target/release/flow-project" .venv/bin/python -B -m unittest discover -s server
git diff --check
```

Use Node.js 24 for TypeScript tests. Rebuild both engines with `npm run build:engines` after Rust changes. The build script creates `src/engine-version.ts`, browser assets and the service engine checksums. All three are local build outputs. Browser scripts under `scripts/` additionally need Playwright and its Chromium runtime. Review each script's synthetic setup before use.

## Changes worth explaining

- Include a minimal synthetic reproduction and a regression test for numerical or persistence changes. Report the layer, event subset and expected counts.
- Document changes to schema identifiers, raw versus processed data, compensation history or client version checks. Exercise save, reopen and re-import.
- Update both English and Simplified Chinese user-facing messages. For UI changes, check small windows, keyboard navigation and both color modes.
- Keep generated data and deployment configuration local. If changing a generator, review new checksums and explain the reason for any changed expectation.

For sensitive reports, follow [SECURITY.md](SECURITY.md).
