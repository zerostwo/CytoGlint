// Normally two sessions are kept. Extra clean browser workers save re-imports
// when cycling through a few wells. Never reserve another server process:
// the server needs its spare slot for the next transactional open.
const MiB = 1024 ** 2;
function cacheCapacity(deviceGiB: number | undefined, heaps: (number | undefined)[]) {
  // Use the actual WASM high-water marks, not just the size of the FCS.
  // Cap each heap at 128 MiB and all together at 384 MiB, leaving room
  // for the JS views, canvases and a pending import. Unknown sizes opt out.
  if (!deviceGiB || deviceGiB < 8) return 2;
  const limit = deviceGiB >= 16 ? 4 : 3;
  let bytes = 0, count = 0;
  for (const heap of heaps.slice(0, limit)) {
    if (!heap || heap <= 0 || heap > 128 * MiB || bytes + heap > 384 * MiB) break;
    bytes += heap;
    count++;
  }
  return Math.max(2, count);
}

export type WellModule = {version: string; compiled: WebAssembly.Module};
type Slot = {view: unknown; dirty: boolean};

// The two most recent wells keep the original edit and confirmation rules.
// Spare wells must always be reconstructible. Even a hit on a spare can
// displace an edited one of the two, so plan before activating it.
export function planWellSwitch<T extends Slot>(slots: Map<string, T>, id: string) {
  const before = [...slots];
  const hit = slots.get(id);
  const prior = before.filter(([key]) => key !== id);
  const displaced = prior.slice(0, -1);
  const entry = displaced.find(([, slot]) => slot.dirty);
  const edited = entry?.[1];
  const editedView = edited?.view;
  const check = () => {
    if (slots.size !== before.length || before.some(([key, slot]) => slots.get(key) !== slot) ||
      displaced.some(([, slot]) => slot.dirty && (slot !== edited || slot.view !== editedView)))
      throw Error("Well changed. Try again.");
  };
  return {
    hit, edited, editedId: entry?.[0], check,
    commit(next: T, deviceGiB: number | undefined, heap: (slot: T) => number | undefined) {
      check();
      const eligible = displaced.map(([, slot]) => slot).reverse().filter(slot => !slot.dirty);
      const sizes = [next, ...prior.slice(-1).map(([, slot]) => slot), ...eligible].map(heap);
      const retain = eligible.slice(0, cacheCapacity(deviceGiB,sizes)-2);
      const closed: T[] = [];
      for (const [key, slot] of displaced) {
        if (retain.includes(slot)) continue;
        slots.delete(key);
        closed.push(slot);
      }
      slots.delete(id);
      slots.set(id, next);
      return closed;
    },
  };
}
