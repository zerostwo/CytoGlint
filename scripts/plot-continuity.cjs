// node scripts/plot-continuity.cjs dist output/playwright/plots
// BASELINE=1 records the old bounds and gives old Chromium drag handlers
// extra moves after crossing the row. MAX_POINTS=20000 forces a budget change.
// PIXELS=1 checks every pixel on unrelated plots during each measured frame.
// SUGGEST=1 checks the gated channel sequence, undo and opt-out instead.
// Only a deterministic FCS payload and synthetic review metadata are served.
const { chromium } = require("playwright"),
  fs = require("node:fs"),
  assert = require("node:assert/strict");
const { resolve } = require("node:path");
const dist = resolve(process.argv[2] || "dist"),
  out = resolve(process.argv[3] || "output/playwright/workbench");
fs.mkdirSync(out, { recursive: true });
const suggest = process.env.SUGGEST === "1";
function synthetic(id, n, group) {
  const channels = suggest ? ["FSC-A", "SSC-A", "FSC-H", "CD45RA-A", "CD45-A", "IFNG-A"]
    : ["FSC-A", "SSC-A", "FITC-A", "PE-A", "APC-A", "DAPI-A"],
    well = "A" + id;
  const fields = {
    $BEGINANALYSIS: 0,
    $ENDANALYSIS: 0,
    $BEGINSTEXT: 0,
    $ENDSTEXT: 0,
    $BEGINDATA: 1024,
    $ENDDATA: 1024 + n * 24 - 1,
    $BYTEORD: "1,2,3,4",
    $DATATYPE: "F",
    $MODE: "L",
    $NEXTDATA: 0,
    $PAR: 6,
    $TOT: n,
    FLOWFORGE_NCF_SD: id, FLOWFORGE_NCF_SC: "8",
  };
  channels.forEach((c, i) =>
    Object.assign(fields, {
      ["$P" + (i + 1) + "N"]: c,
      ["$P" + (i + 1) + "E"]: "0,0",
      ["$P" + (i + 1) + "B"]: 32,
      ["$P" + (i + 1) + "R"]: 262144,
    }),
  );
  const text = "|" + Object.entries(fields).flat().join("|") + "|";
  const bytes = Buffer.alloc(1024 + n * 24, 32);
  bytes.write(
    "FCS3.1    " +
      [58, 57 + text.length, 1024, bytes.length - 1, 0, 0].map((x) => ("" + x).padStart(8)).join("") +
      text,
  );
  const values = new Float32Array(bytes.buffer, bytes.byteOffset + 1024, n * 6);
  let seed = Number(id);
  for (let i = 0; i < values.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    values[i] = (seed / 4294967296) * 120000 - 5000;
  }
  const compensation = {
    method: "compensation",
    channels: [2, 3],
    matrix: [
      [1, 0],
      [0, 1],
    ],
  };
  const plots = [1, 2, 3, 4].map((i) => ({
    id: "ncf-" + id + "-p" + i,
    name: "Chart " + i,
    kind: i === 3 ? "density" : "scatter",
    ranges: {},
    settings: {
      x: 0,
      y: 1,
      x_transform: { type: i === 2 ? "log10" : "linear" },
      y_transform: { type: "linear" },
      max_points: Number(process.env.MAX_POINTS || 12000),
    },
  }));
  const gates = [];
  const spec = { sd: id, sc: "8", plate: "Test", well, events: n, channels, compensation, plots, gates };
  return {
    bytes,
    tube: {
      id,
      sc: "8",
      name: "Synthetic " + id,
      well,
      group,
      channels,
      labels: channels,
      events: n,
      filtered: 0,
      time: "",
      plots: [],
      gates: [],
      compensation,
      spec,
    },
  };
}

