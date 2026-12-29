import { packager } from "@electron/packager";
import { Resvg } from "@resvg/resvg-js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import policy from "./policy.cjs";

const root = resolve(import.meta.dirname, "..");
const electronVersion = "45.8.2";
const targets = process.argv.slice(2);
if (!targets.length) targets.push(process.platform + "-" + process.arch);
const output = resolve(process.env.CYTOGLINT_OUTPUT || join(root, "output/desktop"));
const localZips = process.env.ELECTRON_ZIP_DIR;
const hashes = {
  "win32-x64": "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3",
  "darwin-arm64": "4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e",
  "darwin-x64": "5f24b6b10fdc4c40ca1ff4927cc4f7f29a3743f63230a4970d10c282f5b8ab2f",
  "linux-x64": "fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3",
};

async function digest(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

// Render the existing application mark at the resolutions used by Finder and Explorer.
async function icons(folder, source) {
  const png = width => new Resvg(source, { fitTo: { mode: "width", value: width } }).render().asPng();
  function chunk(type, bytes) {
    const header = Buffer.alloc(8);
    header.write(type);
    header.writeUInt32BE(8 + bytes.length, 4);
    return Buffer.concat([header, bytes]);
  }
  const sizes = [16, 32, 64, 128, 256];
  const entries = Buffer.alloc(6 + 16 * sizes.length);
  entries.writeUInt16LE(1, 2);
  entries.writeUInt16LE(sizes.length, 4);
  let offset = entries.length;
  const bitmaps = sizes.map((size, i) => {
    const data = png(size), item = entries.subarray(6 + 16 * i);
    item[0] = item[1] = size % 256;
    item.writeUInt16LE(1, 4);
    item.writeUInt16LE(32, 6);
    item.writeUInt32LE(data.length, 8);
    item.writeUInt32LE(offset, 12);
    offset += data.length;
    return data;
  });
  await writeFile(join(folder, "icon.ico"), Buffer.concat([entries, ...bitmaps]));
  const mac = ["icp4", "icp5", "icp6", "ic07", "ic08", "ic09", "ic10"];
  await writeFile(join(folder, "icon.icns"), chunk("icns", Buffer.concat(
    mac.map((key, i) => chunk(key, png(16 * 2 ** i))))));
}

const work = await mkdtemp(join(tmpdir(), "cytoglint-desktop-"));
try {
  const dir = join(work, "app"), web = join(dir, "web");
  const { version } = JSON.parse(await readFile(join(root, "package.json")));
  const { ENGINE_VERSION: pin } = await import("../src/engine-version.ts");
  const wasm = "wasm/" + pin;
  if (!/^[a-f0-9]{12}$/.test(pin) ||
      !(await digest(join(root, "public", wasm, "flow_core_bg.wasm"))).startsWith(pin))
    throw new Error("Rebuild the browser engine first");
  // Vite never copies the whole public directory or any pre-existing dist.
  await build({ root, envDir: false, publicDir: false, build: { outDir: web } });
  for (const file of await readdir(join(web, "assets"))) {
    const relative = "assets/" + file;
    if (policy.resource(policy.local + "/" + relative) !== relative)
      throw new Error("Unsupported web asset: " + file);
  }
  await mkdir(join(web, wasm), { recursive: true });
  for (const file of ["favicon.svg", wasm + "/flow_core.js", wasm + "/flow_core_bg.wasm"])
    await cp(join(root, "public", file), join(web, file));
  for (const file of ["policy.cjs", "main.cjs"])
    await cp(join(import.meta.dirname, file), join(dir, file));
  await cp(join(import.meta.dirname, "connect.html"), join(web, "connect.html"));
  await cp(join(root, "LICENSE"), join(dir, "LICENSE"));
  await writeFile(join(dir, "package.json"), JSON.stringify({
    name: "cytoglint", productName: "CytoGlint", author: "CytoGlint contributors", version, main: "main.cjs", license: "GPL-3.0-only",
  }));
  await icons(work, await readFile(join(web, "favicon.svg")));
  for (const target of targets) {
    if (!Object.hasOwn(hashes, target)) throw new Error("Unsupported target " + target);
    const [platform, arch] = target.split("-");
    if (localZips && await digest(join(localZips, "electron-v" + electronVersion + "-" + target + ".zip")) !== hashes[target])
      throw new Error("Incorrect Electron archive: " + target);
    const [folder] = await packager({
      dir, name: "CytoGlint", out: output, appBundleId: "org.cytoglint.workbench",
      electronVersion, electronZipDir: localZips, platform, arch, appVersion: version,
      icon: join(work, "icon"), asar: true, prune: false, overwrite: false,
    });
    if (!folder) throw new Error("Choose a fresh CYTOGLINT_OUTPUT directory");
    if (platform === "darwin") {
      const bundle = join(folder, "CytoGlint.app");
      if (process.platform === "darwin")
        execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle]);
      else execFileSync(process.env.RCODESIGN || "rcodesign", ["sign", "-C", "/dev/null", bundle]);
    }
    console.log(target, folder, "engine", pin);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
