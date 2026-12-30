// Run from the project root after a production build. Playwright must be
// available locally. All fixtures are generated here. There is no NCF file.
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import {syntheticFcs} from './synthetic-exchange.mjs';
import { ENGINE_VERSION } from '../src/engine-version.ts';
const engine = new URL(`../public/wasm/${ENGINE_VERSION}/`, import.meta.url);
const { default: init, Analyzer } = await import(new URL('flow_core.js', engine));

const {chromium} = createRequire(import.meta.url)('playwright');
const dist = path.resolve(process.env.DIST_DIR || 'dist');
const output = path.resolve(process.env.EVIDENCE_DIR || 'output/playwright/transfer');
fs.mkdirSync(output,{recursive:true});
await init({module_or_path:fs.readFileSync(new URL('flow_core_bg.wasm', engine))});
const a = new Analyzer();
const dispatch=(command,payload)=>JSON.parse(a.dispatch(command,JSON.stringify(payload)));
const ids=Array.from({length:5}, (_, i)=>dispatch("demo",{events:500+i}).active_id);
const source=dispatch('select_sample',{id:ids[0]}).samples[0];
const rectangle={type:'rectangle',x_min:1,x_max:6,y_min:1,y_max:8};
dispatch('add_gate',{name:'Gate Synthetic',plot_id:source.plots[0].id,shape:rectangle});
const sourceGains=[1,1,1.5,1,1,1];
dispatch('set_post_gain',{sample_id:source.id,channels:source.channels.map(c=>c.name),expected:null,gains:sourceGains});
const project=JSON.parse(a.export_project());
const group=(id,name)=>({id,kind:'group',control:null,name,parent_id:null,sample_ids:[]});
const specimen=(id,parent_id,name,sample_ids)=>({id,kind:'specimen',control:null,name,parent_id,sample_ids});
project.version=Math.max(project.version,15);
project.session.experiment_hierarchy={name:'Synthetic',nodes:[
  group('gr-a','One'),group('gr-b','Two'),specimen('x','gr-a','Tubes',ids.slice(0,2)),
  specimen('y','gr-a','Cells',[ids[2]]),specimen('z','gr-b','Tubes',ids.slice(3)),
]};
for (let i=0;i<ids.length;i++) project.session.samples[i].original.name='Synthetic '+(i+1);
for (let i=0;i<ids.length;i++) project.session.samples[i].compensation_group=i<3?"scope:gr-a":"scope:gr-b";
// The axis transformation is asinh(x/150). The synthetic X values yield
// exactly 133/501 and 72/502 hits. On the reversed detector layout, mistakenly
// using the original numeric indices would yield zero hits.
const bits=x=>new Uint32Array(new Float32Array([x]).buffer)[0];
for(const [index,hits] of [[1,133],[2,72]]){
  const {channels,column_bits:columns}=project.session.samples[index].original;
  columns[0].fill(bits(100000)).fill(bits(1000),0,hits);
  columns[1].fill(bits(80000));
  if(index===1){
    [channels[0],channels[1]]=[channels[1],channels[0]];
    [columns[0],columns[1]]=[columns[1],columns[0]];
  }
}
project.session.samples.at(-1).original.channels[0].name='Missing-A';
const readback=JSON.parse(a.import_project(JSON.stringify(project)));
assert.equal(readback.experiment_hierarchy.nodes.length,5);
assert.equal(readback.samples[0].gates.length,1);
assert.equal(readback.samples[4].channels[0].name,'Missing-A');
a.free();

