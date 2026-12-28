import { useSyncExternalStore } from "react";
import { preferences, spaceKey } from "./space-context.ts";

export const studioPalettes = ["Prism", "Spectrum", "Tide", "Iris"] as const;
export const studioModes = ["Auto", "Light", "Dark"] as const;
export type StudioPalette = (typeof studioPalettes)[number];
export type StudioMode = (typeof studioModes)[number];

const modeKey = "flowforge.web.studio.theme.v1";
const paletteKey = "flowforge.web.studio.palette.v1";
const changed = "flowforge:studio-appearance";
const temporary = new Map<string, string>();

function canPersist() {
  return typeof document !== "undefined" &&
    !document.querySelector('meta[name="flow-review"]') &&
    (!window.__ncf || window.__ncf.library);
}

function read<T extends string>(key: string, values: readonly T[]): T {
  let value = temporary.get(key);
  try {
    if (canPersist())
      value ??= preferences.getItem(key) ?? undefined;
  } catch { /* Browser storage may be disabled. */ }
  return values.find(option => option === value) ?? values[0];
}
function write(key: string, value: string) {
  temporary.set(key, value);
  if (canPersist()) {
    try {
      preferences.setItem(key, value);
      temporary.delete(key);
    } catch { /* Keep the choice for this tab. */ }
  }
  window.dispatchEvent(new Event(changed));
}
export const setStudioMode = (mode: StudioMode) => write(modeKey, mode);
export const setStudioPalette = (palette: StudioPalette) => write(paletteKey, palette);
const readMode = () => read(modeKey, studioModes);
const readPalette = () => read(paletteKey, studioPalettes);
const listeners = new Set<() => void>();
function notify() { listeners.forEach(subscriber => subscriber()); }
function onStorage(event: StorageEvent) {
  if (!event.key || event.key === spaceKey(modeKey) || event.key === spaceKey(paletteKey)) notify();
}

// One timer per window even when every mounted plot observes the palette.
let timer: number;
function subscribe(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener(changed, notify);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", notify);
    timer = window.setInterval(notify, 30_000);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener(changed, notify);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", notify);
      window.clearInterval(timer);
    }
  };
}

function readTheme(): "light" | "dark" {
  const mode = readMode();
  const hour = new Date().getHours();
  return mode === "Dark" || (mode === "Auto" && (hour < 7 || hour >= 19)) ? "dark" : "light";
}
const light = () => "light" as const;
const inactive = () => () => {};
export function useStudioTheme(enabled = true) {
  return useSyncExternalStore(enabled ? subscribe : inactive, enabled ? readTheme : light, light);
}
export function useStudioMode() {
  return useSyncExternalStore(subscribe, readMode, () => "Auto" as const);
}
const prism = () => "Prism" as const;
export function useStudioPalette(enabled = true) {
  return useSyncExternalStore(enabled ? subscribe : inactive, enabled ? readPalette : prism, prism);
}

// Palette indexes follow increasing density for both plot painting and legend previews.
const densityColors = {
  Prism: {
    light: [
      "#4853a0", "#415fb2", "#386fc2", "#2d81cd", "#218fce", "#159fc8", "#10abbb",
      "#12b1a5", "#2bb48b", "#53b675", "#89b965", "#b8be57", "#dac151", "#ecb94b",
      "#eea04a", "#ec874d", "#e76d50", "#da5451", "#c63d4e",
    ],
    dark: [
      "#637dc3", "#648ad8", "#5a99e8", "#49a9ed", "#39b9e8", "#32c6db", "#34cfc6",
      "#41d5ae", "#61d798", "#8cd986", "#b7da79", "#dcd971", "#f3d26e", "#ffc16b",
      "#ffa768", "#ff906d", "#ff8278", "#ff9986", "#ffb79d",
    ],
  },
  Spectrum: {
    light: [
      "#223da2", "#1b4ac5", "#1959db", "#176beb", "#0c7df0", "#0695eb", "#00a8d6",
      "#00b9af", "#09c67c", "#40cc50", "#8bd731", "#c8dd20", "#f4d923", "#ffb216",
      "#fc7e0b", "#fc4c0c", "#ea270a", "#ce160a", "#a6000c",
    ],
    dark: [
      "#7299e7", "#6b9fed", "#60adf5", "#55b4f6", "#4abbf0", "#3cc0e4", "#33c6d2",
      "#2dc6b4", "#39c69d", "#56ca8d", "#87ce7e", "#b4d678", "#e0d975", "#f3cf6a",
      "#f8b55f", "#f99b5c", "#f8895a", "#ed7053", "#da554d",
    ],
  },
  Tide: {
    light: [
      "#95afc5", "#84a9bf", "#70a4b8", "#589eb0", "#3f98a6", "#28919c", "#168a93",
      "#09828d", "#087988", "#107082", "#17667e", "#1d5d79", "#225472", "#254b6d",
      "#264266", "#25395f", "#232f57", "#20274e", "#1b2045",
    ],
    dark: [
      "#557fb6", "#5088bf", "#4a91c7", "#449acf", "#41a3d4", "#3eacd6", "#3fb4d6",
      "#42bcd5", "#4ac3d3", "#56cad1", "#64d0ce", "#73d6cc", "#81dbcb", "#90e0ca",
      "#9ee5cc", "#aceacf", "#baeed4", "#c8f2db", "#d6f6e4",
    ],
  },
  Iris: {
    light: [
      "#9eadc9", "#90a5ca", "#829dcb", "#7795cb", "#6f8cca", "#6b83c7", "#6879c2",
      "#666fbb", "#6566b5", "#645dac", "#6154a4", "#5e4c9b", "#594492", "#533c89",
      "#4c357f", "#452f75", "#3c296b", "#332460", "#2a1e54",
    ],
    dark: [
      "#6481b8", "#6a86c1", "#718bca", "#788fd2", "#8094d9", "#8a98df", "#949de4",
      "#9ea1e9", "#a9a6ee", "#b3acf1", "#bcb2f3", "#c5b8f5", "#cdbff6", "#d4c6f7",
      "#dacdf8", "#dfd5f9", "#e4dcfa", "#e9e3fc", "#efeafc",
    ],
  },
} as const;

export function studioPalette(name: StudioPalette, dark: boolean): readonly string[] {
  return densityColors[name][dark ? "dark" : "light"];
}
