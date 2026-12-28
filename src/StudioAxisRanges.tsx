import {useState} from "react";
import {Undo2} from "lucide-react";
import type {AxisRanges, PlotData, PlotState} from "./types";
import {axisSubmission, limitHint, rangeChanged, startLimits, typeLimit} from "./axis-limits";
import NumberField from "./NumberField";
import "./styles/StudioAxisRanges.css";

type Props = {
  plot: PlotState;
  data: PlotData;
  profile: boolean;
  zh: boolean;
  apply: (ranges: AxisRanges) => void;
};

// The command page edits raw limits only. Channel changes, scaled units and
// Bi fitting stay with the full axis dialog. A range edit never pins its peer.
export default function StudioAxisRanges({plot, data, profile, zh, apply}:Props) {
  const initial = () => ({
    x:startLimits(plot, "x", data.raw_bounds),
    y:startLimits(plot, "y", data.raw_bounds),
  });
  const [rows, setRows] = useState(initial);
  const axes = profile ? (["x"] as const) : (["x","y"] as const);
  const {ranges,invalid,issue} = axisSubmission(plot,"x",rows,profile);
  const message = invalid && invalid.toUpperCase()+" · "+limitHint(issue,zh);
  const dirty = axes.some(a => rangeChanged(plot,a,rows[a]));
  const min=zh?"最小值":"Min", max=zh?"最大值":"Max";
  const raw=zh?"原始值":"Raw values";
  const undo=zh?"还原范围草稿":"Revert range edits";
  return <form className="studio-axis-ranges" aria-label={zh?"编辑坐标范围":"Edit axis limits"} noValidate
    onKeyDown={e=>{
      // Let Esc return to Plot, but keep native number editing and IME keys.
      if(e.key!=="Escape" || e.nativeEvent.isComposing || e.keyCode===229)e.stopPropagation();
      if(e.key==="Enter" && (e.nativeEvent.isComposing || e.keyCode===229))e.preventDefault();
    }}
    onSubmit={e=>{e.preventDefault();if(ranges && !invalid)apply(ranges)}}>
    <div className="studio-axis-head" aria-hidden="true">
      <span/><span>{min}</span><span>{max}</span>
    </div>
    {axes.map(a=>{
      const row=rows[a], name=a.toUpperCase();
      const label=a==="y" && plot.kind==="histogram" ? (zh?"计数":"Count") : name;
      return <div className="studio-axis-pair" key={a} data-range-axis={a} data-range={row.mode}>
        <b title={label}>{name}</b>
        {([0,1] as const).map(end=><NumberField key={end} value={row.text[end]} step="any"
          aria-label={label+" "+(end===0?min:max)} aria-invalid={invalid===a}
          peer={row.text[1-end]} placeholder={zh?"自动":"Auto"}
          onFocus={e=>e.currentTarget.select()}
          onChange={e=>setRows({...rows,[a]:typeLimit(row,end,e.target.value)})} />)}
      </div>;
    })}
    <div className="studio-axis-actions">
      <span aria-live="polite" data-invalid={!!message}>{message || raw}</span>
      <button type="button" aria-label={undo} title={undo} disabled={!dirty} onClick={e=>{
        // Before this button disables itself, return focus to the changed row.
        // The next Esc must still go back one page in the menu.
        const row=axes.find(a=>rangeChanged(plot,a,rows[a]));
        e.currentTarget.form?.querySelector<HTMLInputElement>('[data-range-axis="'+row+'"] input')?.focus({preventScroll:true});
        setRows(initial);
      }}>
        <Undo2 size={13}/>
      </button>
      <button type="submit" disabled={!ranges || !!invalid}>{zh?"应用":"Apply"}</button>
    </div>
  </form>;
}
