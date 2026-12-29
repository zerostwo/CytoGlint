// Playwright Electron integration check. Run with a disposable profile and a synthetic FCS.
const { _electron } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

async function main() {
  const executablePath = path.resolve(process.argv[2]);
  const fixture = path.join(__dirname, "../fixtures/mock-paired.fcs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cytoglint-test-"));
  const output = path.join(temp, "saved.flowforge.json");
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<title>Test</title><main>Connected</main>");
  });
  let app;
  try {
    app = await _electron.launch({
      executablePath, args: ["--user-data-dir=" + temp, "--lang=en-US"],
      env: { ...process.env, LANG: "en_US.UTF-8" },
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
    page.setDefaultTimeout(12000);
    const button = name => page.getByRole("button", { name, exact: true });
    const plots = page.locator(".plot-tile");
    await plots.first().locator("canvas").first().waitFor();
    assert.deepEqual(await page.evaluate(() => [
      isSecureContext, typeof require, typeof process, location.origin,
    ]), [true, "undefined", "undefined", "cytoglint://app"]);

    const pick = async (name, file) => {
      const chooser = page.waitForEvent("filechooser");
      await button(name).click();
      await (await chooser).setFiles(file);
    };
    await pick("Import FCS", fixture);
    await page.locator("dialog.fcs-import footer button[title]").click();
    const tile = plots.nth(1);
    const canvas = tile.locator("canvas").first();
    await canvas.waitFor();
    await page.locator('button[data-draw=rectangle]').click();
    const h = await tile.locator(".plot-axis-x").boundingBox();
    const v = await tile.locator(".plot-axis-y").boundingBox();
    const move = (x, y) => page.mouse.move(h.x + h.width*x, v.y + v.height*y, {steps: 10});
    await move(.23, .25);
    await page.mouse.down();
    await move(.77, .81);
    await page.mouse.up();
    const marked = tile.locator('canvas[aria-description^="P1"]');
    await marked.first().waitFor();
    const caption = await canvas.getAttribute("aria-description");
    assert.match(caption, /^P1 .*%$/);
    await app.evaluate(({ session }, file) => {
      session.fromPartition("persist:workbench").once("will-download", (_, item) => {
        item.setSavePath(file);
        item.once("done", (_, state) => { globalThis.testDownloadState = state; });
      });
    }, output);
    await button("Save project").click();
    for (let i = 0; i < 100 && !(await app.evaluate(() => globalThis.testDownloadState)); i++)
      await page.waitForTimeout(80);
    assert.equal(await app.evaluate(() => globalThis.testDownloadState), "completed");
    const project = JSON.parse(fs.readFileSync(output, "utf8"));
    assert.equal(project.session.samples[1].gates.length, 1);

    // Remove the gate first so a failed restore cannot accidentally pass.
    await button("Undo edit").click();
    await marked.first().waitFor({ state: "detached" });
    await pick("Open project", output);
    await button("Replace").click();
    await marked.first().waitFor();
    assert.equal(await canvas.getAttribute("aria-description"), caption);

    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + server.address().port;
    const formWindow = app.waitForEvent("window");
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu().items.find(i => i.label === "File").submenu.items[1].click();
    });
    const form = await formWindow;
    await form.locator("input").fill(origin);
    const connected = app.waitForEvent("window");
    await form.locator("button").click();
    const child = await connected;
    await child.getByText("Connected").waitFor();
    assert.equal(await child.evaluate(() => location.origin), origin);
    assert.equal(await child.evaluate(() => typeof require), "undefined");
    assert.equal(await child.evaluate(() => window.open("https://example.invalid/") === null), true);
    assert.deepEqual(errors, []);
    console.log("PASS: local import, gate, save, undo, restore", caption, "and isolated server window");
  } finally {
    server.close();
    if (app) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
      await app.close().catch(() => {});
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
