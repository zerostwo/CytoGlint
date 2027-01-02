import {api,sha,type Progress,type Source} from "./library";
import {draftProject,readProject} from "./bridge";
import {readLocal,updateLocal,type DraftFiles} from "./progress-store";
import {getLocale} from "./locale-store";
import {spaceId} from "./space-context";
import type {Presentation} from "./project-presentation";
import type {ProjectProof} from "./project-signatures";
import type {Workspace} from "./types";

export type Capture = {
  view:Workspace; sources:Source[]; loaded:Map<string,string>;
  presentation?:Presentation; records:readonly ProjectProof[];
  name:string; singleWell?:boolean; reason?:string; experiment?:boolean;
};
type Header = {
  version:1; loaded:[string,string][]; reason?:string; experiment?:boolean;
  events?:string;
};
const uuid=()=>crypto.randomUUID().replaceAll("-","");
const channel=spaceId && typeof BroadcastChannel!=="undefined"?new BroadcastChannel("cytoglint-progress-"+spaceId):undefined;
function notify(){ window.dispatchEvent(new Event("cytoglint-progress")); }
if(channel)channel.onmessage=notify;
function changed(){channel?.postMessage(1);notify();}
async function upload(blob:Blob, pending:string[]){
  const {id}=await (await api("uploads",{})).json();
  pending.push(id);
  const block=4*1024*1024;
  for(let offset=0;offset<blob.size;offset+=block)
    await api("uploads/"+id+"/"+offset,blob.slice(offset,offset+block));
  return id as string;
}

export async function saveProgress(input:Capture,previous?:Progress):Promise<Progress>{
  const {view,sources,loaded,presentation,records,reason,experiment}=input;
  const active=view.samples.find(s=>s.id===view.active_id)??view.samples[0];
  // A mixed project may also contain private acquisitions from this device.
  // The presence of one hosted source alone is insufficient to upload it.
  const hostedIds=new Set(sources.map(s=>loaded.get(s.id+"/"+s.sample)));
  const hostedWell=input.singleWell && view.samples.length===1 && sources.length===1;
  const local=!!previous?.local || !sources.length || sources.some(s=>!s.sha)
    || (!hostedWell && view.samples.some(s=>!hostedIds.has(s.id)));
  const old=!!previous?.local===local?previous:undefined;
  // Request a snapshot before yielding, so a later edit or a worker switch
  // cannot get paired with the wrong presentation or input files.
  const pending:string[]=[];
  try{
    const stage=!local && hostedWell ? {source:sources[0],pending} : undefined;
    const draft=await draftProject(presentation,records,old?.data?.sha,stage);
    const meta:Header={version:1,loaded:[...loaded],reason,experiment,events:draft.digest};
    const content=new Blob([JSON.stringify(meta),"\n",draft.text]);
    const head=await new Response(content.stream().pipeThrough(new CompressionStream("gzip"))).blob();
    const data=draft.events?new Blob([draft.events]):undefined;
    const item:Progress={
      key:old?.key??uuid(),id:uuid(),size:head.size,sha:await sha(head),stamp:Math.floor(Date.now()/1000),
      name:(input.name || active.name || "Analysis").slice(0,160),
      active:active.name.slice(0,160), samples:view.samples.length,
      gates:view.samples.reduce((n,s)=>n+s.gates.length,0),
      plots:view.samples.reduce((n,s)=>n+s.plots.length,0),
      sources,local,
      data:draft.staged ?? (data?{id:uuid(),sha:draft.digest!,size:data.size}:draft.digest?old?.data:undefined),
    };
    if(local){
      await updateLocal(item,old?.id,{head,data});
      changed();
      return item;
    }
    if(data&&item.data)item.data.id=await upload(data,pending);
    const id=await upload(head,pending);
    const saved:Progress=await (await api("progress",{
      key:item.key,previous:old?.id??null,head:{id,sha:item.sha,size:head.size},data:item.data,
      name:item.name,active:item.active,gates:item.gates,plots:item.plots,samples:item.samples,
      sources:sources.map(({id,sample,sha})=>({id,sample,sha})),
    })).json();
    changed();
    return saved;
  }catch(error){
    await Promise.all(pending.map(id=>api("uploads/"+id+"/cancel",{}).catch(()=>{})));
    throw error;
  }
}
export async function discardProgress(item:Progress){
  if(item.local)await updateLocal(item,item.id);
  else await api("progress/"+item.key+"/discard",{previous:item.id});
  changed();
}
export async function restoreProgress(item:Progress,signal:AbortSignal){
  const fetchBlob=async(id:string)=>(await api("progress/"+id,undefined,signal)).blob();
  const zh=getLocale()==="zh-CN";
  const invalid=zh?"自动保存内容无效，请尝试其他版本。":"Invalid autosave. Try another version.";
  const {head,data}:DraftFiles=item.local?await readLocal(item):{
    head:await fetchBlob(item.id),data:item.data?await fetchBlob(item.data.id):undefined,
  };
  signal.throwIfAborted();
  if(head.size!==item.size || await sha(head)!==item.sha ||
    data?.size!==item.data?.size || data && await sha(data)!==item.data?.sha)
    throw Error(zh?"自动保存校验失败，请重新载入。":"Autosave checksum mismatch");
  const text=await new Response(head.stream().pipeThrough(new DecompressionStream("gzip"))).text();
  const split=text.indexOf("\n");
  if(split<1)throw Error(invalid);
  const meta:Header=JSON.parse(text.slice(0,split));
  if(meta.version!==1 || meta.events!==item.data?.sha ||
    !Array.isArray(meta.loaded)||meta.loaded.some(row=>!Array.isArray(row)||row.length!==2||row.some(s=>typeof s!=="string")))
    throw Error(invalid);
  const loaded=new Map(meta.loaded);
  const events=await data?.arrayBuffer();
  signal.throwIfAborted();
  const view=await readProject(text.slice(split+1),true,true,events,signal);
  return {view,loaded,reason:meta.reason,experiment:meta.experiment};
}
