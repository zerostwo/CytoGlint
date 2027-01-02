// Exercise the built hosted client in Chromium. Only generated files in a
// new private directory are accepted. No connection to a running service.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream, mkdtempSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const { chromium } = createRequire(import.meta.url)("playwright");
const fixtures = {
  smoke: [6, 250000, 2],
  plate: [96, 3000000, 2],
  twin: [2, 50000000, 2],
  wide: [96, 1250000, 24],
};
const [name = "smoke", engine = "browser"] = process.argv.slice(2);
assert(Object.hasOwn(fixtures, name), "Expected smoke, plate, twin or wide");
assert(["browser", "server"].includes(engine), "Expected browser or server");
const [wells, events, channels] = fixtures[name];
const python = process.env.PYTHON || "python3";
const work = mkdtempSync(join(tmpdir(), "cytoglint-test-"));
const file = name + ".ncf";
const path = join(work, file);
const password = randomUUID();
const env = {
  PATH: process.env.PATH,
  HOME: work,
  FLOW_STATE: join(work, "state"),
  FLOW_DIST: resolve(process.env.DIST_DIR || "dist"),
  FLOW_CLI: resolve(process.env.TEST_CLI || "target/release/flow-project"),
  FLOW_SYNC: "0",
  FLOW_PACK_LOCAL: "1",
  FLOW_COMPUTE_NODE: engine === "server" ? process.execPath : "",
};
const serve = `
import logging, os, sys, threading
from pathlib import Path
from werkzeug.serving import make_server
sys.path.insert(0, str(Path("server").resolve()))
import members
os.umask(0o077)
members.bootstrap(Path(os.environ["FLOW_STATE"]), "local-test", sys.stdin.readline().strip())
import app
logging.getLogger("werkzeug").setLevel(logging.ERROR)
with make_server("127.0.0.1", 0, app.app, threaded=True) as server:
    os.environ["FLOW_PORT"] = str(server.server_port)
    print(server.server_port, flush=True)
    def stop_on_eof():
        sys.stdin.read()
        server.shutdown()
    threading.Thread(target=stop_on_eof, daemon=True).start()
    server.serve_forever()
`;
let host, browser;
try {
  for (const f of [env.FLOW_CLI, join(env.FLOW_DIST, "index.html")]) assert(statSync(f).isFile());
  execFileSync(
    python,
    [
      "-B",
      "scripts/synthetic-hosted-ncf.py",
      path,
      "--wells",
      String(wells),
      "--events",
      String(events),
      "--channels",
      String(channels),
    ],
    { env, stdio: "inherit" },
  );
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const digest = hash.digest("hex");

  host = spawn(python, ["-B", "-c", serve], { env, stdio: ["pipe", "pipe", "inherit"] });
  host.stdin.write(password + "\n");
  const lines = createInterface({ input: host.stdout });
  const port = (await lines[Symbol.asyncIterator]().next()).value;
  assert.match(port || "", /^\d+$/, "Isolated server did not start");
  const origin = "http://127.0.0.1:" + port;
  browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
  const page = await browser.newPage({ locale: "en-US", viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(90000);
  const errors = [],
    reads = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    const route = new URL(request.url()).pathname;
    if (route.startsWith("/api/sample/") || route === "/api/compute/open")
      reads.push(route.split("/").at(-1));
  });
  const library = () =>
    page.evaluate(async () => {
      const res = await fetch("/api/library", {
        headers: { "X-Flow-Client": "ff174-r1", "X-Flow-Space": "owner" },
      });
      if (!res.ok) throw Error("Library " + res.status);
      return res.json();
    });
  const check = async (saved = true) => {
    await page.locator(".workbench,.cg-opening [role=alert]").first().waitFor();
    assert.equal(
      await page.locator(".workbench").count(),
      1,
      (await page.locator("body").innerText()).slice(0, 250),
    );
    const row = page.locator('.gm-name[title="Low"]').locator("xpath=ancestor::tr");
    await row.waitFor({ state: "attached" });
    const cells = await row.locator("td").allTextContents();
    const count = (events / 2).toLocaleString("en-US");
    assert.equal(cells.filter((s) => s === count).length, saved ? 2 : 1);
    assert(cells.includes("50%"));
  };
  await page.goto(origin + "/login");
  await page.fill("input[name=username]", "local-test");
  await page.fill("input[name=password]", password);
  await page.click("button[type=submit]");
  await page.locator(".owner-profile").waitFor();
  const start = performance.now();
  await page.locator(".space-browser input[type=file]").setInputFiles(path);
  await page
    .locator('.space-row button[title="' + file + '"],.ff-main [role=alert]')
    .first()
    .waitFor({ timeout: 300000 });
  const uploaded = performance.now();
  const entry = (await library()).files.find((x) => x.path === file);
  assert.equal(entry?.digest, digest);
  assert.equal(entry.size, statSync(path).size);
  assert.equal(entry.samples.length, wells);
  const args = new URLSearchParams({ ncf: entry.id, sha: digest, sd: "1" });
  // Smoke is intentionally small enough to allow a combined open.
  if (name === "smoke") args.set("engine", engine);
  const opening = performance.now();
  await page.goto(origin + "/?" + args);
  await check();
  const ready = performance.now();
  assert.deepEqual(reads, [engine === "server" ? "open" : "1"]);
  const last = String.fromCharCode(65 + Math.floor((wells - 1) / 12)) + (1 + ((wells - 1) % 12));
  await page.locator('.ncf-map button[data-well="' + last + '"]').click();
  await page.waitForFunction(
    (n) => new URL(location.href).searchParams.get("sd") === String(n),
    wells,
  );
  await check();
  const title = "Verified " + last;
  await page.keyboard.press("Control+s");
  const dialog = page.locator("dialog[open]").filter({ hasText: "Version name" });
  await dialog.locator("input").fill(title);
  await dialog.locator("button[type=submit]").click();
  await page.waitForFunction(() => document.body.innerText.includes("Version saved"));
  const version = (await library()).saved.find((x) => x.name === title);
  assert.equal(version.sources.length, 1);
  assert.equal(version.sources[0].sha, digest);
  assert.equal(version.sources[0].sample, String(wells));
  if (engine === "server") {
    assert.equal(new URL(page.url()).searchParams.get("revision"), version.id);
    await page.reload();
    await check();
  }
  await page.goto(origin + "/");
  await page.locator('button[title="Saved versions"]').click();
  const item = page.locator(".ff-versions article").filter({ hasText: title });
  await item
    .getByRole("button", { name: engine === "server" ? "Restore in browser" : "Restore version" })
    .click();
  await check(false);
  if (name === "smoke") {
    // Keep a real autosave request in flight until a different well is
    // interactive. This exercises the race even on very fast machines.
    await page.addInitScript(() => {
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (window.holdDraft && ["export_draft", "stage_draft"].includes(message?.command)) {
          window.holdDraft = false;
          window.releaseDraft = () => send.call(this, message, ...rest);
          return;
        }
        return send.call(this, message, ...rest);
      };
    });
    await page.goto(origin + "/?" + args);
    await check();
    const gate = page.locator('.gm-name[title="Low"]');
    if (!(await gate.isVisible()))
      await page.locator("#gate-manager header").getByText("Gate Manager", { exact: true }).click();
    await page.evaluate(() => { window.holdDraft = true; });
    await gate.locator("button.table-link").press("F2");
    await gate.locator("input").fill("Saved while switching");
    await gate.locator("input").press("Enter");
    await page.waitForFunction(() => !!window.releaseDraft, null, { timeout: 10000 });
    await page.locator('.ncf-map button[data-well="A2"]').click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("sd") === "2", null, { timeout: 10000 });
    await check();
    const committed = page.waitForResponse((r) =>
      new URL(r.url()).pathname === "/api/progress" && r.request().method() === "POST",
    );
    await page.evaluate(() => window.releaseDraft());
    const head = await (await committed).json();
    assert.equal(head.sources[0].sample, "1");
    assert.equal(head.sources[0].sha, digest);
    await page.locator('.ncf-map button[data-well="A1"]').click();
    await page.locator('.gm-name[title="Saved while switching"]').waitFor({ state: "attached" });
    await page.locator(".ff-save[data-progress=saved]").waitFor();
    // A resident switch with no outstanding export or displacement must
    // preserve edits without re-reading the sample or disabling the plate.
    const readsBeforeReturn = reads.length;
    const progressBeforeReturn = (await library()).progress.map((row) => row.id).sort();
    await page.evaluate(() => {
      window.plateLocks = 0;
      window.plateProbe = new MutationObserver((changes) => {
        window.plateLocks += changes.length;
      });
      window.plateProbe.observe(document.querySelector(".ncf-map"), {
        subtree: true, attributes: true, attributeFilter: ["disabled"],
      });
    });
    await page.locator('.ncf-map button[data-well="A2"]').click();
    await page.locator('.ncf-map button[data-well="A2"][aria-current=true]').waitFor();
    await check();
    await page.locator('.ncf-map button[data-well="A1"]').click();
    await page.locator('.gm-name[title="Saved while switching"]').waitFor({ state: "attached" });
    await page.locator(".ff-save[data-progress=saved]").waitFor();
    assert.equal(reads.length, readsBeforeReturn);
    assert.deepEqual((await library()).progress.map((row) => row.id).sort(), progressBeforeReturn);
    assert.equal(await page.evaluate(() => {
      window.plateProbe.disconnect();
      return window.plateLocks;
    }), 0);
  }
  if (name === "smoke" && engine === "server") {
    // Exercise both rejection paths without occupying anyone else's pool.
    await page.goto(origin + "/");
    await page.locator(".owner-profile").click();
    await page.locator("select[name=ncfOpening]").selectOption("single");
    await page.keyboard.press("Escape");
    args.delete("engine");
    await page.route("**/api/compute/open", (route) => {
      if (route.request().postDataJSON().revision) {
        return route.fulfill({
          status: 200,
          headers: { "X-Flow-Session": "0".repeat(32) },
          contentType: "application/json",
          body: "null",
        });
      }
      return route.fulfill({ status: 429, json: { error: "Capacity reached" } });
    });
    reads.length = 0;
    await page.goto(origin + "/?" + args);
    await check();
    assert.deepEqual(reads, ["open", "1"]);
    for (const extra of [{ engine: "server" }, { sd: String(wells), revision: version.id }]) {
      const request = new URLSearchParams({ ...Object.fromEntries(args), ...extra });
      reads.length = 0;
      await page.goto(origin + "/?" + request);
      await page.locator(".cg-opening [role=alert]").waitFor();
      assert.deepEqual(reads, ["open"]);
    }
  }
  if (name === "smoke" && engine === "browser") {
    // A cold re-entry must not supersede the autosave of an evicted well.
    await page.goto(origin + "/?" + args);
    await check();
    const edit = async (title) => {
      const gate = page.locator('.gm-name[title="Low"]');
      if (!(await gate.isVisible()))
        await page
          .locator("#gate-manager header")
          .getByText("Gate Manager", { exact: true })
          .click();
      const saved = page.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/progress" && r.request().method() === "POST",
      );
      await gate.locator("button.table-link").press("F2");
      await gate.locator("input").fill(title);
      await gate.locator("input").press("Enter");
      const reply = await saved;
      assert(reply.ok());
      await page.locator(".ff-save[data-progress=saved]").waitFor();
      return reply.json();
    };
    const first = await edit("Low before switching");
    for (const sd of [2, 3, 4, 5, 6, 1]) {
      await page.locator('.ncf-map button[data-well="A' + sd + '"]').click();
      await page.waitForFunction(
        (n) => new URL(location.href).searchParams.get("sd") === String(n),
        sd,
      );
    }
    await check();
    const later = await edit("Low after reopening");
    assert.notEqual(first.key, later.key);
    assert((await library()).progress.some((item) => item.id === first.id));
  }
  assert.deepEqual(errors, []);
  console.log({
    name,
    engine,
    wells,
    events,
    channels,
    uploadMs: Math.round(uploaded - start),
    openMs: Math.round(ready - opening),
    savedWell: last,
    restoredCount: events / 2,
  });
} finally {
  try {
    await browser?.close();
  } finally {
    if (host?.pid && host.exitCode === null && host.signalCode === null) {
      const stopped = once(host, "exit");
      host.stdin.end();
      await stopped;
    }
    rmSync(work, { recursive: true, force: true });
  }
}
