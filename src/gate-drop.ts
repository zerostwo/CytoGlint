import { useLayoutEffect, type RefObject } from "react";
import { workspaceHeatGate } from "./batch-heat";
import type { BatchSource } from "./batch-data";
import { gateBlockLabel, gateDrop } from "./gate-transfer";
import type { AxisActions } from "./PlotAxes";
import "./styles/GateDrop.css";

type Hit =
  | { action: "local" | "cancel" }
  | { action: "paste" | "apply"; plot: string }
  | { action: "heat" | "table"; allowed: boolean; commit: () => void };

// A plot's optional in-canvas title has no separate DOM element. Query the
// destination's current paint at each preview and at release, even under capture.
type TitleHit = (clientX: number, clientY: number) => boolean;
const titles = new WeakMap<HTMLCanvasElement, TitleHit>();
export function registerPlotTitle(canvas: HTMLCanvasElement, hit: TitleHit) {
  titles.set(canvas, hit);
  return () => { titles.delete(canvas); };
}

type HeatTarget = {
  source: BatchSource;
  index: number;
  count: number;
  accept: (gate: string | undefined, append: boolean, target: number) => void;
};

// Each open heat map owns its drop surface. Use the latest committed settings
// on pointerup, including when several maps show different data sources.
const surfaces = new WeakMap<HTMLElement, HeatTarget>();
export function useHeatGateTarget(
  ref: RefObject<HTMLElement | null>,
  source: BatchSource,
  index: number,
  count: number,
  accept: HeatTarget["accept"],
) {
  useLayoutEffect(() => {
    const surface = ref.current;
    if (!surface) return;
    surfaces.set(surface, { source, index, count, accept });
    return () => { surfaces.delete(surface); };
  });
}

// A docked table has its own drop contract. Resolve the gate at release
// as well as during feedback, so a changed workspace cannot reuse a stale hit.
type TableTarget = {
  source: BatchSource;
  command: string;
  accept: (name: string) => void;
};
const tables = new WeakMap<HTMLElement, TableTarget>();
export function useTableGateTarget(ref: RefObject<HTMLElement | null>, target?: TableTarget) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!target || !el) return;
    tables.set(el, target);
    return () => { tables.delete(el); };
  });
}

/** Pointer capture keeps the source canvas as event.target. Resolve the actual
 * destination independently. Never treat a rejected external drop as an edit. */
