# CytoGlint

[中文说明](docs/zh-CN.md) · [Docker Compose](docs/docker.md) · [Desktop](desktop/README.md) · [Hosted setup](docs/hosting.md) · [Contributing](CONTRIBUTING.md) · [GPL-3.0-only](LICENSE)

CytoGlint is a flow cytometry workbench. Open FCS files in the browser, draw gates, inspect compensation, compare populations across samples, and export plots, event subsets or reports. An optional Python service adds accounts, shared infrastructure with separate user spaces, project revisions, cloud connectors and supported NCF workflows.

The browser and hosted workers use two builds of the same Rust analysis engine. A separate Rust command-line tool handles project files and source inventories. The [desktop preview](desktop/README.md) bundles the local FCS workbench and can connect to a trusted CytoGlint server for accounts and supported NCF workflows.

## Run the service with Docker Compose

For a server, use the [Docker Hub image](https://hub.docker.com/r/duansq/cytoglint) and the [digest-pinned Compose setup](docs/docker.md#docker-hub-deployment).

To build from the checkout, choose an unused local port (default 9118). Set `CYTOGLINT_PORT` in `.env` to change it. The first build downloads dependencies and compiles both engines.

```sh
docker compose build web
docker compose run --rm web init admin
docker compose up -d --wait
```

Create the owner only once on a new volume. Sign in at [127.0.0.1:9118](http://127.0.0.1:9118). Read the [Compose guide](docs/docker.md) for storage, backups, upgrades and offline installation.

## Try the browser application

Use a Linux development environment with Node.js 24, npm, a recent stable Rust toolchain installed through rustup, Python 3.11+ and a C compiler. The WebAssembly bindings must match the version in Cargo.lock.

```sh
git clone https://github.com/zerostwo/CytoGlint.git
cd CytoGlint
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129 --locked
npm ci
npm run build:engines
npm run dev
```

Open [localhost:5173](http://127.0.0.1:5173). For a synthetic FCS input, run the fixture preparation command below and select `fixtures/mock-paired.fcs`. Use `npm run build` to create a static bundle in `dist/`. To try accounts, saved revisions or cloud storage, follow the [hosted setup](docs/hosting.md).

## Check the build

```sh
python3 scripts/prepare-fixtures.py
npm test
node scripts/test-ncf-identity.mjs
cargo test --workspace --locked
```

See [fixture provenance](fixtures/README.md) for the generation procedure, [data processing benchmarks](docs/performance.md) for timings and [contributing](CONTRIBUTING.md) for additional checks. Keep sample files and local service state outside the repository.

## Repository map

| Path | Responsibility |
| --- | --- |
| `src/` | React and TypeScript application and worker entry points |
| `src/styles/` | Application and component stylesheets |
| `tests/` | Browser logic, state and data exchange tests |
| `src/locales/` | English and Simplified Chinese strings |
| `crates/flow-core/` | Gates, transformations, compensation, statistics, data exchange and WASM bindings |
| `crates/flow-project/` | CLI, project persistence, NCF handling and server helpers |
| `server/` | Flask application, sessions, storage connectors, NCF adapters and service tests |
| `desktop/` | Electron shell, local resource policy and packaging |
| `docker/` | Container entry point and disposable Compose integration check |
| `scripts/` | Build tools, synthetic input writers and checks |
| `fixtures/` | Synthetic input metadata and reference checksums |
| `examples/requests/` | Example analysis request payloads |
| `public/` | Browser icon and locally generated engines |
| `docs/` | Setup, compatibility and project notes |

## Data and compatibility

Use the software for research. Inspect gates, counts and transformations against appropriate controls. Candidate population labels need review. NCF support covers a subset of archive layouts and acquisition models. Keep original files. Test a copy before relying on an import or conversion.

CytoGlint preserves legacy FlowForge file extensions, schema names, signature statements, browser storage keys and service headers. New Web projects may be rejected by older clients. See [compatibility](docs/compatibility.md) before moving projects between builds.

## License

CytoGlint is distributed under the [GNU General Public License version 3 only](LICENSE), without warranty. Dependencies retain their own licenses.
