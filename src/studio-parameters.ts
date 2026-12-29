import type { Channel, Sample } from "./types";
import { parameterVisible } from "./parameter-visibility.ts";
import { scatterParameter } from "./axis-channel.ts";

type Pulse = "A" | "H" | "W" | "";
type DetectorRow = {
  name: string;
  alias: string;
  tone?: string;
  channels: { index: number; measure: Pulse }[];
};

// Display swatches, not a map from detector numbers to wavelengths. In
// particular, the marker for a far-red tandem must not reuse the donor color.
const swatches: Record<string, string> = {
  FITC: "#19b950", PE: "#ed921d", APC: "#e63448", PerCP: "#bf3051",
  "PE-Cy5": "#bf3051", "PE-Cy5.5": "#af3159", "PerCP-Cy5.5": "#a63759",
  "PE-Cy7": "repeating-linear-gradient(135deg,#9b1946 0 3px,transparent 3px 4px)",
  "APC-Cy7": "#861943", "APC-H7": "#8b245b", "PE-CF594": "#ed6925",
  "PE-Texas Red": "#e75a25", "PE-Dazzle 594": "#e85a34", "APC-Fire 750": "#981f50",
  "PerCP-eFluor 710": "#981f50", "APC-eFluor 780": "#8b245b", "eFluor 450": "#4c6dec",
  DAPI: "#6550de", CFSE: "#19b950", "Pacific Blue": "#4768ee",
  "Pacific Orange": "#f4a42e", "Texas Red": "#e75a25", "7-AAD": "#ca3546",
  GFP: "#18b472", YFP: "#99b71c", mCherry: "#db473c",
};

const key = (s: string) => s.replace(/[\s_/\u2010-\u2014-]+/g, "").toUpperCase();
const names = new Map(Object.keys(swatches).map(name => [key(name), name]));
const series: Record<string, string> = {
  ALEXAFLUOR: "AF", BRILLIANTVIOLET: "BV", BRILLIANTULTRAVIOLET: "BUV",
  BRILLIANTUV: "BUV", BRILLIANTBLUE: "BB", SUPERBRIGHT: "SB",
};

function dye(text: string) {
  const token = key(text);
  const known = names.get(token);
  if (known) return { name: known, tone: swatches[known] };
  const match = /^([A-Z]+)([3-8]\d\d)$/.exec(token);
  if (!match) return;
  const prefix = series[match[1]] ?? match[1];
  if (!Object.values(series).includes(prefix)) return;
  // A compact UI palette. UV/IR colors are symbolic.
  const n = Number(match[2]);
  const tone = n < 430 ? "#6052e7" : n < 475 ? "#3a78ea" : n < 500 ? "#16aeb2" :
    n < 535 ? "#0cb681" : n < 560 ? "#7db533" : n < 590 ? "#ed921d" :
    n < 625 ? "#e75a25" : n < 680 ? "#d93244" : "#981f50";
  return { name: prefix + match[2], tone };
}

const pulseWord = /^(?:AREA|HEIGHT|WIDTH|[AHW])$/i;
const numberedDetector = /^(?:[BRVYUG]L|FL)\d+$/i;

function splitPulse(name: string) {
  const suffix = /^(.+?)[-_\s](AREA|HEIGHT|WIDTH|A|H|W)$/i.exec(name.trim());
  const detector = suffix?.[1] ?? name;
  // A standalone Width is an event measurement, like Time. Only a detector
  // suffix (e.g. FSC-W) contributes a pulse column or check mark.
  const measure = (suffix?.[2][0].toUpperCase() ?? "") as Pulse;
  return { detector, measure };
}

// Match complete names at either end, longest first. A tandem such as PE-Cy7
// must never turn into PE + "Cy7 NK1.1". Leave uncertain labels intact.
function stain(label: string, measure: Pulse) {
  const parts = Array.from(label.matchAll(/[^\s_:·/|()\[\]\u2010-\u2014-]+/g));
  const words = parts.map(([token]) => token);
  // A pulse repeated on a dye (FITC-A) is distinct from a marker like H-2Kb.
  function pulseAt(i: number) {
    return pulseWord.test(words[i]) && !/^[-\u2010-\u2014]\d/.test(label.slice(parts[i].index! + words[i].length));
  }
  function identify(start: number, end: number) {
    const pulse = pulseAt(end - 1);
    const match = dye(words.slice(start, pulse ? end - 1 : end).join(""));
    // null signals conflicting evidence, undefined means no dye was found.
    if (match && pulse && words[end - 1][0].toUpperCase() !== measure) return null;
    return match;
  }
  for (let count = Math.min(4, words.length); count > 0; --count) {
    const head = identify(0, count), tail = identify(words.length - count, words.length);
    if (head === null || tail === null) return null;
    const match = head ?? tail;
    if (!match) continue;
    if (words.length === count) return { ...match, alias: "" };
    if (head && tail) return null;
    const other = head ? words.slice(count) : words.slice(0, -count);
    // A mismatched pulse or another dye (including multi-word names) is
    // not a marker. Keep the original text for disambiguation.
    if (head && pulseAt(count)) return null;
    for (let i = 0; i < other.length; i++) {
      if (numberedDetector.test(other[i])) return null;
      for (let j = i + 1; j <= Math.min(i + 4, other.length); j++)
        if (dye(other.slice(i, j).join(""))) return null;
    }
    if (/^(?:CY\d|CF\d|DAZZLE|FIRE|EFLUOR|TEXAS|H\d)/i.test(other[0])) return null;
    // Keep the marker's spelling and punctuation, including IFNG, NK1.1 etc.
    const end = parts[count - 1];
    const alias = head
      ? label.slice(end.index! + end[0].length).replace(/^[\s_:·/|)\]\u2010-\u2014-]+/, "")
      : label.slice(0, parts[parts.length - count].index).replace(/[\s_:·/|(\[\u2010-\u2014-]+$/, "");
    return { ...match, alias: alias.replace(/^\((.*)\)$|^\[(.*)\]$/, "$1$2") };
  }
}

