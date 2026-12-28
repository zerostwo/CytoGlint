import { useLayoutEffect, useRef, useState } from "react";
import type { ReportItem } from "./report-layout";

type Shape = Pick<ReportItem, "color" | "stroke" | "lineStyle">;
type Props = {
  item: Shape;
  zh: boolean;
  apply: (values: Partial<Shape>) => void;
  fallback?: number;
};

export function StrokeControls({ item, zh, apply, fallback = 2 }: Props) {
  const style = zh ? "线型" : "Line style";
  const width = zh ? "线宽" : "Line width";
  return <>
    <select aria-label={style} value={item.lineStyle ?? "solid"}
      onChange={e => apply({ lineStyle: e.target.value as Shape["lineStyle"] })}>
      <option value="solid">{zh ? "实线" : "Solid"}</option>
      <option value="dashed">{zh ? "虚线" : "Dashed"}</option>
      <option value="dotted">{zh ? "点线" : "Dotted"}</option>
    </select>
    <select aria-label={width} value={item.stroke ?? fallback}
      onChange={e => apply({ stroke: Number(e.target.value) })}>
      {Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1} px</option>)}
    </select>
  </>;
}

export default function ReportShape({ item, zh, apply, fallback = 2, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(item);
  const title = zh ? "形状属性" : "Shape properties";
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  return <dialog className="ff-gate-filter report-shape-properties" aria-label={title} ref={dialog}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }}
    onKeyDown={e => e.stopPropagation()}>
    <form onSubmit={e => {
      e.preventDefault();
      const changed: Partial<Shape> = {};
      if (draft.color.toLowerCase() !== item.color.toLowerCase()) changed.color = draft.color;
      if ((draft.stroke ?? fallback) !== (item.stroke ?? fallback)) changed.stroke = draft.stroke;
      if ((draft.lineStyle ?? "solid") !== (item.lineStyle ?? "solid")) changed.lineStyle = draft.lineStyle;
      if (Object.keys(changed).length) apply(changed);
      close();
    }}>
      <header><strong>{title}</strong></header>
      <div className="report-line-sample" aria-hidden>
        <span style={{ borderTop: (draft.stroke ?? fallback) + "px " + (draft.lineStyle ?? "solid") + " " + draft.color }}/>
      </div>
      <div className="report-line-fields">
        <span>{zh ? "线型" : "Line style"}</span>
        <span>{zh ? "线宽" : "Line width"}</span>
        <StrokeControls item={draft} zh={zh} fallback={fallback} apply={values => setDraft({ ...draft, ...values })}/>
        <label>{zh ? "线色" : "Line color"}
          <input type="color" value={draft.color} onChange={e => setDraft({ ...draft, color: e.target.value })}/>
        </label>
      </div>
      <footer>
        <button type="button" onClick={close}>{zh ? "取消" : "Cancel"}</button>
        <button type="submit">{zh ? "确定" : "OK"}</button>
      </footer>
    </form>
  </dialog>;
}
