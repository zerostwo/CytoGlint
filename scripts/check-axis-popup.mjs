// node scripts/check-axis-popup.mjs [dist] [output-dir] with local Playwright.
// Exercise the compiled worksheet with an in-memory FCS and its own WASM reader.
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import {syntheticFcs} from "./synthetic-exchange.mjs";

const {chromium} = createRequire(import.meta.url)("playwright");
const dist = resolve(process.argv[2] || "dist");
const out = resolve(process.argv[3] || "output/playwright/axis-popup");
const origin = "http://127.0.0.1:42851";
const marker = "FITC Marker with a very long name";
const pin = fs.readFileSync(new URL("../src/engine-version.ts", import.meta.url), "utf8").match(/"([a-f0-9]+)"/)[1];
const wasm = resolve(dist, "wasm", pin);
const engine = await import(pathToFileURL(resolve(wasm, "flow_core.js")));
await engine.default({module_or_path:fs.readFileSync(resolve(wasm, "flow_core_bg.wasm"))});

// One small panel with W, one long searchable panel with only A/H.
function fixture(long) {
  const {tags,events,bytes} = syntheticFcs({$P4N:"FL1-H", $P3S:marker, $P4S:marker}, !long);
  if (!long) return bytes;
  for (let i=5; i<=14; i++) {
    const p = "$P"+i;
    Object.assign(tags, {[p+"N"]:"FL"+i+"-A",[p+"B"]:32,[p+"E"]:"0,0",[p+"R"]:262144});
  }
  tags.$PAR = 14;
  tags.$ENDDATA = tags.$BEGINDATA + 4*events.length*tags.$PAR-1;
  const text = "!" + Object.entries(tags).flat().join("!") + "!";
  assert.ok(text.length + 58 < tags.$BEGINDATA);
  const data = Buffer.alloc(tags.$ENDDATA+1, 32);
  const offsets = [58, 57+text.length, tags.$BEGINDATA, tags.$ENDDATA, 0, 0];
  data.write("FCS3.1    " + offsets.map(n => String(n).padStart(8)).join("") + text);
  events.forEach((row,j) => {
    for (let i=0; i<tags.$PAR; i++) data.writeFloatLE(row[i] ?? i+j, tags.$BEGINDATA+4*(j*tags.$PAR+i));
  });
  return data;
}