function presentation(c: Channel, detector: string, measure: Pulse, sourceDye?: ReturnType<typeof dye>) {
  const label = c.label?.trim() ?? "";
  const repeated = [c.name, detector].some(s => s.toUpperCase() === label.toUpperCase());
  const raw = { name: detector, alias: repeated ? "" : label, tone: undefined as string | undefined };
  if (scatterParameter(detector)) return { ...raw, tone: /FSC|^FS$/i.test(detector) ? "#9ba7b6" : "#75879c" };
  if (/^(?:TIME|EVENT|PRESSURE|WEIGHT|REF-L|MFI|COUNT|CHANNELS|WIDTH|LENGTH|TRIGGER|VOL(?:UME)?\b|RATE)/i.test(detector))
    return raw;
  let text = raw.alias;
  if (numberedDetector.test(detector)) {
    // Some exports also include the detector in the stain field.
    const id = detector + "(?:[-_ ](AREA|HEIGHT|WIDTH|[AHW]))?";
    const start = new RegExp("^" + id + "(?:[ :·/|_-]+|$)", "i").exec(text);
    const end = new RegExp("[ :·/|_-]+" + id + "$", "i").exec(text);
    if ([start, end].some(m => m?.[1] && m[1][0].toUpperCase() !== measure)) return raw;
    text = text.slice(start?.[0].length ?? 0, end?.index);
  }
  const recorded = sourceDye ?? dye(detector);
  const parsed = stain(text, measure);
  if (parsed === null || (recorded && parsed && recorded.name !== parsed.name)) return raw;
  if (parsed) return parsed;
  if (recorded) return { ...recorded, alias: text };
  return raw;
}

type ParameterSample = Pick<Sample, "channels"> &
  Partial<Pick<Sample, "fcs_native_identity_restored" | "original_channels" | "source_original_channels">>;

// The engine can restore a native detector ID in place of a dye-named $PnN.
// Use the source $PnN only as display evidence for that same acquisition column.
export function studioParameter(sample: ParameterSample, index: number) {
  const channel = sample.channels[index];
  const { detector, measure } = splitPulse(channel.name);
  const base = sample.original_channels?.[index], source = sample.source_original_channels?.[index];
  let sourceDye;
  if (sample.fcs_native_identity_restored && numberedDetector.test(detector) &&
      base?.name === channel.name && base.label === channel.label && source && source.label === channel.label &&
      sample.original_channels?.length === sample.source_original_channels?.length) {
    const port = splitPulse(source.name);
    if (port.measure === measure) sourceDye = dye(port.detector);
  }
  return { detector, measure, ...presentation(channel, detector, measure, sourceDye) };
}

// Group by physical detector and matching stain, never by color. Conflicting
// pulse labels stay separate and addressable. Overrides are literal aliases.
export function studioParameters(sample: ParameterSample, aliases?: ReadonlyMap<number, string>): DetectorRow[] {
  const rows: DetectorRow[] = [];
  const paired = new Map<string, DetectorRow>();
  const used = new Map<string, DetectorRow[]>();
  sample.channels.forEach((_, index) => {
    const { detector, measure, name, alias, tone } = studioParameter(sample, index);
    const label = aliases?.get(index) ?? alias;
    const group = JSON.stringify([detector, name, label]);
    const row = measure && paired.get(group);
    if (row && !row.channels.some(channel => channel.measure === measure)) {
      row.channels.push({ index, measure });
    } else {
      const next = { name, alias: label, tone, channels: [{ index, measure }] };
      if (!row && measure) paired.set(group, next);
      rows.push(next);
      const display = JSON.stringify([name, label]).toUpperCase();
      const same = used.get(display) ?? [];
      same.push(next);
      used.set(display, same);
    }
  });
  // Two identical stains on different detectors must still be distinguishable.
  for (const group of used.values()) {
    if (group.length < 2) continue;
    const ids = group.map(row => sample.channels[row.channels[0].index].name);
    group.forEach((row, i) => {
      if (!row.tone) return;
      const id = ids.indexOf(ids[i]) === ids.lastIndexOf(ids[i]) ? ids[i] : "#" + (row.channels[0].index + 1);
      row.name += " · " + id;
    });
  }
  return rows;
}

// Use the same visible, available channels for column presence and check marks.
// A width channel can legitimately contain only zeroes. No event scan is needed.
export function studioParameterTable(sample: Sample, aliases?: ReadonlyMap<number, string>) {
  const rows = studioParameters(sample, aliases).flatMap(row => {
    const channels = row.channels.filter(c => parameterVisible(sample, c.index));
    const valid = channels.filter(c => sample.unavailable_channels?.[c.index] == null);
    return channels.length ? [{...row, channels, valid}] : [];
  });
  const width = rows.some(row => row.valid.some(c => c.measure === "W"));
  return {rows, pulses: width ? ["A", "H", "W"] as const : ["A", "H"] as const};
}
