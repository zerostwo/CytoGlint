// Synthetic multi-sample experiment for the built workbench. All HTTP stays
// in the browser context. Import, analysis, undo and export use the real worker.
import fs from 'node:fs';
import path from 'node:path';
import {syntheticFcs} from './synthetic-exchange.mjs';

export function syntheticWell(number, hits, plotCount = 1) {
  const id = String(number), well = 'A'+id, sc = '8', name = 'Synthetic '+id;
  const {bytes,names:channels,tags,events} = syntheticFcs({FLOWFORGE_NCF_SD:id,FLOWFORGE_NCF_SC:sc});
  for (let j=0;j<events.length;j++) for (let k=0;k<2;k++) {
    const value = j===0 ? 5000 : j<=hits ? 50000 : 125000;
    bytes.writeFloatLE(value,tags.$BEGINDATA + 4*(j*channels.length+k));
  }
  const settings = {x:0,y:1,x_transform:{type:'linear'},y_transform:{type:'linear'},max_points:200};
  const plots = Array.from({length:plotCount},(_,i)=>({
    id:'ncf-'+id+'-p'+(i+1),name:'Plot '+(i+1),kind:'scatter',ranges:{},settings
  }));
  const shape = {type:'rectangle',x_min:10000,x_max:80000,y_min:15000,y_max:110000};
  const gates = !hits ? [] : [{id:'ncf-'+id+'-g1',owner:plots.at(-1).id,name:number===1?'P1':'Old',shape}];
  const compensation = {method:'compensation',channels:[2,3],matrix:[[1,number===1?0.12:0],[0,1]]};
  const spec = {sd:id,sc,well,plate:'Test',events:events.length,channels,compensation,plots,gates};
  const tube = {id,sc,name,well,group:'Specimen',groupId:'7',channels,events:events.length,filtered:0,time:'',
    plots:[],compensation,spec,gates:gates.map(g=>({id:1,name:g.name,plotId:plotCount,parentId:null,
      stat:{inGate:hits,expired:false,filteredInGate:0}}))};
  return {tube,bytes};
}

export async function serveExperiment(page, dist, wells, project) {
  const sha = 'a'.repeat(64), origin = 'http://127.0.0.1:42421';
  const samples = wells.map(w=>w.tube), failures = [];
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
      if(p==='/review.json' && project)return route.fulfill({body:project(),contentType:'application/json'});
      if(/^\/(assets|wasm)\//.test(p)||p==='/favicon.svg')return route.fulfill({path:path.join(dist,p)});
    }
    failures.push(req.method()+' '+p);
    return route.abort();
  });
  return {failures,origin,url:origin+'/?ncf='+sha+'&sha='+sha+'&sd=1'};
}

export async function downloadProject(page) {
  await page.locator('.ff-file-menu').click();
  const [file]=await Promise.all([page.waitForEvent('download'),
    page.getByRole('menuitem',{name:'Download JSON',exact:true}).click()]);
  return fs.readFileSync(await file.path(),'utf8');
}
