import {preferences as spacePreferences} from "./space-context.ts";
import {useEffect,useState,useLayoutEffect,useRef} from "react";
import {FolderTree} from "lucide-react";
import "./styles/FilePanel.css";

const key = "flowforge.file-explorer";
const wide = () => window.matchMedia("(min-width:1440px)");
const preference = () => {
  try {
    const v=spacePreferences.getItem(key);
    if(v==="1"||v==="0")return v==="1";
  } catch { /* browser denies preference storage */ }
};
export function useFilePanel(copiedExperiment = false, openedFile = false, studio = false) {
  // Opening a template must not fetch the source library or change the user's preference.
  const [pinned,pin]=useState(()=>copiedExperiment ? false : preference());
  const [managing,manage]=useState(false);
  const [room,resize]=useState(()=>wide().matches);
  useEffect(()=>{
    const query=wide();
    const change=()=>resize(query.matches);
    query.addEventListener("change",change);
    return ()=>query.removeEventListener("change",change);
  },[]);
  function set(value?:boolean) {
    pin(value);
    try {
      if(value===undefined)spacePreferences.removeItem(key);
      else spacePreferences.setItem(key,value?"1":"0");
    } catch { /* keep the in-session choice */ }
  }
  // A modal launched from the explorer must survive a narrower viewport.
  return {visible:managing||(pinned??(studio ? !copiedExperiment : !openedFile&&room)),manage,set,reset:()=>set()};
}

export function ExplorerToggle({open,toggle,zh,text}:{
  open:boolean;toggle:()=>void;zh:boolean;text?:boolean;
}) {
  const label=zh?"文件浏览器":"File Explorer";
  return <button type="button" className={text?"button compact":undefined} data-explorer-toggle=""
    aria-pressed={open} aria-controls={open?"file-explorer":undefined}
    title={label} aria-label={label} onClick={toggle}>
    <FolderTree size={14}/>{text&&<span>{zh?"文件":"Files"}</span>}
  </button>;
}

const sizeKey = "flowforge.file-explorer-width";
const limits = () => {
  const overlay = window.innerWidth < 1000;
  const max = Math.floor(Math.min(560, window.innerWidth * (overlay ? .9 : .37)));
  return { min: Math.min(180, max), max, initial: overlay ? 260 : 202 };
};

export function ExplorerDivider({zh}:{zh:boolean}) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{id:number; x:number; width:number} | null>(null);
  const [saved, save] = useState(() => {
    try { return Number(spacePreferences.getItem(sizeKey)) || undefined; } catch { return undefined; }
  });
  const [bounds, resize] = useState(limits);
  const [preview, show] = useState<number>();
  const clamp = (x:number) => Math.max(bounds.min, Math.min(bounds.max, Math.round(x)));
  const width = clamp(preview ?? saved ?? bounds.initial);
  useEffect(() => {
    const update = () => resize(limits());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  useLayoutEffect(() => {
    handle.current!.parentElement!.style.setProperty("--explorer-width", width+"px");
  }, [width]);
  function commit(x?:number) {
    save(x);
    try {
      if(x === undefined) spacePreferences.removeItem(sizeKey);
      else spacePreferences.setItem(sizeKey,String(x));
    } catch { /* retain the session width */ }
  }
  function cancel() {
    drag.current = null;
    show(undefined);
  }
  return <div ref={handle} className="explorer-divider" role="separator" tabIndex={0}
    aria-label={zh?"文件浏览器宽度":"File Explorer width"} aria-orientation="vertical"
    aria-valuenow={width} aria-valuemin={bounds.min} aria-valuemax={bounds.max}
    title={zh?"拖动调整宽度，双击恢复默认":"Drag to resize, double-click to reset"}
    onDoubleClick={()=>commit()}
    onPointerDown={e=>{
      if(e.button!==0||drag.current)return;
      e.preventDefault();
      e.currentTarget.focus();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current={id:e.pointerId,x:e.clientX,width};
    }}
    onPointerMove={e=>{
      const d=drag.current;
      if(d?.id===e.pointerId)show(clamp(d.width+e.clientX-d.x));
    }}
    onPointerUp={e=>{
      const d=drag.current;
      if(d?.id!==e.pointerId)return;
      commit(clamp(d.width+e.clientX-d.x));
      cancel();
    }}
    onPointerCancel={cancel} onLostPointerCapture={cancel}
    onKeyDown={e=>{
      if(e.key==="Escape")cancel();
      else if(e.key==="Home")commit(bounds.min);
      else if(e.key==="End")commit(bounds.max);
      else if(e.key==="ArrowLeft"||e.key==="ArrowRight")commit(clamp(width+(e.key==="ArrowLeft"?-10:10)));
      else return;
      e.preventDefault();e.stopPropagation();
    }}/>;
}
