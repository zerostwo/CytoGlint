import type { PlotData } from "./types";

export type EventGrid = {
  size: number;
  counts: number[];
  included: number;
  invalid: number;
  outside: number;
};

// The drawing grid is a display aggregate. No cell is an event or a gate.
export function validGrid(grid: EventGrid, expected: number) {
  if (grid.size !== 128 || !Array.isArray(grid.counts) || grid.counts.length !== grid.size ** 2 ||
      ![grid.included,grid.outside,grid.invalid].every(n => Number.isSafeInteger(n) && n >= 0) ||
      grid.included + grid.invalid + grid.outside !== expected) return false;
  let n=0;
  for (const count of grid.counts) {
    if (!Number.isSafeInteger(count) || count < 0) return false;
    n += count;
  }
  return n === grid.included;
}

export function* occupiedCells(grid: EventGrid, bounds: PlotData["bounds"]): Generator<[number, number, true, number]> {
  const { size, counts } = grid;
  const dx = (bounds[1]-bounds[0])/size, dy = (bounds[3]-bounds[2])/size;
  for(let i=0;i<counts.length;i++) {
    if (counts[i]) yield [
      bounds[0] + (i%size + 0.5)*dx,
      bounds[2] + (Math.floor(i/size) + 0.5)*dy,
      true, counts[i]
    ];
  }
}

// Repeated translucent marks of the same colour combine by source-over.
export const stackedOpacity = (alpha: number, multiplicity: number) =>
  multiplicity === 1 ? alpha : 1 - Math.pow(1-alpha, multiplicity);
