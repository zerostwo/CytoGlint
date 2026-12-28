import { sourceLayout, viewNamespace, sessionViews as memory, checkViews, serializeViews } from "./project-views.ts";
export { validName } from "./project-views.ts";
import {preferences as spacePreferences} from "./space-context.ts";
import type { BatchSource, Label } from "./batch-data";
import type { Snapshot } from "./ncf-data";
import { limit, loadSettings, saveSettings, type BatchSettings } from "./batch-settings.ts";

export function newViewId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // randomUUID is secure-context only. A local temporary view still needs
  // an opaque, unique identity when a browser has disabled persistence.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0")).join("");
}

export interface View {
  uid?: string;
  name: string;
  settings: BatchSettings;
}
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
// Keep just the last live table layout for this open experiment. Never scan
// other storage keys or bring names from a different project into a new session.
type RecentTables = { scope?: string; layout: string; length: number; views: View[]; current: () => boolean };
const recentTables = new WeakMap<object, RecentTables>();
export function followsTableScope(scope: string | undefined, previous: Pick<RecentTables, "scope" | "length">) {
  if (!scope && !previous.scope) return true;
  if (!scope || !previous.scope) return false;
  try {
    const [kind, documents] = JSON.parse(scope);
    return (
      kind === "sources" &&
      Array.isArray(documents) &&
      JSON.stringify([kind, documents.slice(0, previous.length)]) === previous.scope
    );
  } catch {
    return false;
  }
}
const encoder = new TextEncoder();

// Only files with a stable identity may survive a page reload. Plain local
// imports share no reliable experiment identifier, even if the names match.
export function experimentScope(source: BatchSource, snapshot?: Snapshot, origins?: string) {
  if (snapshot) {
    if (!/^[a-f0-9]{64}$/i.test(snapshot.sha)) return;
    return JSON.stringify([
      "ncf",
      snapshot.library?.key,
      snapshot.sha,
      source.saved ? "file" : "live",
      source.saved ? null : snapshot.library?.sd,
    ]);
  }
  if (!origins || source.saved) return;
  try {
    const documents = JSON.parse(origins);
    if (
      Array.isArray(documents) &&
      documents.length &&
      documents.length === source.samples.length &&
      documents.every(
        (v) =>
          Array.isArray(v) &&
          typeof v[0] === "string" &&
          !!v[0] &&
          typeof v[1] === "string" &&
          !!v[1] &&
          typeof v[2] === "string" &&
          /^[a-f0-9]{64}$/i.test(v[2]),
      )
    )
      return JSON.stringify(["sources", documents]);
  } catch {
    /* Treat opaque or incomplete origins as temporary. */
  }
}

const fingerprint = (value: string) => crypto.subtle.digest("SHA-256", encoder.encode(value));
function base64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 16384) s += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(s);
}

// Configurations can include user-authored filters, aliases and formulas.
// Keep them opaque in browser storage. The source identity is not an account
// credential. Anyone with the same local browser and source can reopen views.
async function codec(scope: string) {
  const id = Array.from(new Uint8Array(await fingerprint("flowforge.views.key." + scope)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const key = await crypto.subtle.importKey(
    "raw",
    await fingerprint("flowforge.views.content." + scope),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  return {
    id,
    async seal(text: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(text));
      return base64(iv) + "." + base64(new Uint8Array(data));
    },
    async open(text: string) {
      const parts = text.split(".");
      if (parts.length !== 2) throw Error("Invalid view");
      const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      return new TextDecoder().decode(
        await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(parts[0]) }, key, decode(parts[1])),
      );
    },
  };
}

export function nextName(views: View[], base: string) {
  const used = new Set(views.map((v) => v.name.toLowerCase()));
  for (let i = 1; ; i++) {
    const suffix = " " + i;
    const name = base.slice(0, 64 - suffix.length) + suffix;
    if (!used.has(name.toLowerCase())) return name;
  }
}

