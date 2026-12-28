import { peakAt } from "./peak-gain.ts";
import type { GainPreview, GainRequest } from "./post-gain.ts";

// Hold the same raw limits while the pointer is down. A moving domain would
// change the meaning of a stationary pointer. Never change the applied gains.
export function gainTrial(request: GainRequest, source: GainPreview, factor: number): GainRequest {
  const gains = [...request.gains];
  gains[request.channel] = factor;
  return { ...request, domain: source.domain, gains };
}

// Keep at most one full-population read in flight. Display finished frames
// in order, coalesce intermediate moves, and ignore reads from a past drag.
export function gainFrames(read: (r: GainRequest) => Promise<GainPreview>) {
  let busy = false;
  let generation = 0;
  type Frame = { input: GainRequest; show: (value?: GainPreview) => void };
  let pending: Frame | undefined;
  async function pump() {
    if (busy || !pending) return;
    const { input, show } = pending;
    pending = undefined;
    busy = true;
    const id = generation;
    try {
      const value = await read(input);
      if (id !== generation) return;
      const same = value.channel === input.channel && value.gain === input.gains[input.channel] &&
        value.domain[0] === input.domain?.[0] && value.domain[1] === input.domain?.[1];
      show(same ? value : undefined);
    } catch {
      if (id === generation) show();
    } finally {
      busy = false;
      void pump();
    }
  }
  return {
    move(input: GainRequest, show: Frame["show"]) {
      pending = { input, show };
      void pump();
    },
    cancel() {
      generation++;
      pending = undefined;
    },
  };
}

// The SVG and hit test share the exact step edges. The reference trace never
// owns the pointer, even when a large gain moves every adjusted event offscreen.
export function gainProfile(bins: number[], maximum: number, left: number, right: number, top: number, bottom: number) {
  const step = (right - left) / bins.length;
  const points: [number, number][] = [[left, bottom]];
  const segments = bins.map((count, i) => {
    const y = bottom - (bottom - top) * count / maximum;
    const end = left + (i + 1) * step;
    points.push([left + i * step, y], [end, y]);
    return "V" + y + "H" + end;
  });
  points.push([right, bottom]);
  const curve = { target: "preview", points, top, base: bottom };
  return {
    path: "M" + left + " " + bottom + segments.join("") + "V" + bottom,
    hit: (x: number, y: number) => x >= left && x <= right && peakAt([curve], x, y) === curve,
  };
}
