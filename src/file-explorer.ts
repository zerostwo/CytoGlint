import {useCallback, useEffect, useMemo, useReducer, useRef, useState} from "react";
import {api, libraryListing, linkedSources, type Entry, type Library, type Revision, type Tube} from "./library";
import {libraryLabel} from "./library-labels";
import {FilePreparations,resolveLaunch} from "./file-explorer-model";

type Launch = {
  enabled: boolean;
  onAdd: (file: Entry, tube: Tube) => void;
  onRestore: (revision: Revision) => void;
  onError: (message: string) => void;
};
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
// The new tab resolves a target only on initial entry, while still at the
// empty library. Navigation, edits or a transfer during loading invalidate it.
export function useExplorerLaunch(props: Launch) {
  const [params] = useState(() => {
    if(!props.enabled || location.hash) return;
    const p = new URLSearchParams(location.search);
    return p.has("explorer") ? p : undefined;
  });
  const consumed = useRef(false);
  const callbacks = useRef(props);
  useEffect(()=>{ callbacks.current=props; });
  useEffect(()=>{
    if(!params || consumed.current) return;
    if(!props.enabled) {
      consumed.current = true;
      return;
    }
    const controller = new AbortController();
    // Skip the abandoned setup during StrictMode's effect replay.
    queueMicrotask(async () => {
      if(controller.signal.aborted || consumed.current) return;
      consumed.current = true;
      try {
        history.replaceState(history.state, "", location.pathname);
        const lib = await libraryListing(controller.signal);
        if(controller.signal.aborted || !callbacks.current.enabled) return;
        const target = resolveLaunch(params,lib);
        if(!target) throw Error(libraryLabel("记录或源文件已更新，请刷新列表。"));
        if("revision" in target) {
          const r = target.revision;
          callbacks.current.onRestore({...r,sources:linkedSources(r,lib)});
        } else callbacks.current.onAdd(target.file,target.tube);
      } catch(error) {
        if(!controller.signal.aborted) callbacks.current.onError(message(error));
      }
    });
    return ()=>controller.abort();
  },[props.enabled,params]);
}

export function useDirectory(session: object, busy: boolean, onAdd?: Launch["onAdd"]) {
  const [lib,setLib] = useState<Library>();
  const [error,fail] = useState("");
  const [loading,setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  // A replacement project invalidates pending opens. Ordinary edits and
  // appending another sample retain the same session and queue.
  const jobs = useMemo(()=>new FilePreparations(),[session]);
  const [revision,update] = useReducer(n=>n+1,0);
  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = request.current = new AbortController();
    setLoading(true);
    fail("");
    try {
      const next = await libraryListing(controller.signal);
      if(!controller.signal.aborted) setLib(next);
    } catch(error) {
      if(!controller.signal.aborted) {
        jobs.clear();
        setLib(undefined);
        fail(message(error));
      }
    } finally {
      if(!controller.signal.aborted) {
        request.current=undefined;
        setLoading(false);
      }
    }
  },[jobs]);
  const prepare = async (file: Entry) => {
    const job = jobs.start(file);
    if(!job) return;
    update();
    fail("");
    try {
      await api("prepare/"+file.id,{},job.controller.signal);
      if(job.controller.signal.aborted) return;
      job.posted=true;
      await refresh();
    } catch(error) {
      if(job.controller.signal.aborted) return;
      jobs.cancel(file.id);
      fail(message(error));
      update();
    }
  };
  const cancel = (id:string) => {
    jobs.cancel(id);
    update();
  };
  useEffect(()=>{
    void refresh();
    return ()=>{ request.current?.abort(); jobs.clear(); };
  },[refresh,jobs]);
  useEffect(()=>{
    if(!loading && (lib?.scan.running || lib?.files.some(f=>f.job?.state==="loading" && !jobs.stopped.has(f.id)))) {
      const timer = window.setTimeout(()=>void refresh(),1800);
      return ()=>clearTimeout(timer);
    }
  },[refresh,loading,lib,jobs,revision]);
  useEffect(()=>{
    if(!lib || busy || loading || request.current) return;
    const before = jobs.count;
    const next = jobs.take(lib.files);
    if(jobs.count!==before) update();
    if(next==="changed") {
      fail(libraryLabel("记录或源文件已更新，请刷新列表。"));
    } else if(next) onAdd?.(next.file,next.tube);
  },[busy,loading,lib,jobs,revision,onAdd]);
  return {lib, error, loading, refresh, jobs, prepare, cancel};
}
