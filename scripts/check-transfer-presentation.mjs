// node scripts/check-transfer-presentation.mjs [dist] with Playwright installed.
// Mock only the library and static file delivery. SDs run through the normal
// multi-sample NCF import, worker, canvas, tree, project export and reader.
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {syntheticFcs} from './synthetic-exchange.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const dist = path.resolve(process.argv[2] || 'dist');
const sha = 'a'.repeat(64);
const origin = 'http://127.0.0.1:42421';
const color = '#ad1669', previous = '#218877';
const wells = [1,2,0].map((hits,i) => {
  const id = String(i+1), well = 'A'+id, sc = '8', name = 'Synthetic '+id;
  const {bytes,names:channels} = syntheticFcs({FLOWFORGE_NCF_SD:id,FLOWFORGE_NCF_SC:sc});
  // Equal axis limits, different gate membership. The last two channels
  // retain their synthetic fluorescence values and a compensation matrix.
  for (let j=0;j<4;j++) for (let k=0;k<2;k++) {
    const value = j===0 ? 5000 : j<=hits ? 50000 : 125000;
    bytes.writeFloatLE(value,1024+j*16+k*4);
  }
  const settings = {x:0,y:1,x_transform:{type:'linear'},y_transform:{type:'linear'},max_points:200};
  const owner = 'ncf-'+id+'-p1';
  const plots = [{id:owner,name:'Plot 1',kind:'scatter',ranges:{},settings}];
  const shape = {type:'rectangle',x_min:10000,x_max:80000,y_min:15000,y_max:110000};
  const gates = i===2 ? [] : [{id:'ncf-'+id+'-g1',owner,name:i?'Old':'P1',shape}];
  const compensation = {method:'compensation',channels:[2,3],matrix:[[1,i===0?0.12:0],[0,1]]};
  const spec = {sd:id,sc,well,plate:'Test',events:4,channels,compensation,plots,gates};
  const tube = {id,sc,name,well,group:'Specimen',groupId:'7',channels,events:4,filtered:0,time:'',
    plots:[],compensation,spec,gates:gates.map(g=>({id:1,name:g.name,plotId:1,parentId:null,
      stat:{inGate:hits,expired:false,filteredInGate:0}}))};
  return {tube,bytes};
});
const samples=wells.map(w=>w.tube);
const failures=[], observations=[];
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1460,height:900},serviceWorkers:'block'});
page.setDefaultTimeout(6500);
let saved;
page.on('pageerror',e=>failures.push(String(e)));
await page.context().route('**/*',route=>{
  const req=route.request(), url=new URL(req.url()), p=url.pathname;
  if (req.method()==='GET' && url.origin===origin) {
    if(p==='/') return route.fulfill({contentType:'text/html',body:
      fs.readFileSync(path.join(dist,'index.html'),'utf8')
        .replace('<head>','<head><meta name="flow-service"><meta name="flow-review">')});
    if(p==='/api/library')return route.fulfill({json:{files:[{id:sha,digest:sha,path:'Test.ncf',
      size:1,cached:true,samples}],edits:[]}});
    if(p==='/api/ncf-analysis/'+sha)return route.fulfill({json:{name:'Test.ncf',size:1,sha,samples}});
    if(p.startsWith('/api/sample/'+sha+'/')){
      const {bytes}=wells[Number(p.split('/').at(-1))-1];
      return route.fulfill({body:bytes,headers:{'X-Sample-Bytes':String(bytes.length)}});
    }
    if(p==='/review.json')return route.fulfill({body:saved,contentType:'application/json'});
    if(/^\/(assets|wasm)\//.test(p)||p==='/favicon.svg')return route.fulfill({path:path.join(dist,p)});
  }
  failures.push(req.method()+' '+p);
  return route.abort();
});
await page.addInitScript(()=>{
  localStorage.setItem('flowforge.locale','en-US');
  localStorage.setItem('flowforge.web.studio.theme.v1','Light');
  const ctx=CanvasRenderingContext2D.prototype;
  // One rectangular gate per SD. Observe the actual outline and caption
  // painted together, including the target-specific percentage.
  const {rect,stroke,fillText,clearRect}=ctx;
  ctx.clearRect=function(...args){
    delete this.canvas.gate;
    delete this.canvas.ink;
    this.hasRect=false;
    return clearRect.apply(this,args);
  };
  ctx.rect=function(...args){this.hasRect=true;return rect.apply(this,args)};
  ctx.stroke=function(...args){
    if(this.hasRect)this.canvas.ink=this.strokeStyle;
    this.hasRect=false;
    return stroke.apply(this,args);
  };
  ctx.fillText=function(text,x,y,...args){
    if(/^(P1|Old) .*%$/.test(text))this.canvas.gate={text,x,y,color:this.canvas.ink};
    return fillText.call(this,text,x,y,...args);
  };
});
const tree=page.locator('summary[data-tree-sample]');
const row=n=>tree.nth(n-1);
async function select(n) {
  await page.locator('#gate-manager[aria-busy=false]').waitFor({state:'attached'});
  if(await row(n).getAttribute('aria-current')!=='true')await row(n).click();
  await page.waitForFunction(n=>document.querySelector('#gate-manager[aria-busy=false]') &&
    document.querySelectorAll('summary[data-tree-sample]')[n-1]?.ariaCurrent==='true',n);
}
async function read(n,expected) {
  await select(n);
  const canvas=await page.waitForFunction(expected=>
    [...document.querySelectorAll('.plot-tile.active .plot-frame > canvas')]
      .find(c=>c.gate?.text.startsWith(expected)),expected);
  return canvas.evaluate(c=>c.gate);
}
async function style(n,name,hex,dy) {
  await select(n);
  await page.locator('.gate-swatch').first().click();
  await page.locator('[data-gate-hex]').fill(hex);
  await page.locator('[data-gate-hex]').press('Enter');
  const gate=await read(n,name);
  assert.equal(gate.color,hex);
  const frame=await page.locator('.plot-tile.active .plot-frame > canvas').first().boundingBox();
  const x=frame.x+gate.x+10, y=frame.y+gate.y;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+18,y+dy,{steps:8});
  await page.mouse.up();
  await page.waitForFunction(y=>[...document.querySelectorAll('.plot-frame > canvas')].some(c=>c.gate?.y>y+10),gate.y);
  return read(n,name);
}
async function download(){
  await page.locator('.ff-file-menu').click();
  const [file]=await Promise.all([page.waitForEvent('download'),
    page.getByRole('menuitem',{name:'Download JSON',exact:true}).click()]);
  return fs.readFileSync(await file.path(),'utf8');
}
async function savePackage(){
  await page.locator('.ff-file-menu').click();
  await page.getByRole('menuitem',{name:'Save package…'}).click();
  const [file]=await Promise.all([page.waitForEvent('download'),
    page.getByRole('button',{name:'Verify and download'}).click()]);
  return fs.readFileSync(await file.path());
}
async function openPackage(buffer){
  await page.keyboard.press('Control+o');
  await page.locator('dialog input[type=file][accept*=".ffpack"]').setInputFiles({
    name:'saved.ffpack',mimeType:'application/octet-stream',buffer
  });
  await page.getByRole('button',{name:'Verify and open'}).click();
  await page.locator('dialog.ff-confirmation[open] [data-ff-accept]').click();
  await page.locator('.ff-package').waitFor({state:'hidden'});
}
async function history(action){
  await page.locator('.studio-menu').getByText('Edit',{exact:true}).click();
  await page.getByRole('menuitem',{name:new RegExp('^'+action)}).click();
}
function checkProject(before,after,scope) {
  const original=before.session.samples, rows=after.session.samples;
  assert.equal(rows.length,3);
  assert.deepEqual(rows.map(s=>s.original),original.map(s=>s.original));
  assert.deepEqual(rows.map(s=>s.post_gain),original.map(s=>s.post_gain));
  const source=rows[0], presentation=after.flowforge_presentation;
  assert.notDeepEqual(original[1].compensation_state,source.compensation_state);
  const getStyle=s=>presentation.gateStyles.gates.find(g=>g.sample===s.id&&g.gate===s.gates[0].id)?.style;
  const getOffset=s=>presentation.labels.find(p=>p.sample===s.id&&p.plot===s.plots[0].id)
    ?.value.find(([gate])=>gate===s.gates[0].id)?.[1];
  assert.equal(getStyle(source).color,color);
  assert.ok(getOffset(source)?.some(v=>v!==0));
  for(const target of rows.slice(1,scope==='sample'?2:3)){
    assert.equal(target.gates.length,1);
    assert.notEqual(target.gates[0].id,source.gates[0].id);
    assert.deepEqual(target.compensation_state,source.compensation_state);
    assert.equal(getStyle(target)?.color,color);
    assert.equal(getStyle(target)?.colorMembers,false);
    assert.deepEqual(getOffset(target),getOffset(source));
  }
  if(scope==='sample')assert.deepEqual(rows[2],original[2]);
}
try {
  for(const scope of ['sample','specimen']){
    await page.goto(origin+'/?ncf='+sha+'&sha='+sha+'&sd=1');
    await row(3).waitFor();
    assert.deepEqual(await tree.evaluateAll(rows=>rows.map(r=>r.dataset.sd)),['1','2','3']);
    await page.locator('.gate-divider').press('Home');
    await page.locator('.dock-heading').getByRole('button',{name:'Gate Manager',exact:true}).click();
    const old=await style(2,'Old',previous,20);
    const source=await style(1,'P1',color,45);
    const before=JSON.parse(await download());
    const target=scope==='sample'?row(2):page.locator('.experiment-specimen summary[data-branch-id]').first();
    await row(1).dragTo(target);
    const result=await read(2,'P1');
    console.log(scope,{source,result});
    saved=await download();
    const after=JSON.parse(saved);
    const archive=await savePackage();
    await history('Undo');
    assert.deepEqual(await read(2,'Old'),old);
    const undone=JSON.parse(await download());
    assert.deepEqual(undone.session.samples,before.session.samples);
    assert.deepEqual(undone.flowforge_presentation.gateStyles,before.flowforge_presentation.gateStyles);
    assert.deepEqual(undone.flowforge_presentation.labels,before.flowforge_presentation.labels);
    await history('Redo');
    assert.deepEqual(await read(2,'P1'),result);
    const third=scope==='specimen' ? await read(3,'P1') : undefined;
    await page.goto(origin);
    assert.deepEqual(await read(2,'P1'),result);
    if(third)assert.deepEqual(await read(3,'P1'),third);
    saved=JSON.stringify(before);
    await page.goto(origin);
    assert.deepEqual(await read(2,'Old'),old);
    await openPackage(archive);
    assert.deepEqual(await read(2,'P1'),result);
    if(third)assert.deepEqual(await read(3,'P1'),third);
    observations.push({scope,before,after,source,result,third});
  }
  // A default palette color used to follow the new gate ID after a drop.
  // Use an ordinary project with non-unit gains on a fluorescence channel.
  const automatic=structuredClone(observations[0].before);
  const src=automatic.session.samples[0];
  const styles=automatic.flowforge_presentation.gateStyles;
  styles.gates=styles.gates.filter(g=>g.sample!==src.id);
  automatic.version=Math.max(automatic.version,75);
  automatic.session.samples[1].post_gain=[1,1,1.25,1];
  saved=JSON.stringify(automatic);
  await page.goto(origin);
  const palette=await read(1,'P1');
  await row(1).dragTo(row(2));
  const applied=await read(2,'P1');
  saved=await download();
  const serialized=JSON.parse(saved);
  console.log('automatic',{palette,applied});
  assert.deepEqual(serialized.session.samples[1].post_gain,[1,1,1.25,1]);
  await page.goto(origin);
  assert.deepEqual(await read(2,'P1'),applied);
  // SD3 differs only on the marker of a compensation channel unused by the
  // plot. A specimen drop must not partially replace SD2 or its appearance.
  automatic.session.samples[2].original.channels[3].label='Different';
  saved=JSON.stringify(automatic);
  await page.goto(origin);
  await select(1);
  const blocked=await download();
  await row(1).dragTo(page.locator('.experiment-specimen summary[data-branch-id]').first());
  await page.locator('.workbench-message[role=alert]').filter({hasText:/FL2-A|compensation channel/}).waitFor();
  assert.equal(await download(),blocked);
  assert.deepEqual(applied,{...palette,text:'P1 · 50%'});
  console.log('PASS automatic color, non-unit post gain and failed specimen rollback');
  for (const {scope,before,after,source,result,third} of observations) {
    assert.equal(source.text,'P1 · 25%');
    assert.deepEqual(result,{...source,text:'P1 · 50%'});
    if(third)assert.deepEqual(third,{...source,text:'P1 · 0%'});
    checkProject(before,after,scope);
    console.log('PASS',scope,'drop, undo, redo, JSON and package reload, target percentages');
  }
  assert.deepEqual(failures,[]);
} catch(error){
  console.error(failures,(await page.locator('body').innerText()).slice(0,1100));
  console.error(await page.locator('.plot-frame canvas').evaluateAll(cs=>cs.map(c=>[c.gate,c.ink,c.getAttribute('aria-description')])));
  throw error;
} finally {
  await browser.close();
}
