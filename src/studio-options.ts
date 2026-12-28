import { gateTargets } from "./gate-targets.ts";
import type { Gate, PlotState, Sample } from "./types.ts";
import { zoomChoices, zoomPixels, type plotScale } from "./view-scale.ts";

// The active plot's data source and the gate the user explicitly selected
// have different meanings. Clearing a selection must never edit its parent.
export function menuGates(
  sample: Sample | undefined,
  selected: Gate | undefined,
  picked?: string[],
) {
  const gates = sample?.gates ?? [];
  const selection = gateTargets(gates, selected?.id, picked);
  const single = selection.length === 1 ? selection[0] : undefined;
  const unresolved = !!(picked?.length ?? selected?.id) && !selection.length;
  return { selection, single, unresolved };
}

export function menuPopulationChoices(
  data: Pick<Sample, "gates" | "plots">,
  blocked: ReadonlySet<string>,
  fit: boolean,
  zh: boolean,
) {
  const repeated = new Set<string>(),
    seen = new Set<string>();
  const owners = new Map<string, PlotState>(data.plots.map((p) => [p.id, p]));
  for (const g of data.gates) {
    if (seen.has(g.name)) repeated.add(g.name);
    seen.add(g.name);
  }
  return data.gates.map((gate, i) => {
    const owner = gate.owner_plot_id
      ? owners.get(gate.owner_plot_id)?.name
      : undefined;
    const title = repeated.has(gate.name)
      ? gate.name + " · #" + (i + 1)
      : gate.name;
    const reason =
      gate.available === false || (fit && gate.count == null)
        ? zh
          ? "不可用"
          : "Unavailable"
        : !fit && blocked.has(gate.id)
          ? zh
            ? "依赖此图"
            : "Depends on this plot"
          : undefined;
    return { gate, title, owner, reason };
  });
}

export function sizeChoices(
  scale: ReturnType<typeof plotScale>,
  zh: boolean,
  resize: (value: number) => void,
) {
  const current = scale.manual ? scale.percent : 0;
  function step(title: string, width: number | undefined) {
    return {
      title,
      disabled: width == null,
      stay: true,
      run: () => {
        if (width != null) resize(width);
      },
    };
  }
  return [
    step(zh ? "放大 1%" : "Zoom in 1%", scale.larger),
    step(zh ? "缩小 1%" : "Zoom out 1%", scale.smaller),
    null,
    ...[0, ...zoomChoices(current)].map((percent) => ({
      title: !percent
        ? zh
          ? "自动"
          : "Auto"
        : percent === 100
          ? zh
            ? "原始大小 (100%)"
            : "Actual size (100%)"
          : percent + "%",
      checked: percent === current,
      run: () => resize(zoomPixels(percent)),
    })),
  ];
}
