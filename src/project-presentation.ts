import {detachProofs} from "./project-signatures.ts";
import type { Workspace } from "./types";

// These are view definitions and input parameters. The event-bearing engine
// project stays byte-for-byte intact after removing this optional first field.
const prefix = '{"flowforge_presentation":';
const maximum = 1024 * 1024;

// V8 accepts unknown root fields and can drop newer settings on its next
// export. Use the engine's required format field to stop older readers before
// they install a partial workspace. The engine schema number stays intact.
const engineFormat = "flowforge-project";
const webFormat = "flowforge-web-002";
const enginePrefix = '{"format":"' + engineFormat + '","version":';
const webPrefix = '{"format":"' + webFormat + '","version":';

export function isProjectFormat(value: unknown) {
  return value === engineFormat || value === webFormat;
}

type Sections = {
  sourceFiles?: unknown;
  overlays?: unknown;
  labels?: unknown;
  volumes?: unknown;
  eventWindows?: unknown;
  appearance?: unknown;
  workspaceTitle?: boolean;
  gateStyles?: unknown;
  plotStats?: unknown;
  fits?: unknown;
  fitViews?: unknown;
  platePlans?: unknown;
  plateIdentities?: unknown;
  blankSamples?: unknown;
  controlPlans?: unknown;
  workListOrder?: unknown;
  workListLayout?: unknown;
  batchViews?: unknown;
  reports?: unknown;
  scopeReports?: unknown;
  channelAliases?: unknown;
  qcHistory?: unknown;
};
export type Presentation = Sections & { version: 1; samples: unknown[] };
export type OpenedProject = Workspace & { flowforge_presentation?: unknown };

function identity(w: Workspace) {
  return w.samples.map((s) => [
    s.id,
    s.events,
    s.channels.map((c) => [c.name, c.label ?? null, c.range ?? null]),
  ]);
}

export function presentationFor(w: Workspace, sections: Sections): Presentation | undefined {
  if (!Object.values(sections).some((x) => x !== undefined)) return;
  return { version: 1, samples: identity(w), ...sections };
}
export function boundPresentation(w: Workspace, raw: unknown): Presentation | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const data = raw as Presentation;
  if (data.version !== 1 || !Array.isArray(data.samples) || data.samples.length !== w.samples.length)
    return;
  try {
    if (JSON.stringify(data.samples) !== JSON.stringify(identity(w))) return;
    return data;
  } catch {
    return;
  }
}
export function serializePresentation(data: Presentation) {
  const body = JSON.stringify(data);
  if (body.length > maximum || new TextEncoder().encode(body).length > maximum)
    throw Error("Analysis settings exceed 1 MiB. Reduce the number of saved views or fits.");
  return body;
}
export function embedPresentation(project: string, data: Presentation) {
  if (project[0] !== "{" || project.startsWith(prefix)) throw Error("Unexpected project format");
  return prefix + serializePresentation(data) + "," + project.slice(1);
}

// Signatures and package digests cover these exact bytes, including the
// format tag. Never round-trip the event-bearing body through JSON.stringify.
export function encodeWebProject(project: string, data?: Presentation) {
  if (!project.startsWith(enginePrefix)) throw Error("Unexpected engine project format");
  const tagged = webPrefix + project.slice(enginePrefix.length);
  return data ? embedPresentation(tagged, data) : tagged;
}

// Read only the optional small header. Loading a 100+ MB well through
// JSON.parse here would materialize a second copy of every event.
function readPresentation(text: string): { text: string; presentation?: unknown } {
  if (!text.startsWith(prefix)) return { text };
  let depth = 0,
    quoted = false,
    escape = false;
  if (text[prefix.length] !== "{") throw Error("Invalid analysis settings");
  const limit = Math.min(prefix.length + maximum, text.length);
  for (let i = prefix.length; i < limit; i++) {
    const c = text[i];
    if (quoted) {
      if (escape) escape = false;
      else if (c === "\\") escape = true;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === "{" || c === "[") {
      if (++depth > 64) throw Error("Invalid analysis settings");
    } else if (c === "}" || c === "]") {
      if (--depth !== 0) continue;
      const body = text.slice(prefix.length, i + 1);
      if (text[i + 1] !== "," || new TextEncoder().encode(body).length > maximum) break;
      return { text: "{" + text.slice(i + 2), presentation: JSON.parse(body) };
    }
  }
  throw Error("Invalid analysis settings");
}

export function splitPresentation(source: string) {
  const result = readPresentation(detachProofs(source).project);
  if (result.text.startsWith(webPrefix)) {
    const data = result.presentation as Partial<Presentation> | undefined;
    if (data !== undefined && (data.version !== 1 || !Array.isArray(data.samples)))
      throw Error("Unsupported project settings version");
    result.text = enginePrefix + result.text.slice(webPrefix.length);
  }
  return result;
}

// IPC sorts object keys. Compare the JSON values without imposing a key order.
function sameSettings(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" ||
      Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.hasOwn(b, key) &&
    sameSettings((a as Record<string,unknown>)[key], (b as Record<string,unknown>)[key]));
}

// A stale server must not turn a hosted export into an unprotected local
// file. Read only the bounded header, keeping large event payloads as Blobs.
export async function checkedServerProject(file: Blob, expected?: Presentation) {
  const head = await file.slice(0, maximum + prefix.length + 1 + webPrefix.length).arrayBuffer();
  const {text, presentation} = readPresentation(new TextDecoder("utf-8", { ignoreBOM: true }).decode(head));
  if (!text.startsWith(webPrefix) ||
      !sameSettings(expected && JSON.parse(serializePresentation(expected)), presentation))
    throw Error("Incompatible server project export. Check the server version and try again.");
  return file;
}
