import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { previewGate, usingServerWell } from "./bridge";
import type { Shape, Workspace } from "./types";

type Request = { id: string; shape: Shape; key: string; omitStatistics: boolean };
type Gesture = {
  base: Workspace;
  id: string;
  key: string;
  next?: Request;
  result?: Workspace;
  resolved?: string;
  unavailable?: boolean;
};
type Frame = {
  base: Workspace;
  id: string;
  result?: Workspace;
  status: "waiting" | "updating" | "ready" | "unavailable" | "applying";
};

// One engine job plus one replaceable pointer position. A frame may trail
// a moving pointer, so explicitly label it until its geometry has caught up.
export function useGatePreview(workspace: Workspace | null | undefined, omitStatistics = false) {
  const gesture = useRef<Gesture | undefined>(undefined);
  const running = useRef(false);
  const timer = useRef(0);
  const [frame, show] = useState<Frame>();
  const cancel = useCallback(() => {
    if (!gesture.current) return;
    gesture.current = undefined;
    clearTimeout(timer.current);
    timer.current = 0;
    show(undefined);
  }, []);
  useLayoutEffect(
    () => () => {
      cancel();
      show(undefined);
    },
    [workspace, omitStatistics, cancel],
  );

  async function pump() {
    timer.current = 0;
    const g = gesture.current;
    if (!g?.next || running.current) return;
    const job = g.next;
    g.next = undefined;
    running.current = true;
    const start = performance.now();
    try {
      const result = await previewGate(job.id, job.shape, job.omitStatistics);
      if (g !== gesture.current) return;
      if (result.active_id !== g.base.active_id || result.active_plot_id !== g.base.active_plot_id)
        throw Error("Workspace changed");
      g.resolved = job.key;
      g.result = result;
      show({ base: g.base, id: g.id, result, status: job.key === g.key ? "ready" : "updating" });
    } catch {
      if (g !== gesture.current) return;
      g.next = undefined;
      g.unavailable = true;
      g.result = undefined;
      show({ base: g.base, id: g.id, status: "unavailable" });
    } finally {
      running.current = false;
      if (gesture.current?.next)
        timer.current = window.setTimeout(pump, Math.max(0, (usingServerWell() ? 55 : 40) - (performance.now() - start)));
    }
  }
  function move(id: string, shape: Shape) {
    if (!workspace) return;
    const key = JSON.stringify(shape);
    if (gesture.current?.id !== id) cancel();
    let g = gesture.current;
    if (!g) {
      gesture.current = g = { base: workspace, id, key: "" };
      show({ base: workspace, id, status: "waiting" });
    }
    if (g.unavailable || key === g.key) return;
    if (g.result && g.resolved === g.key) show({ base: g.base, id, result: g.result, status: "updating" });
    g.key = key;
    g.next = { id, shape, key, omitStatistics };
    if (!running.current && !timer.current) timer.current = window.setTimeout(pump, usingServerWell() ? 30 : 10);
  }
  function submit(id: string, shape: Shape, commit: () => Promise<boolean>) {
    const g = gesture.current;
    cancel();
    // Do not flash back to the old frame while committing this exact pose.
    if (g?.id === id && g.result && g.resolved === JSON.stringify(shape))
      show({ base: g.base, id, result: g.result, status: "applying" });
    return commit().finally(() => show((f) => (f?.status === "applying" ? undefined : f)));
  }
  const visible = frame?.base === workspace ? frame : undefined;
  return { move, cancel, submit, frame: visible, gesture };
}
