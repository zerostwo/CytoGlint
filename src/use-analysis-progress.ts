import {useLayoutEffect,useRef,useState} from "react";
import {saveProgress,type Capture} from "./analysis-progress";
import type {Progress} from "./library";

type Status={state:"saving"|"saved"|"error";local?:boolean;error?:string};
type Slot={
  head?:Progress;
  last?:Capture;
  signature?:string;
  pending?:Capture;
  running?:boolean;
  timer?:number;
  captureError?:string;
};
type Input={
  session:object; well?:string; blocked:boolean;
  capture:()=>Capture|undefined;
  saved:(view:Capture["view"])=>void;
};
export function useAnalysisProgress(input:Input){
  const [status,show]=useState<Status>();
  const slots=useRef(new WeakMap<object,Map<string,Slot>>());
  const current=useRef<Slot|undefined>(undefined);
  const latest=useRef(input);
  function slot(session:object,well=""){
    let group=slots.current.get(session);
    if(!group)slots.current.set(session,group=new Map());
    let item=group.get(well);
    if(!item)group.set(well,item={});
    return item;
  }
  function resume(session:object,head:Progress){
    slot(session).head=head;
  }
  function schedule(item:Slot,ms:number){
    clearTimeout(item.timer);
    item.timer=window.setTimeout(()=>flush(item),ms);
  }
  // Plot selection may already have queued a draft when a new gate starts.
  // Give each vertex the usual quiet period before serializing a large well.
  // Explicit retries, tab hiding and beforeunload still flush immediately.
  function defer(){
    const item=current.current;
    if(item?.pending && !item.running && !item.captureError && status?.state==="saving")
      schedule(item,350);
  }
  function flush(item:Slot){
    clearTimeout(item.timer);
    if(item!==current.current || item.running || !item.pending || latest.current.blocked)return;
    const capture=item.pending;
    const owner=latest.current;
    item.pending=undefined;
    item.running=true;
    show({state:"saving"});
    void saveProgress(capture,item.head).then(head=>{
      item.head=head;
      item.running=false;
      if(item.captureError)return;
      if(current.current!==item){
        // A well can finish saving in the background. Only acknowledge its
        // own, still-current capture. Leave the visible well's status alone.
        if(owner.well && item.last===capture && !item.pending)owner.saved(capture.view);
        return;
      }
      if(item.pending){schedule(item,0);return;}
      latest.current.saved(capture.view);
      show({state:"saved",local:head.local});
    },error=>{
      item.running=false;
      item.pending??=capture;
      if(current.current!==item || item.captureError)return;
      show({state:"error",error:error instanceof Error?error.message:String(error)});
      schedule(item,30000);
    });
  }
  // Compare accepted engine revisions and view-only edits independently.
  // A preview, in-flight import, or open report editor cannot replace a draft.
  useLayoutEffect(()=>{
    const previous=latest.current;
    latest.current=input;
    const item=slot(input.session,input.well);
    if(current.current!==item){
      clearTimeout(current.current?.timer);
      current.current=item;
      show(item.running || item.pending ? {state:"saving"} : item.head?{state:"saved",local:item.head.local}:undefined);
    }
    if(input.blocked)return;
    let capture:Capture|undefined, signature:string;
    try{
      capture=input.capture();
      if(!capture)return;
      signature=JSON.stringify([capture.presentation,capture.records]);
    }catch(error){
      // A view that cannot be archived must leave the live worksheet usable.
      clearTimeout(item.timer);
      item.pending=undefined;
      const message=String(error);
      if(item.captureError!==message)show({state:"error",error:message});
      item.captureError=message;
      return;
    }
    const recovered=!!item.captureError;
    item.captureError=undefined;
    const first=!item.last;
    const changed=recovered || item.last?.view!==capture.view || signature!==item.signature;
    if(changed){
      item.last=capture;
      item.signature=signature;
      // Merely opening an original file or a saved version must not obscure
      // an earlier analysis on that file. Start on the first edit or selection.
      if(first&&!recovered)return;
      item.pending=capture;
    }
    if(!item.running && item.pending && (changed || previous.blocked || previous.well!==input.well)){
      show({state:"saving"});
      schedule(item,350);
    }
  });
  useLayoutEffect(()=>{
    function retry(){if(current.current)flush(current.current);}
    function hidden(){if(document.visibilityState==="hidden")retry();}
    function warn(e:BeforeUnloadEvent){
      const item=current.current;
      if(item?.pending||item?.running||item?.captureError){retry();e.preventDefault();e.returnValue=true;}
    }
    window.addEventListener("beforeunload",warn);
    document.addEventListener("visibilitychange",hidden);
    window.addEventListener("online",retry);
    return ()=>{
      clearTimeout(current.current?.timer);
      window.removeEventListener("beforeunload",warn);
      document.removeEventListener("visibilitychange",hidden);
      window.removeEventListener("online",retry);
    };
  },[]);
  return {status,resume,defer,retry:()=>current.current&&flush(current.current)};
}
