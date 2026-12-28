import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import type { Sample } from "./types";
import type { Snapshot } from "./ncf-data";
import { preferences } from "./space-context.ts";

export type GridSource = {
  session: object;
  origins?: string;
  revision?: string;
  snapshot?: Snapshot | null;
};
type Store = Pick<Storage, "getItem" | "setItem">;
export type GridProfile = { key: string; storage: Store; temporary: boolean };

const documents = new WeakMap<object, { digest: Promise<string | undefined>; roster: string }>();
const sessions = new WeakMap<object, Map<string, string>>();
const digest = (value?: string) => !!value && /^[0-9a-f]{64}$/i.test(value);
export const gridToken = (value: unknown) => bytesToHex(sha256(JSON.stringify(value)));

// Use only the File already selected for this open project. Bound each read
// and yield between chunks. Retain the digest, never the document or a path.
async function projectDigest(file: Blob) {
  if (!file.size) return;
  const hash = sha256.create();
  const step = 1024 * 1024;
  try {
    for (let start = 0; start < file.size; start += step) {
      const length = Math.min(step, file.size - start);
      const bytes = await file.slice(start, start + length).arrayBuffer();
      if (bytes.byteLength !== length) return;
      hash.update(new Uint8Array(bytes));
    }
    return bytesToHex(hash.digest());
  } catch {
    return;
  } finally {
    hash.destroy();
  }
}

const roster = (samples: ProfileSample[]) => gridToken(samples.map(s =>
  [s.id, s.events, (s.original_channels ?? s.channels).map(c => [c.name, c.range])]));

export function rememberGridProject(session: object, file: Blob, samples: ProfileSample[]) {
  sessions.delete(session);
  documents.set(session, { digest: projectDigest(file), roster: roster(samples) });
}

async function sourceOf({ session, origins, snapshot, revision }: GridSource, samples: ProfileSample[]) {
  const size = samples.length;
  if (snapshot) {
    const id = snapshot.library?.sd ?? (snapshot.samples.length === 1 ? snapshot.samples[0].id : undefined);
    if (size !== 1 || !digest(snapshot.sha) || !id || snapshot.samples.filter(s => s.id === id).length !== 1) return;
    return ["ncf", snapshot.sha, id, snapshot.library?.key, snapshot.library?.revision];
  }
  const project = documents.get(session);
  if (project) {
    // A later append may have the same generated IDs and display names as
    // another import. The original file does not identify those new events.
    if (origins || project.roster !== roster(samples)) return;
    const id = await project.digest;
    if (!id || documents.get(session) !== project) return;
    return ["json", id];
  }
  if (revision && !origins) return digest(revision) ? ["revision", revision] : undefined;
  if (!origins) return;
  try {
    const parsed = JSON.parse(origins);
    if (Array.isArray(parsed) && parsed.length === size && parsed.every(v =>
      Array.isArray(v) && v.length === 3 && v.every(x => typeof x === "string" && x) && digest(v[2])))
      return ["sources", parsed, digest(revision) ? revision : undefined];
  } catch { /* Incomplete or local-only projects stay session bound. */ }
}

type ProfileSample = Pick<Sample, "id" | "events" | "channels" | "name" | "location"> & Partial<Pick<Sample, "original_channels">>;
export function gridProfileKey(samples: ProfileSample[], plotsOnly = false, root?: unknown) {
  const schema = samples.map(s => [s.id, s.name, s.events, s.location?.plate, s.location?.well,
    s.channels.map(c => [c.name, c.label, c.range])]);
  // v1 had no source identity. Never restore a sample or population from it.
  return "flowforge.bivariate.grid.v2." + gridToken([root, schema, plotsOnly]);
}

export async function gridProfile(source: GridSource, samples: ProfileSample[], plotsOnly: boolean): Promise<GridProfile> {
  const root = await sourceOf(source, samples);
  const key = gridProfileKey(samples, plotsOnly, root);
  if (root && new Set(samples.map(s => s.id)).size === samples.length)
    return { key, storage: preferences, temporary: false };
  let values = sessions.get(source.session);
  if (!values) sessions.set(source.session, values = new Map());
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, text: string) => { values.set(key, text); },
  };
  return { key, storage, temporary: true };
}
