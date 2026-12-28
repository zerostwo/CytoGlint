// Build the browser and hosted analysis engines from the same locked Rust sources.
// Requires the wasm32-unknown-unknown target and a matching wasm-bindgen-cli.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const bindgen = process.env.WASM_BINDGEN || "wasm-bindgen";
const target = "wasm32-unknown-unknown";
const digest = data => createHash("sha256").update(data).digest("hex");
// Panic locations in dependencies can otherwise embed absolute build paths.
const cargoHome = resolve(root, process.env.CARGO_HOME || join(homedir(), ".cargo"));
const inherited = process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f")
  ?? process.env.RUSTFLAGS?.trim().split(/\s+/) ?? [];
const rustflags = [
  ...inherited.filter(Boolean),
  `--remap-path-prefix=${root}=.`,
  `--remap-path-prefix=${cargoHome}=cargo`,
].join("\x1f");
const run = (command, args) => execFileSync(command, args, {
  env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: rustflags },
  cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 16 * 1024 * 1024,
});

const lock = readFileSync(join(root, "Cargo.lock"), "utf8");
const version = lock.match(/^name = "wasm-bindgen"\r?\nversion = "([^"]+)"/m)?.[1];
if (!version) throw new Error("Missing wasm-bindgen version in Cargo.lock");
const hint = `cargo install wasm-bindgen-cli --version ${version} --locked`;
let installed;
try {
  installed = run(bindgen, ["--version"]).trim().split(/\s+/)[1];
} catch (error) {
  throw new Error(`Cannot run ${bindgen}. Install the required tool with ${hint}`, { cause: error });
}
if (installed !== version) throw new Error(`Found wasm-bindgen ${installed}. Run ${hint}`);

function build(feature, output) {
  // Read Cargo's actual artifact path so custom target directories also work.
  const messages = run("cargo", [
    "build", "--locked", "--release", "--target", target,
    "--package", "flow-core", "--lib", "--features", feature, "--message-format=json-render-diagnostics",
  ]);
  const wasmPath = messages.trim().split("\n")
    .map(line => JSON.parse(line))
    .find(msg => msg.reason === "compiler-artifact" && msg.target.name === "flow_core")
    ?.filenames.find(path => path.endsWith(".wasm"));
  if (!wasmPath) throw new Error(`Missing flow-core artifact for ${feature}`);
  run(bindgen, [wasmPath, "--target", "web", "--out-dir", output, "--out-name", "flow_core"]);
  const js = readFileSync(join(output, "flow_core.js"));
  const wasm = readFileSync(join(output, "flow_core_bg.wasm"));
  if (!WebAssembly.validate(wasm)) throw new Error(`Invalid WASM for ${feature}`);
  return { js, wasm, checksums: { js: digest(js), wasm: digest(wasm) } };
}

function write(file, bytes) {
  const dest = join(root, file);
  mkdirSync(dirname(dest), { recursive: true });
  const temp = dest + ".tmp-" + process.pid;
  try {
    writeFileSync(temp, bytes, { flag: "wx" });
    renameSync(temp, dest);
  } finally {
    rmSync(temp, { force: true });
  }
}

function install(dir, engine) {
  write(join(dir, "flow_core.js"), engine.js);
  write(join(dir, "flow_core_bg.wasm"), engine.wasm);
  console.log(dir, engine.checksums);
}

const work = mkdtempSync(join(tmpdir(), "cytoglint-wasm-"));
try {
  const server = build("server-channels", join(work, "server"));
  const browser = build("wasm", join(work, "browser"));
  const pin = browser.checksums.wasm.slice(0, 12);
  install("server/gate-engine", server);
  write("server/gate-engine/checksums.json", JSON.stringify(server.checksums, null, 2) + "\n");
  install("public/wasm/" + pin, browser);
  write("src/engine-version.ts", `export const ENGINE_VERSION = "${pin}";\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
