import { legendLabels, menuTextWidth } from "./overlay-workspace";
import { histogramFills } from "./histogram-format";
import type { ReactNode } from "react";
import { GateChoice } from "./GateManagerMenu";
import type { OverlayHistogramFormat, OverlayLayer } from "./overlay-data";

type Rows = {
  zh: boolean;
  layers: OverlayLayer[];
  label: (id: string) => string | undefined;
  toggle: (id: string) => void;
};

export function OverlayLayerChoices({ zh, layers, label, toggle }: Rows) {
  const single = layers.filter(row => row.visible).length === 1;
  if (layers.length < 2) return null;
  const names = layers.map(row => label(row.id));
  const visibleNames = legendLabels(
    names.map(title => ({ title: title || (zh ? "不可用" : "Unavailable") })),
    text => menuTextWidth(text) <= 25,
  );
  return (
    <>
      <hr />
      {layers.map((row, index) => {
        const name = names[index];
        return (
          <GateChoice key={row.id} label={visibleNames[index]}
            checked={row.visible} disabled={!name || (single && row.visible)}
            title={name} detail={<i style={{background: row.color}}/>} action={() => toggle(row.id)}/>
        );
      })}
    </>
  );
}

export function OverlayPreviewChoices({ zh, format, change, add, output }: {
  zh: boolean;
  format?: OverlayHistogramFormat;
  change: (next: OverlayHistogramFormat) => void;
  add?: () => void;
  output: ReactNode;
}) {
  return (
    <>
      <GateChoice label={zh ? "添加样本…" : "Add samples…"} disabled={!add} action={() => add?.()} />
      {format && (
        <>
          <hr />
          <div className="overlay-presets">
            <GateChoice label={zh ? "归一化" : "Normalize"} checked={format.normalize}
              action={() => change({...format, normalize: !format.normalize})}/>
            <GateChoice label={zh ? "平滑" : "Smooth"} checked={format.smooth}
              action={() => change({...format, smooth: !format.smooth})}/>
          </div>
          <div className="overlay-presets" role="group" aria-label={zh ? "叠加样式" : "Layer style"}>
            {(["overlaid","offset","half"] as const).map((style, i) =>
              <GateChoice key={style} checked={format.style === style}
                label={(zh ? ["叠加","错开","半错开"] : ["Overlaid","Offset","Half offset"])[i]}
                action={() => change({...format,style})}/>
            )}
          </div>
          <div className="overlay-presets" role="group" aria-label={zh ? "填充" : "Fill"}>
            {histogramFills.map(({ overlay: fill, en, zh: cn }) =>
              <GateChoice key={fill} checked={format.fill === fill} label={zh ? cn : en}
                action={() => change({...format,fill})}/>
            )}
          </div>
        </>
      )}
      <hr />
      {output}
    </>
  );
}
