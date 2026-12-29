// node scripts/check-sample-switch.cjs dist [output-dir] with local Playwright.
// Set DELAY=0 for fast switches, or pass --burst with DELAY=250 to click
// during a pending switch as well. Frame counts are not timings.
// The synthetic plate drives project, full-experiment and single-well review.
// Only HTTP and the optional message delay are simulated. The worker, analysis
// engine, drawing, gate percentages and interactions are the built application.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {resolve} = require("node:path");
const dist = resolve(process.argv[2] || "dist");
const out = resolve(process.argv[3] || "output/playwright/sample-switch");
const delay = Number(process.env.DELAY ?? 150);
const origin = "http://127.0.0.1:41682";
const sha = "a".repeat(64), key = "b".repeat(64);

function well(syntheticFcs, number) {
  const id = String(number), sc = "8", well = "A" + id;
  const {bytes, tags, names:channels, events} = syntheticFcs({FLOWFORGE_NCF_SD:id, FLOWFORGE_NCF_SC:sc});
  // SD1, SD2, SD3 put one, two, three events inside the same rectangle.
  events.forEach((_,i) => {
    const offset = tags.$BEGINDATA + 4*channels.length*i;
    bytes.writeFloatLE(i===3?0:20000*(i+4-number),offset);
    bytes.writeFloatLE(20000*(i+1),offset+4);
  });
  const settings = {x:0,y:1,x_transform:{type:"linear"},y_transform:{type:"linear"},max_points:200};
  const plot = {id:"ncf-"+id+"-p1",name:"First",kind:"scatter",ranges:{},settings};
  const gate = {id:"ncf-"+id+"-g1",name:"Gate "+id,owner:plot.id,
    shape:{type:"rectangle",x_min:10000,x_max:65000,y_min:0,y_max:70000}};
  const child = {...plot,id:"ncf-"+id+"-p2",name:"Child",population:gate.id};
  const compensation = {method:"compensation",channels:[2,3],matrix:[[1,0],[0,1]]};
  const spec = {sd:id,sc,well,plate:"Test",events:events.length,channels,compensation,plots:[plot,child],gates:[gate]};
  return {bytes,tube:{id,sc,well,name:"Sample "+id,group:"Test",channels,labels:channels,events:events.length,
    filtered:0,time:"",plots:[],compensation,spec,gates:[{id:1,name:gate.name,plotId:1,parentId:null,
      stat:{inGate:number,expired:false,filteredInGate:0}}]}};
}

async function projectFor(rows) {
  const pin = fs.readFileSync(resolve(dist,"../src/engine-version.ts"),"utf8").match(/"([0-9a-f]+)"/)[1];
  const dir = resolve(dist,"wasm",pin);
  const engine = await import(require("node:url").pathToFileURL(resolve(dir,"flow_core.js")));
  await engine.default({module_or_path:fs.readFileSync(resolve(dir,"flow_core_bg.wasm"))});
  const a = new engine.Analyzer();
  for(const {tube,bytes} of rows) a.stage_ncf(tube.name,bytes,JSON.stringify(tube));
  a.finish_ncf(JSON.stringify({paths:rows.map(()=>["Test"])}),0);
  const project = a.export_project();
  a.free();
  return project;
}

