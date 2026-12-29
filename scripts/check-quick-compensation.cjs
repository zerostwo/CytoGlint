// Run with a local Playwright installation. No network or real samples are used.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs"), {resolve} = require("node:path"), {pathToFileURL} = require("node:url");
const dist = resolve(process.argv[2] || "dist");
async function fixture() {
  const pin = fs.readFileSync(resolve("src/engine-version.ts"), "utf8").match(/"([\da-f]+)"/)[1];
  const dir = resolve(dist, "wasm", pin);
  const engine = await import(pathToFileURL(resolve(dir, "flow_core.js")));
  await engine.default({module_or_path: fs.readFileSync(resolve(dir, "flow_core_bg.wasm"))});
  const a = new engine.Analyzer();
  const run = (name, payload) => JSON.parse(a.dispatch(name, JSON.stringify(payload)));
  const w = run("demo", {events:10000});
  // Both earlier plots have a selected gate, and neither uses the target
  // detector. Their event layer, outlines, handles and labels must stay put.
  const gate = (plot, name, parent_id=null) => run("add_gate", {name,parent_id,plot_id:plot.active_plot_id,
    shape:{type:"rectangle",x_min:1,x_max:6,y_min:1,y_max:5.5}});
  const firstGate = gate(w, "First").gates[0];
  const parent = process.argv.includes("--child") ? firstGate.id : null;
  gate(run("create_plot", {name:"Plot 2",kind:"scatter",settings:{...w.settings,x:0,y:2},
    population_gate_id:parent, axis_initialization:"explicit"}), "Second", parent);
  const plot = run("create_plot", {name:"Plot 3", kind:"scatter", settings:{...w.settings,x:2,y:3,
    x_transform:{type:"linear"}, y_transform:{type:"linear"}}, axis_initialization:"explicit"});
  const gated = run("add_gate", {name:"Gate 1",parent_id:null,plot_id:plot.active_plot_id,
    shape:{type:"rectangle",x_min:0,x_max:33500,y_min:0,y_max:32000}});
  if(parent) {
    assert.equal(gated.gates[1].parent_id,parent);
    assert.ok(gated.gates[1].count>0 && firstGate.count<10000);
  }
  const {encodeWebProject,presentationFor} = await import("../src/project-presentation.ts");
  const gateStyles={version:1,priorities:[],gates:gated.gates.slice(0,2).map((g,i)=>({
    sample:gated.active_id, gate:g.id, style:{color:i?"#ac3322":"#241677",colorMembers:true},
  }))};
  // Exercise both the ordinary selected gate and explicit event coloring.
  const project=zh ? encodeWebProject(a.export_project(),presentationFor(gated,{gateStyles})) : a.export_project();
  a.free();
  return {project, gated, plot};
}