// Instrument the worker boundary without replacing the engine. A small optional
// outbound delay keeps transient states visible even on an idle fast machine.
function instrument({snapshot, delay, inspectPixels}) {
  window.__ncf = snapshot;
  localStorage.setItem("flowforge.locale", "en-US");
  localStorage.setItem("flowforge.web.studio.theme.v1", snapshot.theme);

  const workers = new WeakSet();
  const send = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (msg, ...args) {
    if (!workers.has(this)) {
      workers.add(this);
      this.addEventListener("message", ({data}) => {
        if (data.error) console.error(data.error);
        if (data.action === "preview_gate") window.preview = data.result;
        else if (data.result?.plot_views) {
          window.view = data.result;
        }
      });
    }
    if (window.trace) trace.commands.push(msg.command);
    if (delay && ["create_plot", "add_gate", "set_gate", "reorder_plots", "set_plot_axes"].includes(msg.command))
      return void setTimeout(() => send.call(this, msg, ...args), delay);
    return send.call(this, msg, ...args);
  };
  // Measure the actual canvas glyphs (including rotated text), not the text's
  // nominal font size. Keep measurements local to each rendered canvas.
  const ink = new WeakMap(), ctx = CanvasRenderingContext2D.prototype;
  const text = ctx.fillText, stroke = ctx.strokeRect;
  ctx.fillText = function (value, x, y, max, ...rest) {
    if (ink.has(this.canvas)) {
      const m=this.measureText(value), scale=max ? Math.min(1,max/m.width) : 1;
      const corners=[x-m.actualBoundingBoxLeft*scale, x+m.actualBoundingBoxRight*scale]
        .flatMap(x=>[y-m.actualBoundingBoxAscent, y+m.actualBoundingBoxDescent]
          .map(y=>this.getTransform().transformPoint({x,y})));
      const xs=corners.map(p=>p.x), ys=corners.map(p=>p.y);
      ink.get(this.canvas).push({value,left:Math.min(...xs),right:Math.max(...xs),
        top:Math.min(...ys),bottom:Math.max(...ys),font:this.font});
    }
    return text.apply(this,arguments);
  };
  ctx.strokeRect = function(x,y,w,h) {
    if (w===6 && h===6 && ink.has(this.canvas)) ink.get(this.canvas).push({
      value:"grip",left:x-.65,top:y-.65,right:x+w+.65,bottom:y+h+.65,
    });
    return stroke.apply(this,arguments);
  };
  window.legibility = () => {
    const audit = [...document.querySelectorAll(".plot-tile")].map(tile=>{
      const [base,overlay] = tile.querySelectorAll(".plot-frame > canvas"), frame = base.getBoundingClientRect();
      const rect = (node, value) => {
        const r=node.getBoundingClientRect();
        return {value,left:r.left-frame.left,right:r.right-frame.left,top:r.top-frame.top,bottom:r.bottom-frame.top};
      };
      const captions=[...tile.querySelectorAll(".axis-caption strong, .axis-caption .axis-multiplier, .quick-slider-control")]
        .map(n=>rect(n,n.textContent||n.className));
      const ticks=ink.get(base), gates=ink.get(overlay);
      const all=[...ticks,...gates,...captions];
      const collisions=[];
      let tickGap=Infinity;
      all.forEach((a,i)=>all.slice(i+1).forEach(b=>{
        const gap = Math.max(a.left-b.right,b.left-a.right,a.top-b.bottom,b.top-a.bottom);
        if(ticks.includes(a)&&ticks.includes(b))tickGap=Math.min(tickGap,gap);
        if (gap < -.01) collisions.push([a.value,b.value,gap]);
      }));
      const name=tile.querySelector(".plot-focus strong");
      return {
        id:tile.dataset.plotId,width:tile.getBoundingClientRect().width,
        label:name.textContent,full:name.title,description:name.parentElement.getAttribute("aria-description"),
        visible:getComputedStyle(name).visibility==="visible" && name.clientWidth>0 && name.scrollWidth<=name.clientWidth+1,
        tickGap,ticks,collisions,labels:gates.filter(g=>g.value!=="grip").map(g=>({
          text:g.value,x:frame.left+g.left+4,y:frame.top+(g.top+g.bottom)/2,
        })),grips:gates.filter(g=>g.value==="grip").map(g=>{
          const x=(g.left+g.right)/2+frame.left, y=(g.top+g.bottom)/2+frame.top;
          return {x,y,hit:document.elementFromPoint(x,y)===base};
        }),
      };
    });
    return {dpr:devicePixelRatio,zoom:visualViewport.scale,theme:document.querySelector(".ff-studio").dataset.theme,audit};
  };
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (...args) {
    const tile = this.canvas.closest(".plot-tile");
    if (tile) ink.set(this.canvas,[]);
    if (tile && window.trace && tile.querySelector("canvas") === this.canvas) {
      const id = tile.dataset.plotId;
      trace.paints[id] = (trace.paints[id] || 0) + 1;
    }
    return clear.apply(this, args);
  };
  window.dnd=[];
  for(const name of ["dragstart","dragover","dragend","dragleave","drop","blur","resize"])window.addEventListener(name,e=>{
    if(name==="blur"&&e.target!==window)return;
    window.dnd.push([name,e.target?.className,e.clientX,e.clientY,e.dataTransfer?.dropEffect, e.dataTransfer?.types]);
  },true);
  window.begin = () => {
    const current = window.trace = {frames:[], commands:[], paints:{}};
    const grid = document.querySelector(".plots-grid");
    const originals = [...grid.querySelectorAll(".plot-frame > canvas")];
    // Optional exact comparison. Readback can affect rendering performance,
    // so keep this separate from the regular timing runs.
    const read = canvas => {
      const { width, height } = canvas;
      return new Uint32Array(canvas.getContext("2d").getImageData(0, 0, width, height).data.buffer);
    };
    const originalsByTile = inspectPixels ? [...grid.querySelectorAll(".plot-tile")].map(tile => {
      const canvas = tile.querySelector(".plot-frame > canvas");
      return {id: tile.dataset.plotId, canvas, initial: read(canvas)};
    }) : [];
    const changedPixels = ({canvas, initial}) => {
      const now = read(canvas);
      if (now.length !== initial.length) return true;
      for (let i=0; i<now.length; ++i) if (initial[i]!==now[i]) return true;
      return false;
    };
    const changed = [...document.querySelectorAll(".ff-studio button:enabled,.ff-studio input:enabled,.ff-studio select:enabled")]
      .filter(node => node.offsetWidth && getComputedStyle(node).opacity !== "0")
      .map(node => ({node, opacity:getComputedStyle(node).opacity}));
    const record = () => {
      if (window.trace !== current) return;
      const locked = [...document.querySelectorAll("[data-plot-wait]:disabled")];
      const status = grid.querySelector(".plot-tile[aria-busy=true] .plot-titlebar");
      const dimmed = changed.filter(({node,opacity}) => node.disabled && +getComputedStyle(node).opacity < +opacity);
      current.frames.push({
        t: Math.round(performance.now()),
        busy: !!status, locked: locked.length,
        progress: !!status && getComputedStyle(status).boxShadow.includes("inset"),
        dimmed: dimmed.length,
        regions:[...new Set(dimmed.map(({node}) => node.closest(".plot-tile,.studio-quick,.studio-left,.gate-manager,.workbench-titlebar")?.classList[0] || "other"))],
        missing: originals.filter(n => !n.isConnected || !n.offsetWidth || !n.offsetHeight || !n.width || !n.height).length,
        hidden: originals.filter(n => !n.checkVisibility({opacityProperty:true,visibilityProperty:true})).length,
        pixelChanges: inspectPixels ? originalsByTile.filter(changedPixels).map(t=>t.id) : undefined,
        revealed: [...grid.querySelectorAll(".plot-grip")].filter(n=> getComputedStyle(n).opacity !== "0").length,
        y: grid.getBoundingClientRect().top, scroll:grid.scrollTop,
        ids:[...grid.querySelectorAll(".plot-tile")].map(n=>n.dataset.plotId),
      });
      requestAnimationFrame(record);
    };
    record();
  };
}
async function test() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport:{width:1536, height:960}, serviceWorkers:"block"});
  const errors = [], origin="http://127.0.0.1:41683", results={};
  const row = synthetic("1", Number(process.env.EVENTS || 100000), "Synthetic");
  row.tube.spec.plots[3].settings.x=2;
  row.tube.spec.plots[3].settings.y=3;
  if (suggest) row.tube.spec.plots.splice(1);
  const snapshot = {theme:process.env.THEME || "Light",locale:"en-US",name:"Synthetic.ncf",size:row.bytes.length,sha:"a".repeat(64),
    library:{key:"b".repeat(64),sd:"1",compute:false},samples:[row.tube]};
  const l = s => page.locator(s);
  const move = (x,y) => page.mouse.move(x,y);
  const frame = () => page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  const begin = async () => {await frame(); await page.evaluate(()=>window.begin())};
  const end = async (name) => {
    await frame();
    const state = results[name] = await page.evaluate(()=>{const current=window.trace;window.trace=null;return current});
    const range = prop => [...new Set(state.frames.map(f=>f[prop]))];
    console.log(name, {frames:state.frames.length,dimmed:range("dimmed"),revealed:range("revealed"),missing:range("missing"),
      y:range("y"),scroll:range("scroll"),paints:state.paints,commands:state.commands});
  };
  async function drag(a,b,release=true) {
    await move(a.x,a.y);
    await page.mouse.down();
    await page.mouse.move(b.x,b.y,{steps:10});
    await move(b.x,b.y);
    if (release) await page.mouse.up();
  }
  try {
    page.setDefaultTimeout(6500);
    page.on("pageerror",e=>{errors.push(e.message);console.log(e.message)});
    page.on("console",m=>{if(m.type()==="error") console.log(m.text())});
    await page.context().route("**/*",route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin || req.method()!=="GET"){errors.push(u.pathname);return route.abort()}
      if(u.pathname==="/")return route.fulfill({contentType:"text/html",body:fs.readFileSync(dist+"/index.html","utf8")
        .replace("<head>",'<head><meta name="flow-service" content="1">')});
      if(u.pathname.startsWith("/api/sample/"))return route.fulfill({body:row.bytes,headers:{"X-Sample-Bytes":""+row.bytes.length}});
      if(u.pathname.startsWith("/api/"))return route.fulfill({json:{scan:{running:false,time:0,message:""},connected:true,saved:[],edits:[],entries:[],files:[],folders:[],revisions:[],samples:[]}});
      return route.fulfill({path:dist+u.pathname});
    });
    await page.addInitScript(instrument, {snapshot,delay:Number(process.env.DELAY||0),inspectPixels:!!process.env.PIXELS});
    await page.goto(origin);
    const tiles=l(".plot-tile");
    await tiles.nth(suggest ? 0 : 3).waitFor();
    await frame();
    const first = await tiles.first().locator("canvas").first().boundingBox();
    const at = (u,v)=>({x:first.x+first.width*u,y:first.y+first.height*v});
    const ids = () => tiles.evaluateAll(ts=>ts.map(x=>x.dataset.plotId));
    const center = async el=>{const b=await el.boundingBox();return {x:b.x+b.width/2,y:b.y+b.height/2}};
    const baseline = !!process.env.BASELINE;
    const original = await ids();
    const shown = () => page.evaluate(()=>Object.fromEntries(view.plot_views.map(x=>[x.id, x.data.shown])));
    if (suggest) {
      async function drawGate(i) {
        const box=await tiles.nth(i).locator("canvas").first().boundingBox();
        const pt=(x,y)=>({x:box.x+box.width*x,y:box.y+box.height*y});
        await page.keyboard.press("Control+r");
        await drag(pt(.39,.25),pt(.74,.69));
        await page.waitForFunction(n=>view.gates.length===n &&
          !document.querySelector(".plot-tile[aria-busy=true]"),i+1);
        await frame();
        return {id:await page.evaluate(i=>view.gates[i].id,i),center:pt(.55,.47)};
      }
      async function checkChild(i, x, y, parent) {
        await tiles.nth(i).waitFor();
        await frame();
        const plot=await page.evaluate(i=>view.samples[0].plots[i],i);
        assert.deepEqual([plot.settings.x,plot.settings.y,plot.population_gate_id],[x,y,parent]);
        return plot;
      }
      const firstGate=await drawGate(0);
      await l('button[data-create-kind=scatter]:visible').first().click();
      await checkChild(1,0,2,firstGate.id);
      const {id,center:point}=await drawGate(1);
      await page.mouse.dblclick(point.x,point.y,{delay:60});
      const marker=await checkChild(2,4,1,id);
      assert.equal(marker.settings.x_transform.type,"logicle");
      assert.equal(marker.settings.y_transform.type,"linear");
      await page.screenshot({path:out+"/cd45.png"});
      const last=await drawGate(2);
      await l('button[data-create-kind=scatter]:visible').first().click();
      await tiles.nth(3).waitFor();
      assert.equal(await page.evaluate(()=>view.samples[0].plots[3].population_gate_id),last.id);
      await page.keyboard.press("Control+z");
      await page.waitForFunction(()=>view.samples[0].plots.length===3);
      await page.keyboard.press("Control+z");
      await page.waitForFunction(()=>view.gates.length===2);
      await page.keyboard.press("Control+z");
      await page.waitForFunction(()=>view.samples[0].plots.length===2);
      await l(".ff-settings").first().click();
      await l(".settings-tabs button").filter({hasText:"Analysis"}).first().click();
      const option=l('input[name="suggestGateAxes"]');
      assert.ok(await option.isChecked());
      await option.uncheck();
      await page.screenshot({path:out+"/preference-off.png"});
      await page.keyboard.press("Escape");
      await frame();
      await page.mouse.dblclick(point.x,point.y,{delay:60});
      await checkChild(2,0,2,id);
      assert.deepEqual(errors,[]);
      console.log("Verified gate axis suggestions, undo and opt-out");
      return;
    }
    console.log("Original",original, first, await l(".tile-scale input").evaluateAll(ns=>ns.map(n=>[n.min,n.max,n.offsetWidth])));
    await page.keyboard.press("Control+r");
    await begin();
    await drag(at(.39,.25),at(.74,.69));
    if (!baseline && +process.env.DELAY>=600) {
      await page.waitForSelector(".plot-tile[aria-busy=true] .plot-titlebar");
      await page.waitForTimeout(340);
      await page.screenshot({path:out+"/progress.png"});
    }
    await page.waitForFunction(()=>window.view?.gates.length===1 && !document.querySelector(".plot-tile[aria-busy=true]"));
    await end("draw");
    const prev=await page.evaluate(()=>view.gates[0]);
    const count = (gate) => {
      const s=gate.shape;
      let total=0;
      for(let i=1024;i<row.bytes.length;i+=24) {
        const x=row.bytes.readFloatLE(i),y=row.bytes.readFloatLE(i+4);
        if(x>=s.x_min&&x<=s.x_max&&y>=s.y_min&&y<=s.y_max)total++;
      }
      assert.equal(gate.count,total);
      assert.ok(total>0);
      return total;
    };
    results.draw.count=count(prev);
    if (!baseline) {
      const tile = tiles.first(), toggle = tile.locator(".ps-toggle");
      const box = await toggle.boundingBox();
      await toggle.hover();
      await tile.screenshot({path:out+"/statistics-closed.png"});
      await toggle.click();
      await tile.locator(".ps-grid.expanded .ps-scroll").waitFor();
      await frame();
      assert.deepEqual(await toggle.boundingBox(),box);
      assert.deepEqual(await tile.locator("canvas").first().boundingBox(),first);
      assert.equal(await toggle.getAttribute("aria-expanded"),"true");
      await tile.screenshot({path:out+"/statistics-open.png"});
      await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
      await tile.locator(".ps-grid:not(.expanded)").waitFor({state:"attached"});
      assert.deepEqual(await toggle.boundingBox(),box);
    }
    await begin();
    await drag(at(.54,.48),at(.61,.51),false);
    await page.waitForFunction(()=>document.querySelector('.gate-manager[data-gate-preview="ready"]'));
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await end("cancelGate");
    assert.deepEqual(prev,await page.evaluate(()=>view.gates[0]));
    assert.ok(!results.cancelGate.commands.includes("set_gate"));
    await begin();
    await drag(at(.54,.48),at(.61,.51),false);
    await page.waitForFunction(()=>window.preview?.gates.length===1 && document.querySelector('.gate-manager[data-gate-preview="ready"]'));
    await frame();
    await page.mouse.up();
    await page.waitForFunction(x=>window.view.gates[0].shape.x_min!==x && !document.querySelector(".plot-tile[aria-busy=true]"),prev.shape.x_min);
    await end("move");
    const moved=await page.evaluate(()=>view.gates[0]);
    assert.notDeepEqual(moved.shape,prev.shape);
    assert.deepEqual(moved,await page.evaluate(()=>preview.gates[0]));
    results.move.count=count(moved);
    await begin();
    const initialShown=await shown();
    const pt=at(.61,.51);
    await page.mouse.dblclick(pt.x,pt.y,{delay:60});
    await tiles.nth(4).waitFor();
    await end("child");
    const child = await page.evaluate(()=>view.samples[0].plots.find(p=>p.id===view.active_plot_id));
    assert.equal(child.population_gate_id,moved.id);
    assert.equal(await page.evaluate(()=>view.plot.population_total),moved.count);
    if (!baseline) {
      const tile=tiles.nth(4);
      assert.equal(await tile.locator(".plot-population").count(),0);
      assert.equal(await tile.getAttribute("data-caption-population"),moved.name);
      assert.equal(await tile.getAttribute("data-caption-count"),moved.count.toLocaleString("en-US")+" events");
      const icons=()=>tile.locator(".plot-titlebar :is(.plot-glyph,.icon-button)").evaluateAll(
        items=>items.map(el=>el.getBoundingClientRect().toJSON()));
      const beforeHover=await icons();
      await tile.locator(".plot-focus").hover();
      assert.deepEqual(await icons(),beforeHover);
      assert.equal(await l(".plots-grid .plot-grip").count(),0);
    }
    const finalShown=await shown();
    results.budget={initialShown,finalShown};
    if (!baseline) for(const id of original) {
      if (initialShown[id]===finalShown[id]) assert.ok(!results.child.paints[id], id+" should stay painted");
      else assert.ok(results.child.paints[id]>0, id+" must refresh changed sampling");
    }
    const before=await ids();
    const a=await center(tiles.first().locator(baseline ? ".plot-grip" : ".plot-focus[draggable=true]")), b=await center(tiles.nth(2).locator(".plot-titlebar"));
    await begin();
    await drag(a,b,false);
    if(baseline && !process.env.FAST) {await page.mouse.move(b.x+1,b.y);await page.mouse.move(b.x,b.y)}
    await page.waitForTimeout(180);
    assert.deepEqual(await ids(),before);
    assert.equal(await l(".plot-reorder-target").count(),1);
    await page.screenshot({path:out+"/drag.png"});
    await page.mouse.up();
    if (baseline && process.env.FAST) {
      await end("quickDrop");
      results.dnd=await page.evaluate(()=>window.dnd);
      console.log("Fast drop delivered", results.dnd.some(e=>e[0]==="drop"));
      return;
    }
    await page.waitForFunction(id=>document.querySelector(".plot-tile").dataset.plotId===id,before[1]);
    await end("reorder");
    assert.deepEqual(await ids(),[before[1],before[2],before[0],...before.slice(3)]);
    assert.equal(await l(".plot-reorder-target").count(),0);
    assert.deepEqual(await page.evaluate(()=>view.gates[0]),moved);
    const sorted=await ids();
    await begin();
    await drag(a,b,false);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await end("cancelDrop");
    assert.deepEqual(await ids(),sorted);
    assert.ok(!results.cancelDrop.commands.includes("reorder_plots"));
    assert.equal(await l(".plot-drag-active,.plot-insertion,.plot-shifting").count(),0);
    for(const [name,shortcut,order] of [["undo","Control+z",before],["redo","Control+y",sorted]]) {
      await begin();
      await page.keyboard.press(shortcut);
      await page.waitForFunction(id=>document.querySelector(".plot-tile").dataset.plotId===id,order[0]);
      await end(name);
      assert.deepEqual(await ids(),order);
      assert.deepEqual(await page.evaluate(()=>view.gates[0]),moved);
    }
    for(const [stage,command] of Object.entries({draw:"add_gate",move:"set_gate",child:"create_plot",reorder:"reorder_plots"})) {
      const test=results[stage];
      assert.equal(test.commands.filter(c=>c===command).length,1);
      if (!baseline && +process.env.DELAY>=600 && stage!=="reorder") {
        assert.ok(test.frames.some(f=>f.progress && f.locked>0),stage+" missing local progress");
        assert.ok(!test.frames.at(-1).busy && !test.frames.at(-1).locked);
      }
      for(const f of test.frames) {
        assert.equal(f.missing,0);
        assert.equal(f.hidden,0);
        for (const id of f.pixelChanges || []) {
          const edited=(stage==="draw" || stage==="move") && id===original[0];
          const resampled=stage==="child" && initialShown[id]!==finalShown[id];
          assert.ok(edited || resampled, stage+" unexpectedly changed pixels of "+id);
        }
        assert.equal(f.y,test.frames[0].y);
        assert.equal(f.scroll,test.frames[0].scroll);
        if (!baseline) {
          assert.equal(f.dimmed,0,stage+" dimmed "+f.regions);
          assert.ok(f.revealed<=1);
        }
      }
    }
    assert.deepEqual(results.reorder.paints,{});
    results.dnd=await page.evaluate(()=>window.dnd);

    await page.screenshot({path:out+"/after.png"});
    const checkLayout = async key => {
      await frame();
      const metrics = results[key] = await page.evaluate(()=>legibility());
      assert.equal(metrics.dpr,1);
      assert.equal(metrics.zoom,1);
      assert.equal(metrics.theme,snapshot.theme.toLowerCase());
      if(!baseline) for (const t of metrics.audit) {
        assert.equal(t.description,t.full);
        assert.ok(t.full.includes(t.label), JSON.stringify(t));
        assert.ok(t.visible,JSON.stringify(t));
        assert.deepEqual(t.collisions,[],JSON.stringify(t));
        assert.ok(t.tickGap>=6 && t.ticks.length>=4,JSON.stringify(t));
        assert.ok(t.grips.every(g=>g.hit),JSON.stringify(t));
      }
      console.log(key,metrics.theme,"width",metrics.audit[0].width,"min tick gap",
        Math.min(...metrics.audit.map(t=>t.tickGap)).toFixed(1));
      return metrics.audit;
    };
    const originalWidth=(await checkLayout("auto"))[0].width;
    if(!baseline) {
      const reduced=Math.max(185, Math.round(Math.round(originalWidth)*2/3));
      await page.getByRole("button",{name:"View",exact:true}).click();
      await page.getByText("Smaller plots · "+reduced+" px",{exact:true}).click();
      const compact=await checkLayout("compact");
      assert.ok(compact.every(t=>t.width===reduced));
      await page.screenshot({path:out+"/compact.png"});
    }

    await page.getByRole("button",{name:"View",exact:true}).click();
    await page.getByText("Layout and plot size",{exact:true}).click();
    const zoom=l("select.vr-zoom");
    for (const [step, width] of [["100",560],["50",280]]) {
      await zoom.selectOption(step);
      await frame();
      assert.equal((await tiles.first().boundingBox()).width,width);
    }
    const minimum=baseline?"50":"33";
    await zoom.selectOption(minimum);
    assert.equal(await l('button[aria-label="Zoom out 1%"]').isDisabled(),true);
    await l('button[aria-label="Zoom in 1%"]').click();
    assert.equal(await zoom.inputValue(),String(Number(minimum)+1));
    await l('button[aria-label="Zoom out 1%"]').click();
    assert.equal(await zoom.inputValue(),minimum);
    await l(".studio-close").click();
    await frame();
    await page.mouse.move(0,0);
    await page.screenshot({path:out+"/small.png"});
    const sizes = () => tiles.evaluateAll(ts=>ts.map(tile=>{
      const get = selector=>tile.querySelector(selector).getBoundingClientRect();
      const b=tile.getBoundingClientRect();
      return {w:b.width,h:b.height,header:get(".plot-focus strong").width,
        axis:get(".plot-axis-x").width,canvas:get("canvas").width, xs:get(".plot-axis-x .axis-caption strong").width,
        ys:get(".plot-axis-y .axis-caption strong").height,
        clip:[...tile.querySelectorAll(".plot-frame > canvas, .plot-axis, .quick-track,.plot-focus, .quick-number")].filter(n=>{
          const r=n.getBoundingClientRect();return r.width && (r.left<b.left||r.right>b.right||r.top<b.top||r.bottom>b.bottom)
        }).map(n=>n.className),
      }
    }));
    results.small=await sizes();
    console.log("Manual minimum",results.small[0]);
    for(const t of results.small) {
      assert.equal(t.w,baseline?280:185);
      assert.equal(t.h,t.w);
      assert.ok(t.xs>20 && t.ys>20 && t.axis>=98 && t.header>0);
      assert.deepEqual(t.clip,[]);
    }
    await l(".studio-quick .toggle-bars").click();
    await frame();
    const rails=l(".plot-tile:has(.quick-track)");
    assert.equal(await rails.count(),1);
    {
      await rails.first().locator("canvas").first().hover();
      await frame();
      await page.screenshot({path:out+"/bars.png"});
      results.bars=await sizes();
      await checkLayout("smallBars");
      assert.equal(await rails.first().locator(".quick-track:visible").count(),2);
      const geometry = ({w,h,axis,canvas})=>({w,h,axis,canvas});
      assert.deepEqual(results.bars.map(geometry), results.small.map(geometry));
      assert.ok(await rails.first().locator(".quick-matrix").isVisible());
      await rails.first().locator(".quick-switch").click();
      assert.equal(await rails.first().locator(".quick-history button:visible").count(),3);
      await rails.first().locator(".quick-switch").click();
      for (const t of results.bars) assert.deepEqual(t.clip,[]);
      await l(".studio-quick .toggle-bars").click();
    }

    // An inactive small tile must still receive pointer geometry, commit to
    // the intended plot, display the true count and restore it on undo.
    const small=tiles.nth(1);
    const xb=await small.locator(".plot-axis-x").boundingBox();
    const yb=await small.locator(".plot-axis-y").boundingBox();
    await l('.studio-quick button[data-draw=rectangle]').click();
    await frame();
    await drag({x:xb.x+xb.width*.12,y:yb.y+yb.height*.18},{x:xb.x+xb.width*.82,y:yb.y+yb.height*.8});
    await page.waitForFunction(()=>view.gates.length===2 && !document.querySelector(".plot-tile[aria-busy=true]"));
    const gate=await page.evaluate(()=>view.gates[1]);
    assert.equal(gate.owner_plot_id,sorted[1]);
    results.smallCount=count(gate);
    await page.screenshot({path:out+"/small-gate.png"});
    const smallAudit=await checkLayout("smallDraw");
    const target=smallAudit[1];
    assert.equal(target.grips.length,baseline ? 4 : 8);
    if (!baseline) {
      const label=target.labels.find(item=>item.text.startsWith(gate.name));
      const editor=small.locator(".gate-name-editor input");
      const edit=async()=>{
        await page.mouse.dblclick(label.x,label.y);
        await editor.waitFor();
        assert.equal(await editor.inputValue(),gate.name);
        const b=await editor.boundingBox();
        assert.ok(b.x<=label.x && label.x<=b.x+b.width && b.y<=label.y && label.y<=b.y+b.height);
        assert.equal(await l("#rename-gate-title").count(),0);
        assert.ok(label.text.endsWith((await small.locator(".gate-name-editor span").innerText()).trim()));
      };
      await edit();
      await editor.fill("discard");
      await editor.press("Escape");
      await frame();
      assert.deepEqual(await page.evaluate(()=>view.gates[1]),gate);
      await edit();
      await editor.fill("  ");
      await editor.press("Tab");
      await page.waitForFunction(()=>view.gates[1]?.name==="");
      await frame();
      assert.deepEqual(await page.evaluate(()=>view.gates[1]),{...gate,name:""});
      const percent = (await checkLayout("percentOnly"))[1].labels.find(l=>/^[\d.]+%$/.test(l.text));
      assert.ok(percent);
      await page.mouse.click(percent.x,percent.y);
      await editor.waitFor();
      assert.equal(await editor.inputValue(),"");
      await editor.fill("Gate 改名");
      await editor.press("Enter");
      await page.waitForFunction(()=>view.gates[1]?.name==="Gate 改名");
      await frame();
      assert.deepEqual(await page.evaluate(()=>view.gates[1]),{...gate,name:"Gate 改名"});
      await page.keyboard.press("Control+z");
      await page.waitForFunction(()=>view.gates[1]?.name==="");
      await page.keyboard.press("Control+z");
      await page.waitForFunction(name=>view.gates[1]?.name===name,gate.name);
      await frame();
      // Drag all four midpoints diagonally. The preview and committed full
      // event count must agree, and each edit must be a single undo step.
      const rightEdge = target.grips[5];
      await begin();
      await drag(rightEdge,{x:rightEdge.x+2,y:rightEdge.y-14});
      await drag(rightEdge,{x:rightEdge.x-12,y:rightEdge.y-14},false);
      await page.waitForFunction(()=>document.querySelector('.gate-manager[data-gate-preview="ready"]'));
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await end("cancelEdge");
      assert.ok(!results.cancelEdge.commands.includes("set_gate"));
      assert.deepEqual(await page.evaluate(()=>view.gates[1]),gate);
      const sides = ["x_min","x_max","y_min","y_max"];
      for (const [i,key] of sides.entries()) {
        await frame();
        const grips = await page.evaluate(()=>legibility().audit[1].grips);
        assert.equal(grips.length,8);
        const start = grips[4+i], end = {x:start.x+(i===0?-12:12),y:start.y+(i===3?-12:12)};
        await move(start.x,start.y);
        assert.equal(await small.locator("canvas").first().evaluate(c=>c.style.cursor),i<2?"ew-resize":"ns-resize");
        await drag(start,end,false);
        assert.equal(await small.locator("canvas").first().evaluate(c=>c.style.cursor),"grabbing");
        await page.waitForFunction(()=>document.querySelector('.gate-manager[data-gate-preview="ready"]'));
        const previewed = await page.evaluate(()=>preview.gates[1]);
        if(i===1) await small.screenshot({path:out+"/resize-right.png"});
        await page.mouse.up();
        await page.waitForFunction(({key,value})=>view.gates[1].shape[key]!==value &&
          !document.querySelector(".plot-tile[aria-busy=true]"),{key,value:gate.shape[key]});
        const edited = await page.evaluate(()=>view.gates[1]);
        assert.deepEqual(edited,previewed);
        assert.deepEqual(edited.shape,{...gate.shape,[key]:edited.shape[key]});
        assert.ok(count(edited)>gate.count);
        await page.keyboard.press("Control+z");
        await page.waitForFunction(n=>view.gates[1]?.count===n,gate.count);
        assert.deepEqual(await page.evaluate(()=>view.gates[1]),gate);
      }
    }
    const bottomRight=target.grips.sort((a,b)=>(b.x+b.y)-(a.x+a.y))[0];
    await drag(bottomRight,{x:bottomRight.x-11,y:bottomRight.y-9});
    await page.waitForFunction(q=>view.gates[1].shape.x_max!==q && !document.querySelector(".plot-tile[aria-busy=true]"),gate.shape.x_max);
    const resized = await page.evaluate(()=>view.gates[1]);
    results.resizeCount=count(resized);
    assert.ok(resized.count<gate.count);
    await checkLayout("smallResize");
    const left=await center(small.locator(baseline ? ".plot-grip" : ".plot-focus[draggable=true]")), right=await center(tiles.nth(2).locator(".plot-titlebar"));
    await drag(left,right,false);
    if (baseline) {await page.mouse.move(right.x+1,right.y);await page.mouse.move(right.x,right.y)}
    await page.mouse.up();
    await page.waitForFunction(id=>document.querySelectorAll(".plot-tile")[2].dataset.plotId===id,sorted[1]);
    assert.deepEqual(await ids(),[sorted[0],sorted[2],sorted[1],...sorted.slice(3)]);
    await checkLayout("smallDrop");
    await page.keyboard.press("Control+z");
    await page.waitForFunction(id=>document.querySelectorAll(".plot-tile")[1].dataset.plotId===id,sorted[1]);
    await frame();
    await page.keyboard.press("Control+z");
    await page.waitForFunction(n=>view.gates[1].count===n,gate.count);
    await frame();

    await page.keyboard.press("Control+z");
    await page.waitForFunction(()=>view.gates.length===1);
    assert.deepEqual(await page.evaluate(()=>view.gates[0]),moved);
    if (!baseline) {
      // Even a single pointer jump must make the title a valid drop target.
      await tiles.first().locator(".plot-focus").dragTo(tiles.nth(1).locator(".plot-focus"));
      await page.waitForFunction(id=>document.querySelector(".plot-tile").dataset.plotId===id,sorted[1]);
      const active=l(".plot-tile.active");
      const id=await active.getAttribute("data-plot-id");
      for (const [axis,part] of [["x"," .high"],["y"," .low"],["x",""],["y",""]]) {
        const name=axis+(part?"Limit":"Pan");
        const limits=await page.evaluate(()=>view.plot.bounds);
        const start=await center(active.locator(".plot-axis-"+axis+part));
        await begin();
        await drag(start,{x:start.x+(axis==="x"?14:0),y:start.y+(axis==="y"?14:0)});
        await page.waitForFunction(before=>view.plot.bounds.some((v,i)=>v!==before[i]),limits);
        await end(name);
        const test=results[name];
        assert.equal(test.commands.filter(c=>c==="set_plot_axes").length,1);
        assert.ok(test.frames.every(f=>!f.dimmed&&!f.missing&&!f.hidden));
        assert.ok(test.paints[id]>1);
        assert.deepEqual(Object.keys(test.paints),[id]);
        assert.ok(test.frames.every(f=>!f.pixelChanges?.some(key=>key!==id)));
        assert.deepEqual(await page.evaluate(()=>view.gates[0]),moved);
      }
      const beforeCancel=await page.evaluate(()=>view.plot.bounds);
      const pan=await center(active.locator(".plot-axis-x"));
      await begin();
      await drag(pan,{x:pan.x+17,y:pan.y},false);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await end("cancelPan");
      assert.deepEqual(await page.evaluate(()=>view.plot.bounds),beforeCancel);
      assert.ok(!results.cancelPan.commands.includes("set_plot_axes"));
      assert.ok(results.cancelPan.paints[id]>1);
      // An inactive tile needs activation and a single edit without
      // publishing the intermediate workspace to the rest of the UI.
      const next=l(".plot-tile:not(.active)").first();
      const targetId=await next.getAttribute("data-plot-id");
      const start=await center(next.locator(".plot-axis-y .low"));
      await begin();
      await drag(start,{x:start.x,y:start.y+14});
      await page.waitForFunction(id=>document.querySelector(".plot-tile.active").dataset.plotId===id,targetId);
      await end("inactiveLimit");
      assert.equal(results.inactiveLimit.commands.filter(c=>c==="set_plot_axes").length,1);
      assert.ok(results.inactiveLimit.frames.every(f=>!f.dimmed&&!f.missing&&!f.hidden));
      assert.deepEqual(await page.evaluate(()=>view.gates[0]),moved);
    }
    assert.deepEqual(errors,[]);
    console.log("Verified counts",results.draw.count,results.move.count,results.smallCount);
  } catch(e) {
    console.log(await page.evaluate(()=>({text:document.body.innerText.slice(0,900),dnd:JSON.stringify(window.dnd),commands:window.trace?.commands})));
    await page.screenshot({path:out+"/failure.png"});
    throw e;
  } finally {
    fs.writeFileSync(out+"/frames.json", JSON.stringify(results,null,2));
    await browser.close();
  }
}
test().catch(e=>{console.error(e);process.exitCode=1});
