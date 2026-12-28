export type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Area = Point & Size;

export function constrain(point: Point, panel: Size, screen: Size): Point {
  const bound = (v: number, room: number) => Math.max(Math.min(8, room / 2), Math.min(room - 8, v));
  return { x: bound(point.x, screen.width - panel.width), y: bound(point.y, screen.height - panel.height) };
}

function overlap(a: Area, b: Area) {
  return (
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  );
}

// First protect the active plot or selected cells. Use spare workspace before
// covering other plots. Test all four edges even on a narrow, scrolled page.
export function placeWindow(panel: Size, screen: Size, active: Area[], others: Area[]) {
  const right = screen.width - panel.width - 8,
    bottom = screen.height - panel.height - 8;
  const xs = [right, 8],
    ys = [8, bottom];
  for (const a of active) {
    xs.push(a.x + a.width + 8, a.x - panel.width - 8);
    ys.push(a.y + a.height + 8, a.y - panel.height - 8);
  }
  let best = { x: right, y: 8 },
    primary = Infinity,
    secondary = Infinity;
  for (const y of new Set(ys))
    for (const x of new Set(xs)) {
      const point = constrain({ x, y }, panel, screen);
      // DOMRect exposes dimensions via getters, not own enumerable fields.
      const box = { width: panel.width, height: panel.height, ...point };
      const covered = (list: Area[]) => list.reduce((sum, a) => sum + overlap(box, a), 0);
      const score = covered(active);
      if (score > primary) continue;
      const rest = covered(others);
      if (score === primary && rest >= secondary) continue;
      best = point;
      primary = score;
      secondary = rest;
      if (!primary && !secondary) return best;
    }
  return best;
}