// Test the existing in-memory well review API with generated float FCS and
// synthetic descriptors. Never open, author or parse a third-party archive.
function makeWell(id) {
  const channels=['FSC-A','SSC-A','FL1-A','FL2-A'];
  const labels=['Size',id==='4'?'Different':'Complexity','Green','Orange'];
  const events=200, well='A'+id;
  const raw=Buffer.alloc(1024+events*16,32);
  const fields={$BEGINANALYSIS:0,$ENDANALYSIS:0,$BEGINSTEXT:0,$ENDSTEXT:0,$BEGINDATA:1024,
    $ENDDATA:raw.length-1,$BYTEORD:'1,2,3,4',$DATATYPE:'F',$MODE:'L',$NEXTDATA:0,$PAR:4,
    $TOT:events,FLOWFORGE_NCF_SD:id,FLOWFORGE_NCF_SC:'8'};
  for(const [i,c] of channels.entries()){
    const p='$P'+(i+1);
    Object.assign(fields,{[p+'N']:c,[p+'S']:labels[i],[p+'R']:262144,[p+'E']:'0,0',[p+'B']:32});
  }
  const text='|'+Object.entries(fields).flat().join('|')+'|';
  raw.write('FCS3.1    '+[58,57+text.length,1024,raw.length-1,0,0].map(v=>String(v).padStart(8)).join('')+text);
  for(let i=0;i<events*4;i++) raw.writeFloatLE((i*71*Number(id))%1000,1024+i*4);
  const settings={x:0,y:1,x_transform:{type:'linear'},y_transform:{type:'linear'},max_points:200};
  const plots=[{id:'ncf-'+id+'-p1',name:'Synthetic '+id,kind:'scatter',ranges:{},settings}];
  const gates=id==='1'?[{id:'ncf-1-g1',name:'First',owner:'ncf-1-p1',shape:{...rectangle,x_min:0,x_max:650,y_min:0,y_max:900}}]:[];
  const compensation={method:'compensation',channels:[2,3],matrix:[[1,0],[0,1]]};
  const spec={sd:id,sc:'8',well,plate:'Test',events,channels,compensation,plots,gates};
  const engine=new Analyzer();
  const data=JSON.parse(engine.import_ncf_review('Synthetic '+id,raw,JSON.stringify(spec)));
  engine.free();
  const tube={id,sc:'8',name:'Synthetic '+id,well,group:Number(id)>2?'Second':'First',groupId:Number(id)>2?'9':'7',channels,labels,events,
    filtered:0,time:'',plots:[],gates:gates.map(g=>({id:1,name:g.name,plotId:1,parentId:null,
      stat:{inGate:data.samples[0].gates[0].count,expired:false,filteredInGate:0}})),compensation,spec};
  return {raw,tube};
}
const wells=['1','2','3','4'].map(makeWell);
const sha='a'.repeat(64);
const snapshot={sha,size:1,name:'Synthetic plate',samples:wells.map(w=>w.tube)};
const failures=[];
const accessed=[];
let wasmRequests=0;
const server=http.createServer((req,res)=>{
  const p=new URL(req.url,'http://localhost').pathname;
  const send=(type,body,headers={})=>{res.writeHead(200,{'Content-Type':type,...headers});res.end(body);};
  if(req.method!=='GET'){failures.push(req.method+' '+p);res.writeHead(405);return res.end();}
  if (p==='/') {
    const app=req.url.includes('standalone')?'':'<meta name="flow-service"/>';
    return send('text/html',fs.readFileSync(path.join(dist,'index.html'),'utf8')
      .replace('<head>','<head>'+app+'<meta name="flow-review"/>'));
  }
  if(p==='/review.json'){
    const out=structuredClone(project);
    if(req.headers.referer?.includes("specimen=")){
      const {nodes}=out.session.experiment_hierarchy;
      nodes.find(n=>n.id==='x').sample_ids=ids.slice(0,3);
      nodes.find(n=>n.id==='y').sample_ids=[];
      if(req.headers.referer.includes("specimen=blocked"))out.session.samples[2].original.channels[0].name="Missing-A";
    }
    if(req.headers.referer?.includes("valid=1"))out.session.samples.at(-1).original.channels[0].name="FSC-A";
    return send('application/json',JSON.stringify(out));
  }
  if(p==='/api/library')return send('application/json',JSON.stringify({
    files:[{id:sha,digest:sha,path:'Test.ncf',size:1,cached:true,samples:wells.map(({tube})=>({
      id:tube.id,sc:tube.sc,name:tube.name,channels:tube.channels,events:tube.events,
    }))}],edits:[],
  }));
  if(p==='/api/ncf-analysis/'+sha)return send('application/json',JSON.stringify(snapshot));
  if(p.startsWith('/api/sample/'+sha+'/')){
    const w=wells.find(w=>w.tube.id===p.split('/').at(-1));
    accessed.push(w?.tube.id);
    if(w)return send('application/octet-stream',w.raw,{'X-Sample-Bytes':String(w.raw.length)});
  }
  if(/^\/(assets|wasm)\/[a-zA-Z_0-9./-]+$/.test(p)||p==='/favicon.svg'){
    const file=path.join(dist,p);
    const mime={'.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.svg':'image/svg+xml'}[path.extname(p)];
    if(mime==='application/wasm')wasmRequests++;
    if(mime&&fs.existsSync(file))return send(mime,fs.readFileSync(file),{'Cache-Control':'private, no-store'});
  }
  failures.push('unexpected '+p);res.writeHead(404);res.end();
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true});
const page=await browser.newPage({viewport:{width:1360,height:840}});
page.setDefaultTimeout(5500);
await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
await page.addInitScript(()=>{
  window.transfers=[];
  const Native=window.Worker;
  window.Worker=class extends Native{
    constructor(...args){
      super(...args);
      this.addEventListener('message',({data})=>{
        const {action,result,error}=data;
        if(error || result?.samples?.length || action==='preview_template'){
          window.transfers.push({action,error,active:result?.active_id,rows:result?.samples?.map(s=>({
            id:s.id,plots:s.plots.length,gates:s.gates.map(g=>[g.name,g.count]),events:s.events,
            post:s.post_gain,compensation:s.compensation_state,
          }))});
        }
      });
    }
  };
});
page.on('pageerror',e=>failures.push('page: '+e));
const menu=async name=>page.locator('.studio-menu').getByText(name,{exact:true}).click();
const item=name=>page.getByRole('menuitem',{name});
const dialog=page.locator('dialog[open]').last();
const shot=async name=>page.screenshot({path:path.join(output,name+'.png')});
const rows=()=>dialog.locator('tbody tr');
const check=()=>dialog.getByRole('checkbox',{name:/^Confirm applying/});
const selected=()=>dialog.locator('tbody input:checked').count();
const chooseScope=scope=>dialog.getByLabel('Target scope').selectOption(scope);
const apply=()=>dialog.getByRole('button',{name:/^Apply \(/});
const click=label=>dialog.getByRole('button',{name:label,exact:true}).click();
const open=async(name='Gate')=>{await menu(name);await item(/Apply plots and gates/).click();};
const monitor=action=>page.evaluate(kind=>window.transfers.filter(t=>t.action===kind),action);
const after=async(action,n=1)=>{
  await page.waitForFunction(([kind,n])=>window.transfers.filter(t=>t.action===kind).length>=n,[action,n]);
  return (await monitor(action))[n-1];
};
const checked=async()=>{
  await check().waitFor();
  assert(await apply().isDisabled());
  await check().check();
  assert(await apply().isEnabled());
};
const history=async(action,n)=>{
  await menu('Edit');
  await item(new RegExp('^'+action)).click();
  return (await after(action.toLowerCase()+'_edit',n)).rows;
};
const gateCounts=rows=>rows.map(row=>row.gates.length);
const overlays=()=>page.locator('.ncf-tube[data-group-gates=true]').count();
const wellApply=()=>dialog.getByRole('button',{name:'Check and apply'});
const wellConfirm=()=>dialog.getByRole('checkbox',{name:/^Check channels/});
try{
  await page.goto(origin+"/?specimen=blocked");
  await page.waitForFunction(()=>window.transfers.some(t=>t.rows?.length===5));
  // Two similarly named specimens in different branches must never share
  // gates from a drop. Check both pointer and keyboard entry points.
  const treeSource=page.locator('[data-tree-sample]').first();
  const ownSpecimen=page.locator('[data-branch-id="x"]');
  await treeSource.dragTo(ownSpecimen);
  const error=page.locator('.workbench-message[role=alert]');
  await error.waitFor();
  assert.match(await error.innerText(),/channel|FSC-A/i);
  assert.equal(await dialog.count(),0);
  assert.equal((await monitor('apply_template')).length,0);
  await page.goto(origin+"/?specimen=ok");
  await page.waitForFunction(()=>window.transfers.some(t=>t.rows?.length===5));
  await treeSource.focus();
  await treeSource.press('Shift+F10');
  await page.locator('[data-specimen-action="gates"]').press('Enter');
  await dialog.locator('li').first().waitFor();
  assert.equal(await dialog.locator('li').count(),2);
  assert.match(await dialog.locator('li').first().innerText(),/Synthetic 2/);
  assert.match(await dialog.locator('li').last().innerText(),/Synthetic 3/);
  await page.keyboard.press('Escape');
  assert.equal((await monitor('apply_template')).length,0);
  await treeSource.dragTo(ownSpecimen);
  const byDrag=(await after('replace_sample_analysis')).rows;
  assert.equal(await dialog.count(),0);
  await shot('specimen-drop');
  const beforeDrag=(await monitor('import_project'))[0].rows;
  assert.deepEqual(gateCounts(byDrag),[1,1,1,0,0]);
  assert.deepEqual(byDrag.slice(1,3).map(s=>[s.gates[0][1],s.events]),[[133,501],[72,502]]);
  assert(byDrag.slice(1,3).every(s=>!s.post && !s.compensation));
  assert.deepEqual(byDrag[0],beforeDrag[0]);
  assert.deepEqual(byDrag.slice(3),beforeDrag.slice(3));
  assert.deepEqual(await history('Undo',1),beforeDrag);
  assert.deepEqual(await history('Redo',1),byDrag);
  assert.deepEqual(await history('Undo',2),beforeDrag);
  console.log('PASS drag to own specimen, keyboard cancellation, incompatible channel blocked, namesake excluded, 133/501 and 72/502 hits, undo');
  await page.getByRole('button',{name:'New specimen…',exact:true}).click();
  const create=page.locator('.experiment-organization-modal');
  await create.getByRole('textbox').fill('Test specimen');
  await create.locator('.modal-footer button.primary').click();
  const addedSpecimen=page.locator('details.experiment-specimen').filter({hasText:'Test specimen'});
  await addedSpecimen.waitFor();
  const picker=page.waitForEvent('filechooser');
  await addedSpecimen.getByRole('button',{name:'Import FCS files into Test specimen'}).click();
  await (await picker).setFiles(['A','B'].map(id=>({
    name:'Tube '+id+'.fcs',mimeType:'application/octet-stream',buffer:syntheticFcs({Sample:id}).bytes,
  })));
  await click('Import (2)');
  await addedSpecimen.locator('[data-tree-sample]').nth(1).waitFor();
  assert.equal(await addedSpecimen.locator('[data-tree-sample]').count(),2);
  assert.equal(await page.locator('[data-tree-sample]').count(),7);
  const imported=(await after('import_fcs_batch')).rows;
  assert.deepEqual(imported.slice(0,5),beforeDrag);
  assert.deepEqual(imported.slice(5).map(s=>s.events),[4,4]);
  await shot('specimen-import');
  console.log('PASS create specimen and import two FCS samples directly into the new branch');
  await page.goto(origin);
  await page.waitForFunction(()=>window.transfers.some(t=>t.rows?.length===5));
  const row=i=>page.locator('summary[data-tree-sample="'+ids[i]+'"]');
  const initial=(await monitor('import_project'))[0].rows;
  await row(1).click();
  assert.equal((await after('select_sample')).active,ids[1]);
  assert.equal(await row(1).locator('.sample-expander').getAttribute('aria-expanded'),'false');
  await row(2).click({modifiers:['Control']});
  assert.equal(await page.locator('summary[data-tree-sample].tree-selected').count(),2);
  // The pointer selects one target even when both recipients are marked.
  for (const i of [1,2]) {
    await treeSource.dragTo(row(i));
    const changed=(await after('replace_sample_analysis',i)).rows;
    assert.equal(await dialog.count(),0);
    const expected=structuredClone(initial);
    expected[i].gates=[['Gate Synthetic',i===1?133:72]];
    assert.deepEqual(changed,expected);
    assert.deepEqual(await history('Undo',i),initial);
  }
  console.log('PASS single-click activation without expansion, same- and cross-specimen drops, selected siblings untouched');
  await page.goto(origin);
  await page.waitForFunction(()=>window.transfers.some(t=>t.rows?.length===5));
  await open();
  assert.equal(await rows().count(),4);
  assert.equal(await selected(),0);
  await click('All other samples');
  assert.equal(await selected(),4);
  await dialog.getByText(/incompatible/).waitFor();
  assert(await apply().isDisabled());
  await shot('blocked');
  await click('Select matching channels');
  assert.equal(await selected(),3);
  await checked();
  await chooseScope('x');
  assert.equal(await rows().count(),1);
  assert.equal(await selected(),0);
  assert(await apply().isDisabled());
  await click('All in scope');
  await checked();
  await chooseScope('gr-a');
  assert.equal(await rows().count(),2);
  assert.equal(await selected(),0);
  await click('All in scope');
  assert.equal(await selected(),2);
  await checked();
  await dialog.getByLabel('Apply mode').selectOption('replace');
  await checked();
  await dialog.getByLabel('Apply mode').selectOption('append');
  await checked();
  await rows().last().getByRole('checkbox').uncheck();
  assert.equal(await selected(),1);
  await checked();
  await click('All in scope');
  await checked();
  await shot('ordinary');
  assert.equal((await monitor('apply_template')).length,0);
  await apply().click();
  const applied=(await after('apply_template')).rows;
  assert.deepEqual(gateCounts(applied),[1,1,1,0,0]);
  assert.deepEqual(applied.map(r=>r.plots),[1,2,2,1,1]);
  assert.deepEqual(applied.map(r=>r.events),[500,501,502,503,504]);
  assert.deepEqual(applied.slice(1,3).map(row=>row.gates[0][1]),[133,72]);
  assert.deepEqual(applied[0].post,sourceGains);
  assert(applied.slice(1).every(row=>!row.post&&!row.compensation));
  const start=(await monitor('import_project'))[0].rows;
  assert.deepEqual(applied[0],start[0]);
  assert.deepEqual(applied.slice(3),start.slice(3));
  assert.deepEqual(gateCounts(await history('Undo',1)),[1,1,0,0,0]);
  assert.deepEqual(await history('Undo',2),start);
  assert.deepEqual(gateCounts(await history('Redo',1)),[1,1,0,0,0]);
  assert.deepEqual(await history('Redo',2),applied);
  console.log('PASS ordinary scope, incompatibility, confirmation reset, source/other unchanged, append and 2 undo + 2 redo',JSON.stringify(applied));
  await page.goto(origin+'/?valid=1');
  await page.waitForFunction(()=>window.transfers.some(t=>t.rows?.length===5));
  await open('Analysis');
  await click('All other samples');
  await checked();
  await dialog.getByLabel('Apply mode').selectOption('replace');
  await checked();
  await dialog.getByRole('checkbox',{name:/Also apply post gain/}).check();
  await checked();
  await shot('gain-opt-in');
  await apply().click();
  const all=(await after('apply_template')).rows;
  assert.deepEqual(gateCounts(all),[1,1,1,1,1]);
  assert.deepEqual(all.map(r=>r.plots),[1,1,1,1,1]);
  for (const row of all) assert.deepEqual(row.post,sourceGains);
  console.log('PASS all compatible loaded samples, replacement, explicit post gain',JSON.stringify(all));
  // A default file open starts at the selected SD but must import them all.
  accessed.length=0;
  await page.goto(origin+'/?ncf='+sha+'&sha='+sha+'&sd=2');
  const tree=page.locator('#experiment-manager');
  const sd=id=>tree.locator('summary[data-tree-sample][data-sd="'+id+'"]');
  const experiment=await after('finish_ncf');
  assert.deepEqual(accessed,['1','2','3','4']);
  assert.deepEqual(gateCounts(experiment.rows),[1,0,0,0]);
  assert.equal(experiment.active,experiment.rows[1].id);
  await sd(2).waitFor();
  assert.equal(await tree.locator('.raw-tabs').count(),0);
  assert.equal(await tree.locator('[data-tree-sample]').count(),4);
  assert.equal(await sd(2).getAttribute('aria-current'),'true');
  const branches=tree.locator('.experiment-specimen');
  assert.deepEqual(await branches.evaluateAll(nodes=>nodes.map(n=>Array.from(n.querySelectorAll('summary[data-sd]'),s=>s.dataset.sd))),[['1','2'],['3','4']]);
  assert.equal(await tree.locator('.raw-columns,.studio-columns,.experiment-sample > summary > small').count(),0);
  const fileNode=tree.locator('.experiment-root');
  const branch=branches.first().locator('summary[data-branch-id]');
  const settings=tree.locator('.active-sample [data-tree-cytometer]');
  const analysis=tree.locator('.active-sample [data-tree-analysis]');
  assert(await settings.isHidden());
  await sd(2).locator('.sample-expander').click();
  await settings.waitFor();
  await tree.locator('[data-view-folder=heat]').click();
  await tree.locator('.tree-views nav .tree-children > button').first().waitFor();
  await tree.locator('[data-view-folder=heat]').click();
  await fileNode.press('ArrowLeft');
  assert(await sd(2).isHidden());
  await fileNode.press('ArrowRight');
  await branch.press('ArrowLeft');
  assert(await sd(2).isHidden());
  await branch.press('ArrowRight');
  await sd(2).press('ArrowLeft');
  assert(await settings.isHidden());
  await sd(2).press('ArrowRight');
  await settings.waitFor();
  await analysis.press('ArrowRight');
  await tree.locator('.active-sample .experiment-plot').first().waitFor();
  await shot('ncf-tree-analysis');
  await analysis.press('ArrowLeft');
  assert(await tree.locator('.active-sample .experiment-plot').first().isHidden());
  const offsets=await Promise.all([fileNode,branch,sd(2),analysis].map(async node=>(await node.boundingBox()).x));
  assert.deepEqual(offsets.slice(1).map((x,i)=>x-offsets[i]),[16,16,16]);
  assert.deepEqual(await tree.locator('.studio-manager-head,.experiment-root,.experiment-group > summary,.experiment-sample > summary,.active-sample [data-tree-report],.active-sample [data-tree-analysis],.active-sample [data-tree-cytometer]')
    .evaluateAll(nodes=>[...new Set(nodes.map(el=>el.getBoundingClientRect().height))]),[24]);
  const divider=page.locator('.gate-divider');
  const dock=page.locator('.gate-manager');
  const height=async()=>Math.round((await dock.boundingBox()).height);
  assert.equal(await page.locator('.plot-population,.studio-gear').count(),0);
  await divider.press('End');
  assert.equal(await height(),24);
  await divider.press('ArrowUp');
  assert((await height())>24);
  // The review fixture can start on Population statistics, which keeps
  // its denominator. Switch to Gate Manager for the uncluttered heading.
  if(await dock.getAttribute('data-kind')!=='gates')
    await dock.locator('.dock-heading').getByRole('button',{name:'Gate Manager',exact:true}).click();
  assert.equal(await dock.getAttribute('data-kind'),'gates');
  assert.doesNotMatch(await dock.locator('.dock-heading').innerText(),/All events/);
  await divider.press('End');
  await sd(1).click();
  await page.waitForFunction(()=>new URL(location.href).searchParams.get('sd')==='1');
  assert(await settings.isHidden());
  await sd(1).locator('.sample-expander').click();
  // Follow the selected branch down to its gate, then back to the plot.
  // The plot's expander must not double as its activation/drag target.
  assert.equal(await branch.locator('.tree-count').innerText(),'2');
  assert.equal(await sd(1).locator('.tree-location').innerText(),'A1');
  await analysis.press('ArrowRight');
  const plotNode=tree.locator('.active-sample .experiment-plot-node').first();
  const plotRow=plotNode.locator('.experiment-plot');
  const gateRow=plotNode.locator('.experiment-gate');
  const gateFold=plotNode.locator('.tree-plot-fold');
  await gateRow.waitFor();
  await plotRow.press('ArrowRight');
  assert(await gateRow.evaluate(el=>el===document.activeElement));
  await gateRow.press('ArrowLeft');
  assert(await plotRow.evaluate(el=>el===document.activeElement));
  await plotRow.press('ArrowLeft');
  assert.equal(await gateFold.getAttribute('aria-expanded'),'false');
  assert(await gateRow.isHidden());
  await gateFold.click();
  await gateRow.waitFor();
  await analysis.press('ArrowLeft');
  await sd(3).press('Enter');
  await page.waitForFunction(()=>new URL(location.href).searchParams.get('sd')==='3');
  await page.waitForFunction(()=>!document.querySelector('summary[data-sd].tree-selected:not([aria-current=true])'));
  assert.deepEqual(accessed,['1','2','3','4']);
  const tools=tree.getByRole('button',{name:'Sample tools'});
  await tools.click();
  const query=tree.getByRole('searchbox',{name:'Find acquisition'});
  await query.fill('SD 3');
  assert.equal(await tree.locator('[data-tree-sample]').count(),1);
  await query.press('Escape');
  await tools.click();
  assert.equal(await tree.locator('[data-tree-sample]').count(),4);
  await shot('ncf-tree');
  await sd(1).dragTo(branches.first().locator('summary[data-branch-id]'));
  const gated=(await after('replace_sample_analysis')).rows;
  assert.equal(await dialog.count(),0);
  assert.deepEqual(gateCounts(gated),[1,1,0,0]);
  assert.deepEqual(gated.map(s=>s.compensation),experiment.rows.map(s=>s.compensation));
  assert.deepEqual(gated.map(s=>s.events),[200,200,200,200]);
  assert.deepEqual(await history('Undo',1),experiment.rows);
  console.log('PASS single NCF tree: all 4 SDs, two specimen branches, 24px rows, search, local switching, scoped transfer and undo');
  await page.goto(origin+'/?ncf='+sha+'&sd=1&engine=browser');
  await page.locator('.ncf-tube[aria-current=true]').waitFor();
  const wellRow=page.locator('.ncf-tube[aria-current=true]');
  const wellSettings=page.locator('.ncf-current [data-tree-cytometer]');
  assert(await wellSettings.isHidden());
  await wellRow.click();
  assert(await wellSettings.isHidden());
  await page.locator('.ncf-current > .sample-expander').click();
  await wellSettings.waitFor();
  await wellRow.click();
  await wellSettings.waitFor();
  await wellRow.press('ArrowLeft');
  assert(await wellSettings.isHidden());
  await wellRow.press('ArrowRight');
  await wellSettings.waitFor();
  await shot('single-well-tree');
  await open();
  await click('All in scope');
  assert.equal(await dialog.locator('li input:checked').count(),3);
  assert(await wellApply().isDisabled());
  await wellConfirm().check();
  await wellApply().click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(await overlays(),0);
  const rejection=await dialog.getByRole('alert').innerText();
  assert.match(rejection,/A4.*marker mismatch/i);
  await shot('wells-blocked');
  await chooseScope('group:First');
  assert.equal(await dialog.locator('li').count(),1);
  assert(!await wellConfirm().isChecked());
  await click('All in scope');
  await wellConfirm().check();
  await chooseScope('');
  assert(!await wellConfirm().isChecked());
  await click('All in scope');
  await dialog.locator('li').last().getByRole('checkbox').uncheck();
  await wellConfirm().check();
  await shot('wells');
  await wellApply().click();
  await dialog.waitFor({state:'detached'});
  assert.equal(await overlays(),2);
  const well=n=>page.locator('.ncf-tube').nth(n-1);
  const focusWell=async n=>{
    await well(n).click();
    await page.waitForFunction(index=>document.querySelectorAll('.ncf-tube')[index-1]?.ariaCurrent==='true',n);
    await page.waitForFunction(()=>!document.querySelector('.ncf-tube:disabled'));
    assert(await wellSettings.isHidden());
  };
  await focusWell(2);
  const reopened=(await monitor('apply_template')).at(-1).rows[0];
  assert.equal(reopened.gates[0][0],'First');
  assert.equal(reopened.events,200);
  assert.deepEqual(reopened.compensation.matrix,[[1,0],[0,1]]);
  await menu('Gate');
  await item(/Undo last well transfer \(2\)/).click();
  await page.getByText(/Return to the source well before undo/i).first().waitFor();
  assert.equal(await overlays(),2);
  await focusWell(1);
  await menu('Gate');
  await item(/Undo last well transfer \(2\)/).click();
  await page.waitForFunction(()=>document.querySelectorAll('.ncf-tube[data-group-gates=true]').length===0);
  assert.equal(await overlays(),0);
  await focusWell(2);
  assert.deepEqual((await monitor('import_ncf_review')).at(-1).rows[0].gates,[]);
  assert.equal(await overlays(),0);
  await focusWell(1);
  await well(1).dragTo(page.locator('.ncf-group-label').first());
  assert.equal(await dialog.locator('li').count(),1);
  await click('Cancel');
  assert.equal(await overlays(),0);
  console.log('PASS existing drag-to-group stays limited to its group, cancelled without changes');
  console.log('PASS target reopened, active target guard, source undo, restored target on reopen');
  console.log('PASS 4 synthetic wells, 2 groups, late failure with no overlays, cross-group selection and batch undo',rejection);
  // A separate review tab has its own code cache. The server deliberately
  // disables HTTP caching, even for static assets. No account data is used.
  for (const memory of [4,16]) {
    accessed.length=0;
    wasmRequests=0;
    await page.goto(origin+'/?ncf='+sha+'&sd=1&engine=browser');
    await page.locator('.ncf-tube[aria-current=true]:enabled').waitFor();
    await page.evaluate(value=>Object.defineProperty(navigator,'deviceMemory',{value}),memory);
    for (const n of [2,3,4,1,2]) {
      await focusWell(n);
      await page.locator('.plot-tile.active[data-plot-id="ncf-'+n+'-p1"] canvas').first().waitFor();
    }
    const expected=memory===4?['1','2','3','4','1','2']:['1','2','3','4'];
    assert.deepEqual(accessed,expected);
    assert.equal((await monitor('import_ncf_review')).length,expected.length);
    assert.equal(wasmRequests,1);
  }
  console.log('PASS browser well reuse, low-memory fallback, one WASM download per tab');
  await page.goto(origin+'/?standalone');
  await page.waitForFunction(()=>window.transfers.some(t=>t.rows?.length===5));
  await page.getByRole('button',{name:/Apply plots and gates to other samples/}).click();
  await chooseScope('x');
  await click('All in scope');
  await checked();
  await apply().click();
  const standalone=(await after('apply_template')).rows;
  assert.deepEqual(gateCounts(standalone),[1,1,0,0,0]);
  assert.equal(standalone[1].gates[0][1],133);
  console.log('PASS standalone single-specimen transfer, one target, 133/501 hits');
  await page.evaluate(()=>localStorage.setItem("flowforge.locale","zh-CN"));
  await page.setViewportSize({width:960,height:650});
  await page.goto(origin);
  await page.waitForFunction(()=>window.transfers.some(t=>t.rows?.length===5));
  await menu("门");
  await item(/应用图和门到其他样本/).click();
  await dialog.getByLabel("目标范围").selectOption("gr-a");
  await click("范围内全选");
  await dialog.getByRole('checkbox',{name:/确认应用到已选/}).check();
  assert(await dialog.getByRole("button",{name:"应用 (2)"}).isEnabled());
  await shot("ordinary-zh");
  await dialog.getByRole("button",{name:"关闭"}).click();
  assert.equal((await monitor("apply_template")).length,0);
  console.log("PASS Chinese compact dialog, cancellation");
  // The automatic palette follows the local hour in review mode.
  await page.setViewportSize({width:1200,height:690});
  await page.clock.setFixedTime(new Date(await page.evaluate(()=>new Date().setHours(22))));
  await page.goto(origin+'/?ncf='+sha+'&sha='+sha+'&sd=2');
  await page.waitForSelector('.ff-studio[data-theme="dark"]');
  await sd(2).locator('.sample-expander').click();
  await settings.waitFor();
  assert.equal(await tree.locator('.tree-outline').evaluate(el=>el.scrollWidth===el.clientWidth),true);
  await shot('ncf-tree-dark');
  console.log("PASS narrow Chinese tree with dark theme");
} catch(error) {
  await shot('failed');
  console.log((await page.locator('body').innerText()).slice(0,1200));
  console.log(await page.evaluate(()=>window.transfers.slice(-4)),failures);
  throw error;
} finally {
  await browser.close();
  server.close();
}
assert.deepEqual(failures,[]);
