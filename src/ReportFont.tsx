import { AlignCenter, AlignLeft, AlignRight, Italic, Strikethrough, Underline } from "lucide-react";
import { fontFamilies } from "./plot-format";
import type { ReportItem } from "./report-layout";

export function reportFont(item: ReportItem) {
  if (item.kind !== "text") return;
  return {
    fontFamily: item.font && '"' + item.font + '", sans-serif',
    fontStyle: item.italic ? "italic" : undefined,
    textDecorationLine: [item.underline && "underline", item.strike && "line-through"].filter(Boolean).join(" ") || undefined,
    textAlign: item.textAlign,
  };
}

// Font names are shared with plots. The empty value keeps existing reports
// in their original page font, including untouched dynamic fields.
export default function ReportFont({item, zh, patch, band}: {
  item: ReportItem;
  zh: boolean;
  patch: (value: Partial<ReportItem>) => void;
  band?: boolean;
}) {
  const name = (en: string, cn: string) => ({title: zh ? cn : en, "aria-label": zh ? cn : en});
  return <>
    <select {...name("Font", "字体")} className="report-font-family" value={item.font ?? ""}
      onChange={e=>patch({font: e.target.value as ReportItem["font"] || undefined})}>
      <option value="">{zh ? "默认字体" : "Default font"}</option>
      {fontFamilies.map(font => <option key={font}>{font}</option>)}
    </select>
    <button type="button" {...name("Italic","斜体")} aria-pressed={!!item.italic}
      onClick={()=>patch({italic:item.italic ? undefined : true})}>
      <Italic size={14} aria-hidden />
    </button>
    <button type="button" {...name("Underline","下划线")} aria-pressed={!!item.underline}
      onClick={()=>patch({underline:item.underline ? undefined : true})}>
      <Underline size={14} aria-hidden />
    </button>
    <button type="button" {...name("Strikethrough","删除线")} aria-pressed={!!item.strike}
      onClick={()=>patch({strike:item.strike ? undefined : true})}>
      <Strikethrough size={14} aria-hidden />
    </button>
    {!band && ([
      ["left", AlignLeft, "文字左对齐"],
      ["center", AlignCenter, "文字居中"],
      ["right", AlignRight, "文字右对齐"],
    ] as const).map(([alignment, Icon, cn])=>(
      <button key={alignment} type="button" {...name("Align text "+alignment, cn)}
        aria-pressed={(item.textAlign ?? "left") === alignment}
        onClick={()=>patch({textAlign:alignment})}>
        <Icon size={14} aria-hidden />
      </button>
    ))}
  </>;
}
