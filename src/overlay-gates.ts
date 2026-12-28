import { useEffect, useRef, useState } from "react";
import { frame, dragShape, polygon, type Point, type OverlayTool, type Pair } from "./overlay-geometry";
import type { OverlayGate, OverlayShape } from "./overlay-query";

export function useOverlayGates(
  key: string,
  gates: OverlayGate[],
  change: (values: OverlayGate[]) => void,
  bounds: ReturnType<typeof frame>,
  enabled: boolean,
) {
  const [tool, choose] = useState<OverlayTool>("select");
  const [draft, show] = useState<OverlayShape>();
  const [trail, line] = useState<Pair[]>([]);
  const [invalid, warn] = useState(false);
  const drag = useRef<{ id: number; start: Point } | undefined>(undefined);
  const points = useRef<Pair[]>([]);
  const cancel = (mode: OverlayTool = "select") => {
    drag.current = undefined;
    points.current = [];
    line([]);
    show(undefined);
    choose(mode);
    warn(false);
  };
  useEffect(() => {
    cancel();
  }, [key, enabled]);
  const save = (shape?: OverlayShape) => {
    if (!shape) {
      warn(true);
      return;
    }
    let i = 1;
    while (gates.some((g) => g.name === "M" + i)) i++;
    change([...gates, { name: "M" + i, shape }]);
    cancel();
  };
  const down = (id: number, p: Point) => {
    if (!enabled || tool === "select" || !bounds.inside(p)) return false;
    warn(false);
    if (tool === "polygon") {
      const next = bounds.point(p);
      const prev = points.current.at(-1);
      if (prev?.[0] !== next[0] || prev?.[1] !== next[1]) {
        if (points.current.length === 128) {
          warn(true);
          return true;
        }
        points.current = [...points.current, next];
        line(points.current);
      }
    } else drag.current = { id, start: p };
    return true;
  };
  const move = (id: number, p: Point) => {
    if (!enabled || tool === "select") return false;
    if (tool === "polygon" && points.current.length) line([...points.current, bounds.point(p)]);
    else if (drag.current?.id === id)
      show(dragShape(tool, bounds.point(drag.current.start), bounds.point(p)));
    return true;
  };
  const up = (id: number, p: Point) => {
    const d = drag.current;
    if (!d || d.id !== id || !enabled) return;
    drag.current = undefined;
    show(undefined);
    if (Math.abs(d.start.x - p.x) < 3 || (tool !== "range" && Math.abs(d.start.y - p.y) < 3)) {
      warn(true);
      return;
    }
    save(dragShape(tool, bounds.point(d.start), bounds.point(p)));
  };
  return {
    tool,
    draft,
    trail,
    invalid,
    down,
    move,
    up,
    cancel,
    lost: () => {
      if (drag.current) cancel();
    },
    finish: () => {
      if (enabled && tool === "polygon") save(polygon(points.current));
    },
  };
}
