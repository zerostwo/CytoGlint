FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node

FROM rust:1.100.1-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d AS rust
WORKDIR /build
ENV CARGO_BUILD_JOBS=4
COPY Cargo.lock ./

FROM rust AS bindings
RUN rustup target add wasm32-unknown-unknown
RUN version="$(awk -F'"' '/^name = "wasm-bindgen"$/ {getline; print $2; exit}' Cargo.lock)" && \
    test -n "$version" && cargo install wasm-bindgen-cli --version "=$version" --locked

FROM rust AS native
COPY Cargo.toml ./
COPY crates/ crates/
COPY scripts/ scripts/
RUN mkdir -p server/ncf && bash scripts/build-server.sh

FROM bindings AS engines
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY Cargo.toml ./
COPY crates/ crates/
COPY scripts/build-engines.mjs scripts/
RUN node scripts/build-engines.mjs

FROM node AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts ./
COPY src/ src/
COPY public/ public/
COPY --from=engines /build/public/wasm/ public/wasm/
COPY --from=engines /build/src/engine-version.ts src/
RUN npm run build

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
# The isolated NCF worker runs /usr/bin/python3 -I, outside the web app's venv.
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates python3-venv python3-numpy && \
    rm -rf /var/lib/apt/lists/* && /usr/bin/python3 -I -c 'import numpy' && \
    python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    FLOW_STATE=/var/lib/cytoglint FLOW_ROOT=/input FLOW_SYNC=0 FLOW_PORT=9118 \
    FLOW_DIST=/opt/cytoglint/dist FLOW_CLI=/usr/local/bin/flow-project \
    FLOW_COMPUTE_NODE=/usr/local/bin/node
WORKDIR /opt/cytoglint/server
COPY server/requirements.txt ./
RUN pip install --no-cache-dir --only-binary=:all: -r requirements.txt && pip check
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=native /build/target/release/flow-project /usr/local/bin/flow-project
COPY --from=native /build/server/ ./
COPY --from=engines /build/server/gate-engine/ gate-engine/
COPY --from=frontend /build/dist/ ../dist/
COPY server/ ./
COPY LICENSE ../
COPY docker/check_runtime.py ./
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/cytoglint
RUN node --version && chmod -R u=rwX,go=rX /opt/cytoglint && \
    mkdir /input && install -d -m 700 -o 10001 -g 10001 "$FLOW_STATE"
USER 10001:10001
EXPOSE 9118
HEALTHCHECK --interval=20s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import http.client, os; c=http.client.HTTPConnection('127.0.0.1',9118,timeout=3); c.request('GET','/login',headers={'Host':'127.0.0.1:'+os.environ['FLOW_PORT']}); exit(c.getresponse().status != 200)"
ENTRYPOINT ["/usr/local/bin/cytoglint"]
CMD ["serve"]
