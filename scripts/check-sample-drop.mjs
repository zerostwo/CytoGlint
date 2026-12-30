// node scripts/check-sample-drop.mjs [dist] [screenshot-dir] with local Playwright.
// DELAY=0 runs at normal speed. Otherwise only dispatch of the replacement
// command is delayed, so the pending UI can be sampled even with four events.
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {ENGINE_VERSION} from '../src/engine-version.ts';
import {splitPresentation} from '../src/project-presentation.ts';
import {readExchange} from './synthetic-exchange.mjs';
import {syntheticWell,serveExperiment,downloadProject} from './workbench-fixture.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const delay=Number(process.env.DELAY??220);
const out=process.argv[3];
const dist=path.resolve(process.argv[2]||'dist');
if(out)fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1460,height:900},serviceWorkers:'block'});
page.setDefaultTimeout(7000);
const wells=[1,2,0,3].map((hits,i)=>syntheticWell(i+1,hits,3));
// Give each destination a visibly different first plot and a different
// starting gate (SD3 starts without one). A no-op must not pass the checks.
for (const {tube:{spec}} of wells.slice(1)) {
  const first=spec.plots[0];
  first.settings={...first.settings,x:1,y:0};
  if(spec.gates.length)spec.gates[0].shape.x_min=20000;
}
const {url,failures}=await serveExperiment(page,dist,wells);
const row=id=>page.locator('summary[data-sd="'+id+'"]');
await page.addInitScript(delay=>{
  localStorage.setItem('flowforge.locale','en-US');
  localStorage.setItem('flowforge.web.studio.theme.v1','Light');
  const send=Worker.prototype.postMessage;
  window.commands=[];
  Worker.prototype.postMessage=function(message,...args){
    window.commands.push(message.command);
    if(delay && message.command==='replace_sample_analysis')
      return void setTimeout(()=>send.call(this,message,...args),delay);
    return send.call(this,message,...args);
  };
  const ctx=CanvasRenderingContext2D.prototype;
  const {clearRect,strokeRect,fillText}=ctx;
  ctx.clearRect=function(...args){
    this.canvas.handles=0;
    return clearRect.apply(this,args);
  };
  ctx.strokeRect=function(x,y,w,h){
    if(w===6 && h===6 && this.strokeStyle==='#0759aa')this.canvas.handles=(this.canvas.handles||0)+1;
    return strokeRect.call(this,x,y,w,h);
  };
  ctx.fillText=function(text,x,y,...args){
    if(/^(P1|Old) .*%$/.test(text))this.canvas.gate={text,x,y};
    return fillText.call(this,text,x,y,...args);
  };
},delay);