export function gateDropFeedback() {
  let highlight: HTMLElement | SVGElement | undefined, hint: HTMLElement | undefined;
  let hintWidth = 0;
  type Pointer = Pick<React.PointerEvent<HTMLCanvasElement>, "clientX" | "clientY" | "currentTarget" | "ctrlKey" | "metaKey">;
  let previous:
    | { axes: AxisActions; gate: string; target: HTMLElement; apply: boolean; hit: Hit; point: Pointer; zh: boolean }
    | undefined;
  function clear() {
    if (highlight) delete highlight.dataset.gateDrop;
    highlight = undefined;
    if (previous) {
      window.removeEventListener("keydown", modifier);
      window.removeEventListener("keyup", modifier);
      previous = undefined;
    }
    hint?.remove();
    hint = undefined;
  }
  function showHint(mode: string, text: string) {
    hint = document.createElement("span");
    hint.className = "gate-drop-hint";
    hint.dataset.mode = mode;
    hint.textContent = text;
    document.body.appendChild(hint);
    hintWidth = hint.offsetWidth;
  }
  function placeHint(x: number, y: number) {
    if (!hint) return;
    hint.style.left = Math.max(4, Math.min(x + 13, window.innerWidth - hintWidth - 6)) + "px";
    hint.style.top = (y > 42 ? y - 32 : y + 18) + "px";
  }
  // Pointer capture does not emit a move when just a modifier changes.
  // Re-evaluate the pointer under the same rules as the eventual release.
  function modifier(e: KeyboardEvent) {
    if (!previous || e.repeat || (e.key !== "Control" && e.key !== "Meta")) return;
    const { point, axes, gate, zh } = previous;
    if (!point.currentTarget.isConnected) return clear();
    const result = hit({ ...point, ctrlKey:e.ctrlKey, metaKey:e.metaKey }, axes, gate,
      e.ctrlKey || e.metaKey, false, zh, true);
    if (result.action === "paste" || result.action === "apply" || result.action === "cancel")
      point.currentTarget.style.cursor = result.action === "paste" ? "copy" : result.action === "apply" ? "alias" : "not-allowed";
  }
  function hit(
    event: Pointer,
    axes: AxisActions,
    gate: string,
    modified: boolean,
    resize: boolean,
    zh: boolean,
    preview: boolean,
  ): Hit {
    const el = document.elementFromPoint(event.clientX, event.clientY);
    const grid = !resize && el?.closest<HTMLElement>(".bt-scroll");
    const table = grid && tables.get(grid);
    if (table) {
      const item = axes.sample.gates.find((g) => g.id === gate);
      const name = item && workspaceHeatGate(table.source, axes.sample.id, item);
      const mode = name ? "table" : "cancel";
      if (preview) {
        const text = name ? table.command + " · " + name
          : zh ? "当前数据中找不到唯一匹配的门" : "No unique gate in this data";
        if (highlight !== grid || hint?.textContent !== text) {
          clear();
          highlight = grid;
          grid.dataset.gateDrop = mode;
          showHint(mode, text);
        }
        placeHint(event.clientX, event.clientY);
      } else clear();
      return { action: "table", allowed: !!name, commit: () => { if (name) table.accept(name); } };
    }
    const surface = !resize && el?.closest<HTMLElement>(".bt-heat");
    const heat = surface && surfaces.get(surface);
    if (heat) {
      const row = el?.closest<SVGGElement>("[data-heat-panel]") ??
        surface.querySelector<SVGGElement>('[data-heat-panel="' + heat.index + '"]');
      const index = row ? Number(row.dataset.heatPanel) : heat.index;
      const item = axes.sample.gates.find((g) => g.id === gate);
      const name = item && workspaceHeatGate(heat.source, axes.sample.id, item);
      const full = modified && heat.count >= 4;
      const allowed = !!name && !full;
      const result: Hit = {
        action: "heat",
        allowed,
        commit: () => heat.accept(name, modified, index),
      };
      if (!preview) {
        clear();
        return result;
      }
      const mode = allowed ? "heat" : "cancel";
      const text = !name
        ? zh ? "当前数据中找不到唯一匹配的门" : "No unique gate in this data"
        : full
          ? zh ? "最多显示四个指标" : "Four statistics maximum"
          : (modified ? zh ? "追加门内事件" : "Add gate count" : zh ? "替换为门内事件" : "Replace with gate count")
            + " · " + name;
      if (highlight !== row || hint?.textContent !== text) {
        clear();
        if (row) {
          highlight = row;
          row.dataset.gateDrop = mode;
        }
        showHint(mode, text);
      }
      placeHint(event.clientX, event.clientY);
      return result;
    }
    const target = el?.closest<HTMLElement>(".plot-tile");
    const origin = event.currentTarget.closest(".plot-tile");
    const header = !!el?.closest(".plot-titlebar,.plot-population");
    const fit = target?.dataset.fitGate;
    const body = !!el?.closest(".plot-canvas-host") || fit !== undefined;
    if (!target || target === origin || (!body && !header) || resize) {
      clear();
      return { action: target === origin && body && !modified ? "local" : "cancel" };
    }
    // The initial modifier still protects a local gate against accidental
    // movement. Between plots, use the actual keys held at drop time.
    const apply = header || event.ctrlKey || event.metaKey || fit !== undefined ||
      (el instanceof HTMLCanvasElement && !!titles.get(el)?.(event.clientX, event.clientY));
    if (
      !preview ||
      !previous ||
      previous.target !== target ||
      previous.apply !== apply ||
      previous.gate !== gate ||
      previous.axes.sample !== axes.sample
    ) {
      clear();
      // A fit uses the dropped population as a fresh model input. It
      // cannot paste geometry or mutate its underlying plot's parent.
      const action = fit !== undefined ?
        target.dataset.sampleId !== axes.sample.id ? "sample" :
        fit === gate ? "already" :
        axes.sample.gates.some(g => g.id === gate && g.available !== false) ? "apply" : "unavailable"
        : gateDrop(
        axes.sample,
        axes.plot,
        gate,
        target.dataset.sampleId,
        target.dataset.plotId,
        apply,
      );
      const hit: Hit =
        action === "paste" || action === "apply"
          ? { action, plot: target.dataset.plotId! }
          : { action: "cancel" };
      if (!preview) return hit;
      const { clientX, clientY, currentTarget, ctrlKey, metaKey } = event;
      previous = { target, apply, axes, gate, hit, point:{ clientX, clientY, currentTarget, ctrlKey, metaKey }, zh };
      window.addEventListener("keydown", modifier);
      window.addEventListener("keyup", modifier);
      highlight = target;
      highlight.dataset.gateDrop = hit.action;
      const name = axes.sample.gates.find((g) => g.id === gate)?.name ?? "";
      const suggestTitle = (action === "axes" || action === "shape") &&
        gateDrop(axes.sample, axes.plot, gate, target.dataset.sampleId, target.dataset.plotId, true) === "apply";
      showHint(hit.action,
        action === "paste"
          ? (zh ? "复制门" : "Copy gate") + " · " + name
          : action === "apply"
            ? (zh ? "应用门" : "Apply gate") + " · " + name
            : gateBlockLabel(action, zh) +
              (suggestTitle
                ? zh
                  ? " · 拖至标题应用门"
                  : " · Drop on title to apply"
                : ""),
      );
    }
    previous.point.clientX = event.clientX;
    previous.point.clientY = event.clientY;
    placeHint(event.clientX, event.clientY);
    return previous.hit;
  }
  return { clear, hit };
}
