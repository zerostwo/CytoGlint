import { useState, useId } from "react";
import { Check, X } from "lucide-react";
import { editPlateInfo, type PlateInfo } from "./plate-identity";
import type { PlatePlans } from "./plate-plans";
import { dimensions, plateTypes, typeLabel, type PlateLabel, type PlateType } from "./plate-view";

type Props = {
  selector: React.ReactNode;
  info: PlateInfo;
  catalog: NonNullable<PlatePlans["identities"]>;
  keys: string[];
  occupied: string[];
  format: PlateType;
  locked: boolean;
  busy: boolean;
  l: PlateLabel;
  onType: (type: PlateType) => void;
};

export default function PlateIdentity({selector, info, catalog, keys, occupied, format, locked, busy, l, onType}: Props) {
  const [draft, setDraft] = useState({ id: String(info.id), name: info.name });
  const [error, report] = useState("");
  const message = useId();
  const changed = draft.id !== String(info.id) || draft.name !== info.name;
  const idLabel = l("Plate ID", "板号"), nameLabel = l("Plate name", "板名");
  const typeTitle = l("Experiment plate type", "实验板型");
  const errors: Record<string, string> = {
    id: l("Enter a positive whole number.", "板号须为正整数。"),
    duplicate: l("Plate ID already in use.", "该板号已被占用。"),
    name: l("Check plate name (160 bytes max).", "检查板名，最长 160 字节。"),
    type: l("Check plate type.", "请检查板型。"),
    wells: l("This plate cannot fit all assigned wells.", "已有孔位超出所选板型。"),
    busy: l("Try again when ready.", "工作区忙，请稍后再试。"),
  };
  function cancel() {
    report("");
    setDraft({id:String(info.id), name:info.name});
  }
  function apply(type?: PlateType) {
    if (busy || (locked && type !== undefined)) return;
    try {
      if (!/^[0-9]+$/.test(draft.id.trim())) throw Error("id");
      const next = { ...info, id: Number(draft.id), name: draft.name.trim(), ...(type ? { type } : {}) };
      if (next.id === info.id && next.name === info.name && !type) { cancel(); return true; }
      const updated = editPlateInfo(keys, catalog.records, next, occupied);
      catalog.save(updated);
      if (type) onType(type);
      setDraft({id:String(next.id), name: next.name});
      report("");
      return true;
    } catch (e) {
      report(e instanceof Error ? e.message : "data");
    }
  }
  const help = locked
    ? l("Type locked for recorded samples. Grid preview is independent.", "已有采集数据，板型已锁定。可单独预览网格。")
    : typeTitle;
  return <form className="pm-identity" data-plate={info.plate} aria-label={l("Plate information","孔板信息")}
    onSubmit={e=>{e.preventDefault(); if(changed) apply()}}
    onKeyDown={e=>{
      e.stopPropagation();
      if(e.key==="Escape"){e.preventDefault(); cancel();}
    }}
    onChangeCapture={e=>{
      // A plate switch inside this form does not trigger an outside blur.
      if (changed && e.target instanceof HTMLSelectElement && e.target.closest(".pm-id-select") && !apply())
        e.stopPropagation();
    }}
    onBlur={e=>{
      if (changed && !e.currentTarget.contains(e.relatedTarget)) apply();
    }}>
    <div className="pm-identity-fields">
      <div className="pm-id-select">
      <input inputMode="numeric" autoComplete="off" spellCheck={false} value={draft.id}
        aria-label={idLabel} title={idLabel+" · "+draft.id} disabled={busy}
        aria-invalid={error==="id" || error==="duplicate"} aria-describedby={error?message:undefined}
        onFocus={e=>e.target.select()} onChange={e=>{report("");setDraft({...draft,id:e.target.value})}}/>
      {selector}
      </div>
      <select className="pm-plate-format" value={format} title={typeLabel(format,l)+" · "+help} aria-label={typeTitle} disabled={busy || locked}
        onChange={e=>{const selected=plateTypes.find(t=>String(t)===e.target.value); if(selected)apply(selected)}}>
        {plateTypes.map(t=><option key={t} value={t}>{typeof t==="number" ? typeLabel(t,l) : l("Rack ","架 ")+dimensions(t).join("×")}</option>)}
      </select>
      <input value={draft.name} placeholder={nameLabel} title={[nameLabel, draft.name].filter(Boolean).join(" · ")}
        aria-label={nameLabel} autoComplete="off" spellCheck={false} disabled={busy}
        aria-invalid={error==="name"} aria-describedby={error?message:undefined}
        onChange={e=>{report("");setDraft({...draft,name:e.target.value})}}/>
    </div>
    {(changed || error) && <div className="pm-identity-actions">
      <small id={message} role={error?"alert":undefined}>{error
        ? errors[error] ?? l("Unable to save plate settings.", "无法保存孔板设置。")
        : l("Enter to apply · Esc to cancel", "回车应用 · Esc 取消")}</small>
      <button type="button" aria-label={l("Cancel","取消")} disabled={busy} onClick={cancel}><X size={13}/></button>
      <button type="submit" aria-label={l("Apply","应用")} disabled={!changed||busy}><Check size={13}/></button>
    </div>}
  </form>;
}