async function check(browser, zh) {
  const analyzer = new engine.Analyzer();
  analyzer.import_fcs("Axes.fcs", fixture(zh));
  const project = analyzer.export_project();
  analyzer.free();
  const page = await browser.newPage({viewport:{width:1320,height:820}, serviceWorkers:"block"});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(2026, 11, 29, zh ? 21 : 12));
  await page.addInitScript(zh => {
    localStorage.setItem("flowforge.locale", zh ? "zh-CN" : "en-US");
    const post = Worker.prototype.postMessage;
    window.axisWrites = 0;
    Worker.prototype.postMessage = function(message, ...rest) {
      if (message.command === "set_plot_axes") window.axisWrites++;
      return post.call(this, message, ...rest);
    };
  }, zh);
  await page.context().route("**/*", route => {
    const u = new URL(route.request().url());
    if (u.origin !== origin || route.request().method() !== "GET") return route.abort();
    if (u.pathname === "/") return route.fulfill({contentType:"text/html",
      body:fs.readFileSync(resolve(dist,"index.html"), "utf8").replace("<head>",
        '<head><meta name="flow-service"><meta name="flow-review">')});
    if (u.pathname === "/review.json") return route.fulfill({contentType:"application/json",body:project});
    if (u.pathname.startsWith("/api/")) return route.fulfill({json:{files:[], saved:[]}});
    return route.fulfill({path:dist + u.pathname});
  });
  await page.goto(origin);
  await page.locator('.ff-studio[data-theme=' + (zh ? "dark" : "light") + ']').waitFor();
  const plot = page.locator(".plot-tile.active");
  const menu = page.locator(".plot-axis-menu");
  const shot = name => menu.screenshot({path:resolve(out, (zh ? "zh-" : "en-")+name+".png")});
  const labels = () => plot.locator(".axis-caption strong").allTextContents();
  const close = async () => {
    await page.keyboard.press("Escape");
    await menu.waitFor({state:"hidden"});
  };
  const width = async () => {
    const box = await menu.boundingBox();
    const screen = page.viewportSize();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= screen.width &&
      box.y + box.height <= screen.height, JSON.stringify({box, screen}));
    assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth), "no horizontal scrolling");
    return box.width;
  };
  await plot.locator(".plot-axis-x:enabled").waitFor();
  const before = await labels();
  assert.match(before[0], /FSC/);
  assert.match(before[1], /SSC/);
  for (const axis of ["x","y"]) {
    const button = plot.locator("button.plot-axis-"+axis);
    const caption = button.locator(".axis-caption");
    await caption.click({button:"right"});
    await menu.waitFor();
    const originalWidth = await width();
    assert.ok(originalWidth < 290, "compact axis popup");
    const heading = axis.toUpperCase() + (zh ? " 轴" : " axis");
    assert.equal(await menu.locator("header").innerText(), heading);
    assert.equal(await menu.locator(".axis-switch").count(), 0);
    const scales = menu.locator(".scale-choices button:visible");
    assert.deepEqual(await scales.evaluateAll(nodes => nodes.map(n => n.dataset.scale)),
      ["linear", "log10", "logicle", "asinh"]);
    assert.ok(await menu.locator(".ff-channel-columns").isVisible());
    assert.ok(await menu.locator('[data-signal="H"]').isVisible());
    assert.equal(await menu.locator('[data-signal="W"]').count(), zh ? 0 : 1);
    assert.ok((await menu.locator('[data-signal="H"]').getAttribute("title")).includes(marker));
    assert.equal(await menu.locator("footer > div button:enabled").count(), 5);
    assert.ok(await menu.locator(".ff-axis-picker :focus").count());
    await shot(axis+"-after");
    if (zh) {
      const search = menu.locator(".ff-axis-picker input");
      await search.press("ArrowUp");
      assert.ok(await menu.locator(".ff-channel-row:last-child button:focus").count());
      assert.ok(await menu.locator(".ff-channel-list").evaluate(el => el.scrollTop > 0));
      await search.fill("FL14-A");
      assert.ok(await menu.locator(".ff-channel-list [data-channel='13']").isVisible());
      assert.equal(await width(), originalWidth);
      await search.fill("");
    }
    const group = menu.locator("header [aria-pressed]");
    await group.click();
    await menu.locator(".axis-search input").fill("FL1-H");
    assert.ok(await menu.locator(".axis-choices button[data-channel='3']").isVisible());
    assert.equal(await scales.count(), 4);
    assert.equal(await width(), originalWidth);
    await group.click();
    await menu.locator(".axis-settings").click();
    const lower = menu.locator('[data-limit-axis="'+axis+'"] .axis-bound-pair input').first();
    assert.ok(await lower.evaluate(el => el.matches(":focus")));
    assert.equal(await width(), originalWidth);
    await shot(axis+"-settings-after");
    // Channel and scale changes must not silently discard a pending range.
    await lower.fill("0");
    assert.ok(await menu.locator(".axis-apply").isEnabled());
    assert.ok(await menu.locator('[data-signal="H"]').isDisabled());
    assert.ok(await scales.first().isDisabled());
    await close();
    assert.ok(await button.evaluate(el => el.matches(":focus")));
    const rect = await button.boundingBox();
    const position = axis === "x" ? {x:rect.width/2,y:3} : {x:rect.width-3,y:rect.height/2};
    await button.click({button:"right",position});
    assert.ok(await menu.locator("button[data-scale]:focus").count());
    assert.ok(await menu.locator(".ff-channel-list").isVisible());
    assert.equal(await width(), originalWidth);
    await page.keyboard.press("Home");
    assert.ok(await menu.locator("[data-scale=linear]:focus").count());
    await page.keyboard.press("F2");
    assert.ok(await lower.evaluate(el => el.matches(":focus")));
    await close();
    assert.deepEqual(await labels(), before);
    console.log(heading, originalWidth + "px", "caption, ticks, grouped search, limits and cancel passed");
  }
  assert.equal(await page.evaluate(() => window.axisWrites), 0);

  const x = plot.locator(".plot-axis-x");
  await x.locator(".axis-caption").click();
  await menu.locator('[data-signal="H"]').click();
  await plot.locator('.plot-axis-x[title*="FL1-H"]:enabled').waitFor();
  await x.press("Shift+F10");
  assert.ok(await menu.locator('[data-signal=H][aria-pressed=true]').count());
  await menu.locator("[data-scale=logicle]").click();
  await plot.locator(".axis-below-x").waitFor();
  await x.press("F2");
  assert.ok(await menu.locator(".axis-bi-editor input").first().isVisible());
  const initialWidth = await width();
  await shot("x-bi");
  await page.setViewportSize({width:320, height:320});
  await page.waitForFunction(() => {
    const rect = document.querySelector(".plot-axis-menu")?.getBoundingClientRect();
    return rect && rect.right <= innerWidth && rect.bottom <= innerHeight;
  });
  assert.equal(await width(), initialWidth);
  await page.waitForFunction(() => {
    const input = document.activeElement;
    const rect = input.getBoundingClientRect();
    return input.closest(".axis-limits") && document.elementFromPoint(rect.x+rect.width/2, rect.y+rect.height/2) === input;
  });
  await shot("x-small");
  await close();
  await page.setViewportSize({width:1320, height:820});
  await x.press("Shift+F10");
  await menu.getByRole("button", {name:zh ? "通道别名…" : "Channel aliases…"}).click();
  await page.locator(".channel-aliases [data-alias-index='3']:focus").waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await page.evaluate(() => window.axisWrites > 0));

  // A histogram's vertical axis offers counts, never a fluorescence transform.
  const y = plot.locator(".plot-axis-y");
  await y.press("Shift+F10");
  await menu.locator("[data-parameter=count]").click();
  await plot.locator('.plot-axis-y:enabled:not([title*="SSC-A"])').waitFor();
  await y.press("Shift+F10");
  await menu.locator("[data-parameter=count][aria-pressed=true]").waitFor();
  assert.equal(await menu.locator(".scale-choices").count(), 0);
  assert.ok(await menu.locator(".axis-settings").isVisible());
  await menu.locator('[data-channel="1"]').click();
  await plot.locator('.plot-axis-y:enabled[title*="SSC-A"]').waitFor();
  assert.deepEqual(errors, []);
  await page.close();
}

fs.mkdirSync(out, {recursive:true});
const browser = await chromium.launch();
try {
  await check(browser, false);
  await check(browser, true);
} finally {
  await browser.close();
}
