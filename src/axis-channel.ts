import type { Channel, Transform } from "./types";
import type { AnalysisOptions } from "./analysis-options";
import { gainStar } from "./gain-indicator.ts";

// Classify the acquisition parameter only. An alias or stain can be arbitrary.
export function scatterParameter(name: string) {
  return /(?:^|[\s_-])(?:[BVRYUG]?(?:FSC|SSC)|(?:FS|SS)(?:[-_\s\d]|$)|(?:FORWARD|SIDE)[ -]?SCATTER|LIGHT[ -]?LOSS)/i.test(name.trim());
}

function auxiliaryParameter(name: string) {
  return /^(?:TIME|EVENT|PRESSURE|WEIGHT|REF-L|MFI|COUNT|CHANNELS|WIDTH|LENGTH|TRIGGER|VOL(?:UME)?\b|RATE)/i.test(name.trim());
}

const pulse = /[-_\s](AREA|HEIGHT|WIDTH|A|H|W)$/i;
const detector = /^(?:[BRVYUG]L|FL)\d+$/i;
const dye = /^(?:FITC|PE|APC|PERCP|PACIFIC|BV\d+|BUV\d+|BB\d+|AF\d+|ALEXA|CY\d+|CFSE|DAPI|VIOLET|BLUE|RED|YELLOW)(?:[-_ +]|$)/i;

export function fluorescenceEligibility({ name }: Channel): "known" | "confirm" | "excluded" {
  name = name.trim();
  if (scatterParameter(name) || auxiliaryParameter(name) || !/[-_\s](?:A|H|AREA|HEIGHT)$/i.test(name))
    return "excluded";
  const base = name.replace(pulse, "");
  return detector.test(base) || dye.test(base) ? "known" : "confirm";
}

export function parameterTransform(name: string, scale: AnalysisOptions["fluorescenceScale"]): Transform | undefined {
  if (scatterParameter(name) || /^TIME/i.test(name)) return { type: "linear" };
  if (scale === "auto" || auxiliaryParameter(name) || /EVENTWIDTH|LIN/i.test(name)) return;
  const base = name.trim().replace(pulse, "");
  if (/[-_\s](W|WIDTH)$/i.test(name) && !detector.test(base) && !dye.test(base)) return;
  return scale === "logicle" ? { type: scale, t: 262144, w: 0.5, m: 4.5, a: 0 } : { type: scale };
}

function caption(channel: Channel) {
  const name = channel.name.trim();
  if (scatterParameter(name) || auxiliaryParameter(name)) return name;
  const base = name.replace(pulse, "");
  const measurement = pulse.exec(name)?.[1][0].toUpperCase();
  let label = channel.label?.trim().replace(/\s+/g, " ") ?? "";
  if (!label || label.toUpperCase() === name.toUpperCase()) return name;
  if (detector.test(base)) {
    // Some FCS writers repeat $PnN at one end of $PnS.
    label = label.replace(new RegExp("^(?:" + base + ")(?:[-_ ](?:AREA|HEIGHT|WIDTH|[AHW]))?[ :·/|_-]+", "i"), "")
      .replace(new RegExp("[ :·/|_-]+(?:" + base + ")(?:[-_ ](?:AREA|HEIGHT|WIDTH|[AHW]))?$", "i"), "");
    if (!label || label.toUpperCase() === base.toUpperCase()) return name;
  } else if (dye.test(base)) {
    const offset = label.toUpperCase().indexOf(base.toUpperCase());
    const end = offset + base.length;
    if (offset < 0 || /[a-z0-9]/i.test(label[offset - 1] ?? "") || /[a-z0-9]/i.test(label[end] ?? ""))
      label = base + " " + label;
  }
  return measurement ? label + " · " + measurement : label;
}

// Captions are presentation-only. Keep the original detector for ambiguous
// stains, and a parameter number if even detector names collide.
export function plotChannelLabel(channels: Channel[], index: number, gain?: number) {
  const channel = channels[index];
  if (!channel) return "P" + (index + 1);
  let text = caption(channel);
  const same = channels.filter(c => caption(c).toUpperCase() === text.toUpperCase());
  if (same.length > 1) {
    if (text !== channel.name) text += " (" + channel.name + ")";
    if (same.filter(c => c.name === channel.name).length > 1) text += " #" + (index + 1);
  }
  return text + gainStar(gain);
}
