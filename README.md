<div align="center">
  <img src="public/favicon.svg" alt="" width="72" height="72">
  <h1>CytoGlint</h1>
  <p><strong>Flow cytometry analysis in the browser and on the desktop</strong></p>

  <a href="package.json"><img src="https://img.shields.io/github/package-json/v/zerostwo/CytoGlint?label=version&amp;color=116bbd" alt="Package version"></a>
  <a href="https://github.com/zerostwo/CytoGlint/actions/workflows/docker.yml"><img src="https://github.com/zerostwo/CytoGlint/actions/workflows/docker.yml/badge.svg?branch=main" alt="Docker build, smoke test and publish"></a>
  <a href="https://hub.docker.com/r/duansq/cytoglint/tags"><img src="https://img.shields.io/badge/Docker%20Hub-linux%2Famd64-0867cc?logo=docker&amp;logoColor=white" alt="Docker Hub, Linux amd64"></a>
  <a href="https://hub.docker.com/r/duansq/cytoglint"><img src="https://img.shields.io/docker/pulls/duansq/cytoglint?logo=docker&amp;logoColor=white&amp;label=docker%20pulls" alt="Docker pulls"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--only-087d76" alt="GPL-3.0-only"></a>

  <p>
    <a href="#quick-start">Quick start</a> ·
    <a href="docs/docker.md">Docker</a> ·
    <a href="desktop/README.md">Desktop</a> ·
    <a href="docs/hosting.md">Self-hosting</a> ·
    <a href="docs/zh-CN.md">简体中文</a>
  </p>
</div>

CytoGlint lets you open FCS files, draw gates, adjust compensation and compare populations across samples. Work locally with a browser or the desktop preview, or run a server for user accounts, project revisions and supported NCF experiments.

![CytoGlint workbench showing plots, gates and population statistics for synthetic flow cytometry data](docs/images/workbench.png)

*An example workspace with six plots and population statistics for a synthetic 35,720-event sample.*

## Analysis workflow

- **Explore events.** Inspect scatter plots, density plots and histograms. Adjust axis transforms and review compensation changes before applying them.
- **Define populations.** Draw gates, nest them under parent populations and combine them with Boolean operations. Compare counts, percentages of parent and percentages of all events.
- **Compare samples.** Drag a sample onto another sample or specimen to [replace its analysis and compensation](docs/compatibility.md#ncf-experiments). Gate colors and label positions follow the analysis. CytoGlint recalculates membership and statistics from each target’s events.
- **Share results.** Export plots, population tables, event subsets or reports. Save a project to continue editing later.

The browser and server use builds of the same Rust analysis engine. A plot can display a subset of events for responsiveness. Gate counts use the full analysis population.

## Quick start

| Run CytoGlint | Best for | Get started |
| --- | --- | --- |
| Browser | Local FCS analysis without an account | [Run the web app](#run-the-web-app) |
| Docker Compose | A self-hosted library with separate user spaces, revisions and supported NCF imports | [Start a server](#start-a-server-with-docker-compose) |
| Desktop preview | Local files on macOS or Windows, with an optional server connection | [Build and run the desktop app](desktop/README.md) |

### Start a server with Docker Compose

For a prebuilt Linux/amd64 image, follow the [Docker Hub deployment guide](docs/docker.md#docker-hub-deployment). The [image registry](https://hub.docker.com/r/duansq/cytoglint/tags) publishes `latest` and `sha-<12-character-commit>` tags after the Compose smoke test passes. Pin the verified image digest for production.

To build from source, use Git and Docker with the Compose plugin. Run the following commands for a **new installation**.

```sh
git clone https://github.com/zerostwo/CytoGlint.git
cd CytoGlint
docker compose build web
docker compose run --rm web init admin
docker compose up -d --wait
```

Choose a password when prompted, then sign in at [127.0.0.1:9118](http://127.0.0.1:9118). The default setup listens on loopback and persists data in a named volume. Run `init` only once on an empty volume. For an existing installation, follow the [backup and upgrade instructions](docs/docker.md#operations).

### Run the web app

The development build requires Node.js 24, npm, Python 3.11 or later, a C compiler and stable Rust with rustup. The commands below assume a Linux checkout and run from the repository root.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129 --locked
npm ci
npm run build:engines
npm run dev
```

Open [127.0.0.1:5173](http://127.0.0.1:5173). Try the demo data or open a local FCS file. To generate a sample file, run `python3 scripts/prepare-fixtures.py` and select `fixtures/mock-paired.fcs`. Run `npm run build` to produce the static app in `dist/`.

## Documentation

| Guide | Topics |
| --- | --- |
| [Deployment](docs/docker.md) | Image digests, offline installation, backups and recovery |
| [Hosted service](docs/hosting.md) | Accounts, storage, cloud connectors and server configuration |
| [Data and compatibility](docs/compatibility.md) | FCS and NCF handling, sample replacement, project formats and legacy FlowForge identifiers |
| [Performance](docs/performance.md) | Benchmark methods, datasets and measured timings |
| [Example requests](examples/requests/README.md) | Synthetic calibration examples |

CytoGlint is intended for research. Review candidate population labels and verify gates, counts and transformations against appropriate controls. NCF support covers selected archive layouts and acquisition models. Keep original files and test conversions on copies.

## Development

The [React and TypeScript frontend](src/) runs the [Rust analysis engine](crates/flow-core/) through WebAssembly. The [Python service](server/) manages hosted workspaces. The [Rust CLI](crates/flow-project/) handles project files and source inventories.

After building the engines, run the checks below with [synthetic fixtures](fixtures/README.md).

```sh
python3 scripts/prepare-fixtures.py
npm test
node scripts/test-ncf-identity.mjs
cargo test --workspace --locked
```

See [Contributing](CONTRIBUTING.md) for service tests and pull request guidance. [Report bugs](https://github.com/zerostwo/CytoGlint/issues) with a minimal synthetic example. Keep sample files, project archives, credentials and service state private. Follow the [security policy](SECURITY.md) for sensitive reports.

## License

CytoGlint is distributed under the [GNU General Public License v3.0 only](LICENSE), without warranty. Dependencies retain their own licenses.