// Observe the actual canvas bitmap as well as the selected gate. React can
// leave data-gates-selected intact while erasing just the screen handles.
function observe(){
  const all=selector=>[...document.querySelectorAll(selector)];
  const areas={toolbar:'.studio-quick button',titles:'.plot-titlebar .plot-focus',
    axes:'button.plot-axis',tree:'#experiment-manager button'};
  const controls=Object.entries(areas).map(([name,selector])=>[name,all(selector).filter(n=>
    n.offsetWidth && !n.disabled && getComputedStyle(n).opacity==='1')]);
  const canvases=all('.plot-frame > canvas');
  const pixels=canvases.map(c=>c.toDataURL());
  const frames=window.framesSeen=[];
  window.commands=[];
  function read(){
    const busy=document.querySelector('#gate-manager').ariaBusy==='true';
    const faded=controls.filter(([,nodes])=>nodes.some(n=>!n.isConnected||+getComputedStyle(n).opacity<1)).map(([k])=>k);
    const handles=canvases.at(-1).handles;
    frames.push({busy,faded,handles,
      changed:canvases.some((c,i)=>!c.isConnected||c.toDataURL()!==pixels[i]),
      locked:controls.filter(([area])=>area==='titles'||area==='axes').every(([,nodes])=>nodes.every(n=>n.disabled)),
      active:document.querySelector('summary[data-sd][aria-current=true]')?.dataset.sd});
    window.tick=requestAnimationFrame(read);
  }
  read();
  return controls.map(([k,nodes])=>[k,nodes.length]);
}
async function shot(name){
  if(out)await page.screenshot({path:path.join(out,name+'.png')});
}
async function snapshot(){
  return JSON.parse(await downloadProject(page)).session.samples;
}
async function history(action){
  await page.locator('.studio-menu').getByText('Edit',{exact:true}).click();
  await page.getByRole('menuitem',{name:new RegExp('^'+action)}).click();
  return snapshot();
}
// Reopen a fresh copy and compare the compensated FCS events to each
// target's original bytes, independently of the saved matrix and labels.
async function verifyResult(project){
  const dir=path.join(dist,'wasm',ENGINE_VERSION);
  const engine=await import(pathToFileURL(path.join(dir,'flow_core.js')));
  await engine.default({module_or_path:fs.readFileSync(path.join(dir,'flow_core_bg.wasm'))});
  const analyzer=new engine.Analyzer();
  try {
    const view=JSON.parse(analyzer.import_project(splitPresentation(project).text));
    assert.deepEqual(view.samples.map(s=>s.gates[0].count),[1,2,0,3]);
    for (const [index,s] of view.samples.entries()){
      const original=readExchange(wells[index].bytes,'FCS3.1').events;
      const corrected=original.map(([x,y,a,b])=>[x,y,Math.fround(a-0.12*b),b]);
      for(const raw of [true,false]){
        const bytes=analyzer.export_event_selection(JSON.stringify({
          sample_id:s.id,gate_id:null,expected_count:4,format:'fcs31',range:'default',aliases:false,raw,
        }));
        assert.deepEqual(readExchange(bytes,'FCS3.1').events,raw?original:corrected);
      }
    }
  } finally {analyzer.free()}
}
const problems=[];
try {
  await page.goto(url);
  await row(4).waitFor();
  const tile=page.locator('.plot-tile').nth(2);
  const canvas=tile.locator('.plot-frame > canvas').first();
  const gate=await tile.locator('.plot-frame > canvas').evaluateAll(cs=>cs.find(c=>c.gate)?.gate);
  const box=await canvas.boundingBox();
  await page.mouse.click(box.x+gate.x+6,box.y+gate.y);
  await page.waitForFunction(()=>[...document.querySelectorAll('.plot-frame > canvas')].at(-1)?.handles===8);
  await shot('before');
  const states=[await snapshot()];
  for (const [from,to] of [[1,4],[4,2],[2,3]]) {
    const counts=await page.evaluate(observe);
    assert.ok(counts.every(([,n])=>n>0),JSON.stringify(counts));
    await row(from).dragTo(row(to));
    if(out && delay) {
      await page.locator('#gate-manager[aria-busy=true]').waitFor({state:'attached'});
      await shot('pending-'+from);
    }
    await page.waitForFunction(()=>window.commands.includes('replace_sample_analysis') &&
      document.querySelector('#gate-manager[aria-busy=false]') &&
      document.querySelector('.plot-toast')?.textContent.includes('Analysis and compensation replaced · 1 sample · Undo available'));
    const {frames,commands}=await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>{
      cancelAnimationFrame(window.tick);
      resolve({frames:window.framesSeen,commands:window.commands});
    })));
    assert.equal(commands.filter(c=>c==='replace_sample_analysis').length,1);
    assert.ok(!commands.includes('select_sample'));
    assert.equal(await page.locator('[data-replacing-analysis],[data-plot-wait]').count(),0);
    assert.ok(frames.every(f=>f.active==='1'));
    const pending=frames.filter(f=>f.busy);
    if(delay)assert.ok(pending.length && pending.every(f=>f.locked));
    const bad=frames.filter(f=>f.faded.length || f.handles!==8 || f.changed);
    console.log({from,to,counts,frames:frames.length,pending:pending.length,unstable:bad.length,example:bad[0]});
    if(bad.length)problems.push({from,to,frame:bad[0]});
    const before=states.at(-1), after=await snapshot();
    states.push(after);
    const src=before[from-1], target=after[to-1];
    assert.deepEqual(after.map(s=>s.original),states[0].map(s=>s.original));
    for(let i=0;i<after.length;i++)if(i!==to-1)assert.deepEqual(after[i],before[i]);
    assert.notDeepEqual(before[to-1].compensation_state,src.compensation_state);
    assert.deepEqual(target.compensation_state,src.compensation_state);
    assert.deepEqual(target.post_gain,before[to-1].post_gain);
    assert.equal(target.plots.length,3);
    assert.notDeepEqual(before[to-1].plots[0].settings,src.plots[0].settings);
    assert.deepEqual(target.plots.map(p=>p.settings),src.plots.map(p=>p.settings));
    assert.equal(target.gates.length,1);
    assert.equal(target.gates[0].owner_plot_id,target.plots[2].id);
    assert.notEqual(target.gates[0].id,src.gates[0].id);
    assert.notDeepEqual(before[to-1].gates[0]?.shape,src.gates[0].shape);
    assert.deepEqual(target.gates[0].shape,src.gates[0].shape);
    assert.equal(target.gates[0].name,'P1');
  }
  for(const state of states.slice(0,-1).reverse())assert.deepEqual(await history('Undo'),state);
  for(const state of states.slice(1))assert.deepEqual(await history('Redo'),state);
  await verifyResult(await downloadProject(page));
  assert.deepEqual(failures,[]);
  assert.deepEqual(problems,[]);
  console.log('PASS SD1 → SD4 → SD2 → SD3, locks, handles, plots, compensation, raw events, undo and redo');
} finally {await browser.close()}