const origin = "http://127.0.0.1:42297";
const out = resolve(process.argv[3] || "output/playwright/quick-compensation");
const zh = process.argv.includes("--zh");
const tile = ".plot-tile.active ";
const bar = tile + ".quick-slider.vertical ";
const track = bar + ".quick-track";
(async () => {
  fs.mkdirSync(out, {recursive:true});
  const {project, gated, plot} = await fixture();
  // All events, linear axes, identity post gain, one spillover coefficient.
  const raw = plot.plot.points;
  assert.equal(raw.length, 10000);
  const expected = pct => raw.filter(([x,y]) => {
    const corrected = y - pct * x / 100;
    return x >= 0 && x <= 33500 && corrected >= 0 && corrected <= 32000;
  }).length;
  assert.equal(gated.gates[2].count, expected(0));
  const errors = [];
  const browser = await chromium.launch();
  const p = await browser.newPage({viewport:{width:1360,height:810},serviceWorkers:"block"});
  const l = selector => p.locator(selector);
  const settle = () => p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const shot = name => p.screenshot({path:resolve(out,name+".png")});
  const value = async () => Number(await l(track).getAttribute("aria-valuenow"));
  const until = async (pct,preview) => {
    const count = expected(pct);
    await p.waitForFunction(({track,pct,count,preview}) => {
      const q = s => document.querySelector(s);
      const label = q(".plot-tile.active canvas")?.getAttribute("aria-description") || "";
      return +q(track)?.ariaValueNow === pct && !!q(".quick-reading") === preview &&
        (!preview || q(".quick-preview-status.pending > b")?.textContent.endsWith("%")) &&
        label.includes((count/100).toFixed(1).replace(/\.0$/, "")+"%") &&
        parseFloat(document.querySelectorAll(".experiment-gate small")[2]?.textContent)===Number((count/100).toFixed(1)) &&
        q(".gate-manager")?.innerText.replaceAll(",","").includes(String(count));
    }, {track,pct,count,preview});
    await settle();
  };
  const checkScatter = async pct => {
    const result = await p.evaluate(()=>window.solution);
    assert.ok(Math.abs(result.pct-pct)<1e-6);
    assert.equal(result.count,expected(pct));
    assert.equal(result.points.length,raw.length);
    for (let i=0;i<raw.length;i++) {
      const [x,y] = raw[i], [actualX,actualY] = result.points[i];
      assert.ok(Math.abs(actualX-x)<.01 && Math.abs(actualY-(y-pct*x/100))<.01,
        "scatter projection mismatch at event "+i);
    }
  };
  try {
    p.setDefaultTimeout(8000);
    p.on("pageerror", e => errors.push(e.message));
    // Review projects deliberately ignore saved themes. Exercise Auto at noon and night.
    await p.clock.setFixedTime(new Date(2026,11,29,zh ? 21 : 12));
    await p.addInitScript(zh => {
      localStorage.setItem("flowforge.locale",zh ? "zh-CN" : "en-US");
      window.commands = [];
      // Record controls actually drawn, including a temporary disappearance
      // with an unchanged selected_gate_id and unchanged ARIA attributes.
      const handles=new WeakMap(), ctx=CanvasRenderingContext2D.prototype;
      const clear=ctx.clearRect, stroke=ctx.strokeRect;
      ctx.clearRect=function(...args) {
        handles.set(this.canvas,0);
        return clear.apply(this,args);
      };
      ctx.strokeRect=function(x,y,w,h) {
        if (w===6 && h===6) handles.set(this.canvas,(handles.get(this.canvas)??0)+1);
        return stroke.call(this,x,y,w,h);
      };
      window.grips=c=>handles.get(c);
      const post = Worker.prototype.postMessage, seen = new WeakSet();
      Worker.prototype.postMessage = function(m,...rest) {
        if (!seen.has(this)) {
          seen.add(this);
          this.addEventListener("message", ({data}) => {
            const w = data.result?.workspace ?? data.result;
            if (!w?.plot_views) return;
            const model = w.samples.find(s => s.id === w.active_id)?.compensation_state;
            const view = w.plot_views.find(v => v.id === w.active_plot_id);
            if (model && view?.data.points) {
              window.solution = {pct:model.matrix[model.channels.indexOf(3)][model.channels.indexOf(2)]*100,
                points:view.data.points, count:w.gates[2]?.count};
            }
          });
        }
        if (m.command) window.commands.push(m.command);
        return post.call(this,m,...rest);
      };
    }, zh);
    await p.context().route("**/*", r => {
      const u = new URL(r.request().url());
      if (u.origin !== origin || r.request().method() !== "GET") return r.abort();
      if (u.pathname === "/") return r.fulfill({contentType:"text/html",body:
        fs.readFileSync(dist+"/index.html","utf8").replace("<head>",
          '<head><meta name="flow-service" content="1"><meta name="flow-review" content="1">')});
      if (u.pathname === "/review.json") return r.fulfill({contentType:"application/json",body:project});
      if (u.pathname.startsWith("/api/")) return r.fulfill({json:{files:[],saved:[],space:{used:0,quota:1e8,folders:[],providers:{}}}});
      return r.fulfill({path:dist+u.pathname});
    });
    await p.goto(origin+"/");
    await l(tile+"canvas").first().waitFor();
    await l(zh ? ".ff-studio[data-theme=dark]" : ".ff-studio[data-theme=light]").waitFor();
    assert.equal(await p.evaluate(() => getComputedStyle(document.documentElement).overscrollBehavior), "none");
    await l("#experiment-manager .sample-expander").click();
    await l("summary[data-tree-analysis]").click();
    await l(".experiment-gate small").nth(2).waitFor();
    await l(tile+".ps-toggle").click();
    await l(tile+".ps-grid.expanded .ps-scroll").waitFor();
    const dock = l("#gate-manager .dock-heading button");
    await dock.first().click();
    await dock.filter({hasText:zh ? "门管理" : "Gate Manager"}).click();
    await settle();
    await p.evaluate(() => {
      const q = s => document.querySelector(s);
      const names = [".workbench-body","#experiment-manager",".plots-grid",".plot-tile.active canvas",
        ".plot-tile.active .plot-axis-x",".plot-tile.active .plot-axis-y",".gate-manager"];
      window.layout = () => names.map(s => {
        const {x,y,width,height} = q(s).getBoundingClientRect();
        return [x,y,width,height];
      });
      const workbench=q(".workbench"), canvas=q(".plot-tile.active canvas");
      const treeText=()=>q("#experiment-manager").innerText.replace(/[\d.,]+%/g,"%");
      const tree=treeText();
      window.baseline=layout();
      const ref=JSON.stringify(baseline);
      const earlier=[...document.querySelectorAll(".plot-tile")].slice(0,2)
        .flatMap(t=>Array.from(t.querySelectorAll(".plot-frame > canvas")));
      const original=earlier.map(c=>c.getContext("2d").getImageData(0,0,c.width,c.height).data);
      const intact=(c,i)=>{
        if (!c.isConnected) return false;
        const data=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
        if (data.length!==original[i].length) return false;
        for(let j=0;j<data.length;j++) if(data[j]!==original[i][j]) return false;
        return true;
      };
      window.frames=[];
      window.collect=()=>{
        frames.push({grips:earlier.filter(c=>c.matches(".gate-overlay")).map(grips),
          intact:earlier.map(intact),time:Math.round(performance.now()),label:canvas.getAttribute("aria-description"),
          stable:workbench===q(".workbench") && document.querySelectorAll(".workbench").length===1 &&
            canvas===q(".plot-tile.active canvas") && treeText()===tree &&
            JSON.stringify(layout())===ref});
        window.tick=requestAnimationFrame(collect);
      };
      collect();
    });
    const pixels = () => l(tile+"canvas").first().evaluate(c=>c.toDataURL());
    const initial = await pixels();
    await shot("off");
    const toggle = async () => {await l(".toggle-bars").click();await settle();};
    await toggle();
    await until(0,false);
    assert.ok(initial === await pixels(), "toggle changed the canvas pixels");
    await shot("on");
    await l(tile+".quick-switch").click();
    assert.ok(await l(tile+".tile-maximize").isVisible());
    await l(tile+".quick-switch").click();
    const thumb = await l(bar+".quick-thumb").boundingBox();
    const x=thumb.x+thumb.width/2, y=thumb.y+thumb.height/2;
    await p.mouse.move(x,y);
    await p.mouse.down();
    await p.mouse.move(x,y+13,{steps:7});
    const start = await value();
    assert.ok(start>0);
    await until(start,true);
    assert.equal(await l(bar+".quick-readout b").innerText(), start+"%");
    assert.ok(!await l(bar+".quick-number input").isVisible());
    await checkScatter(start);
    const previous = await pixels();
    assert.ok(previous !== initial,"preview did not redraw the scatter");
    assert.equal(await l(tile+".ps-grid tbody tr[aria-hidden=true]").count(),0);
    assert.ok((await l(tile+".ps-grid tbody").innerText()).replaceAll(",","").includes(String(expected(start))));
    await shot("drag");
    const first = await p.evaluate(()=>frames.length);
    await p.mouse.move(x,y+32,{steps:36});
    const last = await p.evaluate(()=>frames.length);
    const end = await value();
    assert.ok(end>start);
    await until(end,true);
    assert.equal(await l(bar+".quick-readout b").innerText(), end+"%");
    await checkScatter(end);
    assert.ok(previous !== await pixels(),"scatter did not follow the new coefficient");
    await p.mouse.up();
    await until(end,false);
    assert.equal(Number(await l(bar+".quick-number input").inputValue()), end);
    await checkScatter(end);
    if(zh) await p.waitForFunction(()=>commands.includes("gate_display_masks") && !document.querySelector(".loading-sample"));
    await settle();
    const trace = await p.evaluate(()=>{cancelAnimationFrame(tick);return {frames,baseline,commands};});
    fs.writeFileSync(resolve(out,"drag.json"),JSON.stringify(trace,null,2));
    const {frames}=trace;
    assert.ok(frames[0].grips.length===2 && frames[0].grips.every(n=>n>0));
    assert.ok(frames.every(f=>f.grips.every((n,i)=>n===frames[0].grips[i])),
      "selected gate handles disappeared on an earlier plot");
    assert.ok(frames.every(f=>f.intact.length===4 && f.intact.every(Boolean)),
      "an unrelated gate or scatter changed pixels during compensation");
    assert.ok(trace.frames.every(f=>f.stable),"workspace, canvas, tree or layout changed");
    assert.ok(trace.frames.slice(first).every(f=>f.label && !f.label.includes("42.1%")),"stale gate label");
    assert.ok(new Set(trace.frames.slice(first,last).map(f=>f.label)).size>1,"no gate updates in motion");
    assert.ok(trace.commands.includes("preview_quick_workspace"));
    assert.ok(!trace.commands.includes("preview_compensation"));
    assert.equal(trace.commands.filter(c=>c==="quick_compensate").length,1);
    const actions = l(tile+".quick-history button");
    await actions.nth(1).click(); await until(0,false);
    await actions.nth(2).click(); await until(end,false);
    await actions.nth(1).click(); await until(0,false);
    await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x,y+13,{steps:6});
    await until(start,true);
    await p.mouse.move(x,y+16);await p.keyboard.press("Escape");await p.mouse.up();
    await until(0,false);
    const number = l(bar+".quick-number input");
    assert.equal(Number(await number.inputValue()), 0);
    await number.fill("12.34"); await until(12.34,true);
    await number.fill("900"); await until(0,false);
    await l(tile+".quick-input-warning").waitFor();
    await number.press("Escape");
    await number.fill("12.34"); await number.press("Enter"); await until(12.34,false);
    await actions.first().click();
    await l(".compensation-modal .modal-heading-actions button:enabled").first().waitFor();
    await p.keyboard.press("Escape"); await l(".compensation-modal").waitFor({state:"hidden"});
    // A drag starting on an inactive chart must activate it without losing capture.
    const lastTile = l(".plot-tile").nth(2);
    await l(".plot-tile").first().locator(".plot-focus").click();
    await l(".plot-tile:first-child.active").waitFor();
    const inactive = await lastTile.locator(".quick-slider.vertical .quick-thumb").boundingBox();
    const cx=inactive.x+inactive.width/2, cy=inactive.y+inactive.height/2;
    await p.mouse.move(cx,cy); await p.mouse.down();
    await p.mouse.move(cx,cy+13,{steps:10});
    await l(track).waitFor();
    const changed=await value();
    assert.ok(changed>12.34);
    await until(changed,true);
    await checkScatter(changed);
    await p.mouse.up();
    await until(changed,false);
    await toggle();
    assert.deepEqual(await p.evaluate(()=>layout()), trace.baseline);
    await l(tile+".ps-toggle").click();
    await settle();
    for (const size of ["maximized","narrow"]) {
      if(size==="maximized") await l(tile+".tile-maximize").click();
      else await p.setViewportSize({width:320,height:568});
      await settle();
      const before=await p.evaluate(()=>layout().slice(3,6));
      await toggle();
      assert.deepEqual(await p.evaluate(()=>layout().slice(3,6)),before);
      assert.ok(await actions.first().isVisible() && await number.isVisible());
      await shot(size);
      await toggle();
      assert.deepEqual(await p.evaluate(()=>layout().slice(3,6)),before);
    }
    assert.deepEqual(errors,[]);
    console.log({zh,frames:trace.frames.length,midDragLabels:new Set(trace.frames.slice(first,last).map(f=>f.label)).size,
      start,count:expected(start),end,finalCount:expected(end),canvas:trace.baseline[3]});
  } catch (e) {
    await shot("failure");
    console.error(await p.evaluate(()=>[document.querySelector(".quick-reading")?.innerText,
      document.querySelector(".gate-manager")?.innerText.slice(-130),window.commands?.slice(-5)]),errors);
    throw e;
  } finally { await browser.close(); }
})();
