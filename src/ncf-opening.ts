import type { Tube } from "./library";
import type { RawInventory } from "./raw-inventory";
import { preferences, spaceKey } from "./space-context.ts";
import { useSyncExternalStore } from "react";

// Count decoded event words, not the archive (which may include free pages,
// graphs and filtered streams). A restored experiment holds both original
// and working columns, with additional scratch space for edits and export.
const MiB = 1024 ** 2;
type Dimensions = Pick<Tube, "events" | "channels" | "error">;
function bytes(row: Dimensions) {
  const value = row.events * (row.channels?.length ?? 0) * 4;
  return Number.isSafeInteger(value) && value > 0 ? value : Infinity;
}

function budget(deviceGiB?: number) {
  return deviceGiB && deviceGiB <= 4 ? 96 * MiB : 192 * MiB;
}

export function deviceMemory() {
  return (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
}

const key = "flowforge.ncf.open.v1";
export function preferSingle() {
  try {
    return preferences.getItem(key) === "single";
  } catch {
    return false;
  }
}
export function saveSinglePreference(single: boolean) {
  preferences.setItem(key, single ? "single" : "auto");
  window.dispatchEvent(new Event("cytoglint-ncf-preference"));
}

function subscribe(update: () => void) {
  const changed = (event: StorageEvent) => {
    if (!event.key || event.key === spaceKey(key)) update();
  };
  window.addEventListener("storage", changed);
  window.addEventListener("cytoglint-ncf-preference", update);
  return () => {
    window.removeEventListener("storage", changed);
    window.removeEventListener("cytoglint-ncf-preference", update);
  };
}

export function useSinglePreference() {
  return useSyncExternalStore(subscribe, preferSingle, () => false);
}

export function ncfOpening(samples: readonly Dimensions[], deviceGiB?: number, single = false) {
  const usable = samples.filter((row) => !row.error);
  const total = usable.reduce((sum, row) => sum + bytes(row), 0);
  const limit = budget(deviceGiB);
  return {
    onDemand: usable.length > 1 && (single || total > limit || usable.length > 96),
    // A manual combined open is useful for comparison on larger devices.
    canCombine: usable.length <= 256 && total <= 2 * limit,
  };
}

// Additional raw records share one editable engine. Never silently evict an
// existing sample to make room, including after opening a saved workspace.
export function rawCapacity(list: RawInventory, deviceGiB?: number) {
  const loaded = list.rows.filter((row) => row.sampleId);
  const free = 2 * budget(deviceGiB) - loaded.reduce((n, r) => n + bytes(r.tube), 0);
  const fits = (tube: Tube) => loaded.length < 256 && bytes(tube) <= free;
  const batch: Tube[] = [];
  const remaining = list.rows.reduce((n, r) => (r.unavailable || r.sampleId ? n : n + 1), 0);
  let left = free;
  for (const { tube, unavailable, sampleId } of list.rows) {
    if (unavailable || sampleId) continue;
    // Each acquisition needs a separate request and engine update. Keep
    // batches short even for tiny records, preserving source order.
    if (batch.length >= 32 || loaded.length + batch.length >= 256 || bytes(tube) > left) break;
    batch.push(tube);
    left -= bytes(tube);
  }
  return { fits, batch, remaining };
}