// Keep the source identity out of the stored payload. Settings are validated
// against the current rows and available columns again whenever they open.
export async function localViews(
  source: BatchSource,
  type: BatchSettings["type"],
  session: object,
  scope: string | undefined,
  l: Label,
  storage: () => Store = () => spacePreferences,
) {
  const layout = sourceLayout(source);
  const namespace = viewNamespace(layout,type,source.saved,scope);
  let store: Store | undefined, box: Awaited<ReturnType<typeof codec>> | undefined;
  if (scope)
    try {
      const target = storage();
      const bound = await codec(namespace);
      target.getItem(bound.id);
      store = target;
      box = bound;
    } catch {
      /* Disabled storage or no secure context. */
    }
  const ephemeral = memory.get(session) ?? new Map<string, string>();
  if (!store) memory.set(session, ephemeral);
  const key = box?.id ?? namespace;
  const get = () => (store ? store.getItem(key) : (ephemeral.get(key) ?? null));
  let raw = get();
  const invalid = l("Unreadable views. Existing data was left intact.", "视图无法读取，已保留原数据。");
  let views: View[] = [];
  if (raw !== null)
    try {
      views = checkViews(JSON.parse(box ? await box.open(raw) : raw),type,l);
    } catch {
      throw Error(invalid);
    }
  const live = type === "table" && !source.saved && source.samples.length > 0;
  const remember = (views: View[]) => {
    if (!live) return;
    const expected = raw;
    recentTables.set(session, {
      scope,
      layout: JSON.stringify(layout),
      length: layout.length,
      views,
      current: () => get() === expected,
    });
  };
  const previous = recentTables.get(session);
  if (
    live &&
    raw === null &&
    previous?.views.length &&
    previous.length <= layout.length &&
    followsTableScope(scope, previous) &&
    previous.layout === JSON.stringify(layout.slice(0, previous.length)) &&
    previous.current()
  ) {
    // New samples may restore only opt-in layouts. Re-validate all bindings
    // against the current data. Persistence still requires a user save.
    const original = { ...source, samples: source.samples.slice(0, previous.length) };
    views = previous.views.flatMap((view) => {
      if (view.settings.type !== "table" || typeof view.settings.autoAdd !== "boolean") return [];
      try {
        return [
          {
            ...(view.uid ? { uid: view.uid } : {}),
            name: view.name,
            settings: loadSettings(saveSettings(original, view.settings), source, "table", l),
          },
        ];
      } catch {
        return [];
      }
    });
  }
  remember(views);
  const fresh = () => {
    if (get() !== raw)
      throw Error(
        l("Views changed in another tab. Reopen the list.", "其他标签页已更改视图，请重新打开列表。"),
      );
  };
  function validate(view: View) {
    fresh();
    return loadSettings(saveSettings(source, view.settings), source, type, l);
  }
  async function commit(next: View[], current?: () => boolean) {
    checkViews(next,type,l);
    const plain = serializeViews(next);
    if (encoder.encode(plain).length > limit)
      throw Error(l("Local view limit reached. Save a JSON file.", "本地视图已达容量上限，请另存 JSON。"));
    const value = box ? await box.seal(plain) : plain;
    fresh();
    if (current && !current()) throw Error(l("Source changed. Reopen the list.", "来源已变更，请重新打开列表。"));
    try {
      if (store) {
        if (next.length) store.setItem(key, value);
        else store.removeItem(key);
      } else if (next.length) ephemeral.set(key, value);
      else ephemeral.delete(key);
    } catch {
      throw Error(l("Storage unavailable. Save a JSON file.", "本机存储不可用，请另存 JSON。"));
    }
    raw = next.length ? value : null;
    remember(JSON.parse(plain));
    if (typeof window !== "undefined") window.dispatchEvent(new Event("flowforge-batch-views"));
  }
  return { views, validate, commit, persistent: !!store, project: !scope && !source.saved && source.id === "workspace", storageKey: box?.id };
}