function observe() {
  const q = s => document.querySelector(s);
  const rect = s => {
    const box = q(s)?.getBoundingClientRect();
    return box && [box.x,box.y,box.width,box.height];
  };
  const layout = () => [".plots-grid",".plot-titlebar",".workbench-status",".gate-manager"].map(rect);
  const initial = JSON.stringify(layout());
  const toolbar = [...document.querySelectorAll(".studio-quick button:enabled")]
    .filter(n => n.offsetWidth && getComputedStyle(n).opacity==="1");
  const frames = window.audit = [];
  // Check the actual rendered scatter and child, including transitions. Only
  // numeric image IDs leave the page, keeping the evidence compact.
  const images = new Map();
  function bitmap(canvas) {
    const key = canvas.toDataURL();
    if(!images.has(key)) images.set(key,images.size);
    return images.get(key);
  }
  function record() {
    const grid = q(".plots-grid"), canvas = grid.querySelector("canvas");
    const plots = [...grid.querySelectorAll(".plot-tile")].map(n=>n.dataset.plotId);
    const area = grid.getBoundingClientRect();
    const cover = !grid.contains(document.elementFromPoint(area.x+area.width/2,area.y+area.height/2));
    const geometry = layout();
    const active = q('.ncf-tube[aria-current=true],.active-sample summary[aria-current=true]');
    const table = q(".manager-table-scroll");
    const bitmaps = [...grid.querySelectorAll(".plot-frame > canvas:first-child")];
    frames.push({
      path:q(".studio-path strong")?.textContent, active:active?.innerText, plots,
      label:canvas?.getAttribute("aria-description"), stats:q(".gm-table [data-gate-id]")?.innerText,
      pixels:bitmaps.map(bitmap),
      blank:bitmaps.length!==2 || bitmaps.some(c=>!c.width || !c.height || !c.checkVisibility()),
      busy:q(".analysis-workspace")?.ariaBusy==="true", transfer:!!q(".analysis-workspace > .ff-transfer"),
      cover, shifted:JSON.stringify(geometry)!==initial, layout:geometry,
      dimmed:!table || +getComputedStyle(table).opacity<1 ||
        toolbar.some(n=>n.disabled && +getComputedStyle(n).opacity<1),
    });
    window.tick = requestAnimationFrame(record);
  }
  record();
}

async function check(browser, rows, mode, project) {
  const single = mode==="well";
  const page = await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:"block"});
  const errors = [];
  let resume;
  const cancelled = new Promise(done=>{resume=done});
  let testCancel = single;
  page.on("pageerror", e=>errors.push(e.message));
  page.setDefaultTimeout(8000);
  const file = {id:key,digest:sha,path:"Synthetic.ncf",size:rows[0].bytes.length*rows.length,
    cached:true,samples:rows.map(r=>r.tube)};
  await page.context().route("**/*", async route=>{
    const u = new URL(route.request().url());
    if (u.origin!==origin || route.request().method()!=="GET") return route.abort();
    if (u.pathname==="/review.json") return route.fulfill({contentType:"application/json",body:project});
    if (u.pathname==="/") return route.fulfill({contentType:"text/html",
      body:fs.readFileSync(dist+"/index.html","utf8").replace("<head>",'<head><meta name="flow-service">'+(mode==="project"?'<meta name="flow-review">':""))});
    if (u.pathname==="/api/ncf-analysis/"+key) return route.fulfill({json:{
      sha,name:file.path,size:file.size,samples:file.samples}});
    if (u.pathname.startsWith("/api/sample/"+key+"/")) {
      const {bytes} = rows[Number(u.pathname.split("/").at(-1))-1];
      if(testCancel && u.pathname.endsWith("/2")) {
        testCancel=false;
        await cancelled;
      } else if(single && delay) await new Promise(done=>setTimeout(done,delay));
      return route.fulfill({body:bytes,headers:{"X-Sample-Bytes":String(bytes.length)}});
    }
    if (u.pathname.startsWith("/api/")) return route.fulfill({json:{scan:{running:false,time:0,message:""},connected:true,saved:[],edits:[],entries:[],files:[file],folders:[],revisions:[],samples:[]}});
    return route.fulfill({path:dist+u.pathname});
  });
  await page.addInitScript(delay=>{
    localStorage.setItem("flowforge.locale","en-US");
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message,...args) {
      // Expose a slow selection long enough for frame sampling on fast machines.
      if(delay && message.command==="select_sample") return void setTimeout(()=>send.call(this,message,...args),delay);
      return send.call(this,message,...args);
    };
  },delay);
  try {
    await page.goto(mode==="project"?origin:origin+"/?ncf="+key+"&sha="+sha+"&sd=1"+(single?"&engine=browser":""));
    await page.locator(".plot-tile").nth(1).waitFor();
    await page.locator(".studio-menu").getByText("Window",{exact:true}).click();
    await page.getByText("Status bar",{exact:true}).click();
    await page.locator(".workbench-status").waitFor();
    const dock = page.locator("#gate-manager .dock-heading button");
    await dock.first().click();
    if(mode==="project") await dock.filter({hasText:"Gate Manager"}).click();
    await page.locator(".gate-manager .manager-table-scroll").waitFor();
    const sample = id=>mode==="project" ? page.locator("[data-tree-sample]").nth(id-1)
      : page.locator(single ? '.ncf-tube[aria-label^="A'+id+' "]' : 'summary[data-sd="'+id+'"]');
    await page.evaluate(observe);
    if(single) {
      await sample(2).click();
      const transfer = page.locator(".analysis-workspace > .ff-transfer");
      await transfer.getByRole("button",{name:"Cancel load"}).click();
      resume();
      await transfer.waitFor({state:"detached"});
      assert.equal(await page.locator(".studio-path strong").textContent(),"Sample 1");
    }
    let burst = process.argv.includes("--burst");
    for(const id of [2,1,3,2,3,1]) {
      await sample(id).click();
      if (burst) {
        // Bypass Playwright's auto-wait. Real pointer clicks can arrive while
        // another selection is locked. They must not mix two samples' views.
        const box = await sample(3).boundingBox();
        assert.equal(await page.locator(".analysis-workspace").getAttribute("aria-busy"),"true");
        await page.mouse.click(box.x+box.width/2, box.y+box.height/2);
        burst = false;
      }
      await page.waitForFunction(id=>document.querySelector(".studio-path strong")?.textContent==="Sample "+id,id);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    }
    const frames = await page.evaluate(()=>{cancelAnimationFrame(window.tick);return window.audit});
    fs.writeFileSync(resolve(out,mode+".json"),JSON.stringify(frames,null,2));
    const count = key=>frames.filter(f=>f[key]).length;
    console.log(mode,{frames:frames.length,busy:count("busy"),transfer:count("transfer"),
      covered:count("cover"),shifted:count("shifted"),dimmed:count("dimmed")});
    assert.deepEqual(errors,[]);
    if(single) assert.ok(count("transfer")>0);
    const first = new Map();
    for(const frame of frames) {
      const n = Number(frame.path?.at(-1));
      assert.ok(n>=1 && n<=3);
      assert.ok(frame.active?.includes(frame.path));
      assert.equal(frame.blank,false);
      if (!first.has(n)) first.set(n,frame.pixels);
      assert.deepEqual(frame.pixels,first.get(n),"inconsistent drawing on SD"+n);
      assert.deepEqual(frame.plots,["ncf-"+n+"-p1","ncf-"+n+"-p2"]);
      assert.ok(frame.label?.includes("Gate "+n) && frame.label.includes(n*25+"%"),frame.label);
      assert.ok(frame.stats?.includes("Gate "+n) && frame.stats.includes("\t"+n+"\t"+n*25+"%"),frame.stats);
    }
    assert.equal(new Set([...first.values()].map(([scatter])=>scatter)).size,rows.length,
      "different samples rendered the same scatter");
    return frames.filter(f=>f.cover || f.shifted || f.dimmed).length;
  } finally {resume();await page.close()}
}

(async()=>{
  const {syntheticFcs} = await import("./synthetic-exchange.mjs");
  fs.mkdirSync(out,{recursive:true});
  const rows = [1,2,3].map(n=>well(syntheticFcs,n));
  const browser = await chromium.launch();
  try {
    const project = await projectFor(rows);
    let flashes = 0;
    for (const mode of ["experiment","well","project"]) flashes+=await check(browser,rows,mode,project);
    assert.equal(flashes,0,"sample switch flickered");
  }
  finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
