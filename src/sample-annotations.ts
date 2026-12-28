import type { LocalNotes, StatisticBinding, Subject } from "./sample-details";

type WorkingSet = Map<string, LocalNotes>;
export const emptyNote = (): LocalNotes => ({ note: "", keywords: {} });
const withStatistics = "flowforge-sample-annotations-v2";
const version = "flowforge-sample-annotations-v1";
export const maxFile = 8_000_000;
export const maxNote = 4096,
  maxValue = 1024,
  maxKeys = 128;
const validText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length <= max && !v.includes("\0");
export function checkKey(input: string, existing: string[], rename?: string) {
  const key = input.trim();
  if (
    !key ||
    key.length > 80 ||
    /^[$]|^#(?:$|[$#@]|NC|DFC|FLOWFORGE)|^(?:FLOWFORGE|__proto__$|constructor$|prototype$)/i.test(key) ||
    /[\u0000-\u001f\u007f]/.test(key)
  )
    return;
  if (existing.some((k) => k !== rename && k.toUpperCase() === key.toUpperCase())) return;
  return key;
}
function owner({ sample: s, record: r, source }: Subject) {
  // Keep session edits through display-name and compensation changes. Bind to
  // original parameters, acquisition metadata, event count and the actual ID.
  return JSON.stringify([
    s.id,
    s.sourceName ?? s.name,
    s.events,
    (s.source_original_channels ?? s.original_channels).map((c) => [c.name, c.label, c.range]),
    Object.keys(r.keywords)
      .sort()
      .map((k) => [k, r.keywords[k]]),
    r.notes ?? null,
    r.merge_sources ?? null,
    ...(source ? [source.sha, source.tube.id, source.tube.well] : []),
  ]);
}
export function savedNotes(subjects: Pick<Subject, "sample">[]): WorkingSet {
  return new Map(
    subjects.map(({ sample }) => {
      const { note, keywords, statistics } = sample.annotations ?? emptyNote();
      return [
        sample.id,
        {
          note,
          keywords: { ...keywords },
          ...(statistics ? { statistics: structuredClone(statistics) } : {}),
        },
      ];
    }),
  );
}

export function noteChanges(subjects: Pick<Subject, "sample">[], draft: WorkingSet) {
  return subjects.flatMap(({ sample }) => {
    const value = draft.get(sample.id);
    const expected = sample.annotations ?? null;
    const old = expected ?? emptyNote();
    if (
      !value ||
      (value.note === old.note &&
        Object.keys(value.statistics ?? {}).length === Object.keys(old.statistics ?? {}).length &&
        Object.entries(value.statistics ?? {}).every(([k, v]) => {
          const a = old.statistics?.[k];
          return a?.uid === v.uid && a.column === v.column && a.table === v.table;
        }) &&
        Object.keys(value.keywords).length === Object.keys(old.keywords).length &&
        Object.entries(value.keywords).every(
          ([k, v]) => Object.hasOwn(old.keywords, k) && old.keywords[k] === v,
        ))
    )
      return [];
    return [
      { id: sample.id, source: sample.sourceName ?? sample.name, events: sample.events, expected, value },
    ];
  });
}

export function editKeys(
  input: WorkingSet,
  ids: string[],
  old: string | undefined,
  key: string | undefined,
  statistical = false,
): WorkingSet {
  const next = new Map(input);
  const selected = ids.map((id) => next.get(id) ?? emptyNote());
  if (
    key &&
    checkKey(
      key,
      selected.flatMap((w) => [
        ...Object.keys(w.keywords).filter((k) => statistical || k !== old),
        ...Object.keys(w.statistics ?? {}).filter((k) => !statistical || k !== old),
      ]),
    ) !== key
  )
    throw Error("invalid-key");
  for (const [i, id] of ids.entries()) {
    const v = selected[i];
    if (statistical) {
      if (!old || !v.statistics || !Object.hasOwn(v.statistics, old)) continue;
      const { statistics: source, ...rest } = v;
      const statistics = { ...source };
      if (key) statistics[key] = statistics[old];
      if (old !== key) delete statistics[old];
      next.set(id, Object.keys(statistics).length ? { ...rest, statistics } : rest);
      continue;
    }
    if (old && !Object.hasOwn(v.keywords, old)) continue;
    const keywords = { ...v.keywords };
    if (key) keywords[key] = old ? keywords[old] : "";
    if (old && old !== key) delete keywords[old];
    if (Object.keys(keywords).length + Object.keys(v.statistics ?? {}).length > maxKeys)
      throw Error("too-many");
    next.set(id, { ...v, keywords });
  }
  return next;
}
export function copyKeyword(input: WorkingSet, subjects: Subject[], name: string) {
  const ids = subjects.map((x) => x.sample.id);
  const result = editKeys(input, ids, undefined, name);
  for (const { sample, record } of subjects) {
    if (!Object.hasOwn(record.keywords, name)) continue;
    const value = record.keywords[name];
    if (!validText(value, maxValue)) throw Error("invalid");
    result.get(sample.id)!.keywords[name] = value;
  }
  return result;
}
async function fingerprint(subject: Subject) {
  // An identity check for a manual import, not authentication. Never transfer
  // instrument identifiers, raw files or acquisition fields in the notes file.
  const data = new TextEncoder().encode(owner(subject));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function exportNotes(subjects: Subject[], notes: WorkingSet) {
  const rows = await Promise.all(
    subjects.map(async (s) => ({
      id: s.sample.id,
      link: await fingerprint(s),
      ...(notes.get(s.sample.id) ?? emptyNote()),
    })),
  );
  const out = JSON.stringify(
    {
      format: rows.some((r) => r.statistics || Object.keys(r.keywords).some((k) => k.startsWith("#")))
        ? withStatistics
        : version,
      rows,
    },
    null,
    2,
  );
  if (new TextEncoder().encode(out).length > maxFile) throw Error("file-size");
  return out;
}
export async function importNotes(raw: string, subjects: Subject[]): Promise<WorkingSet> {
  if (!subjects.length || new TextEncoder().encode(raw).length > maxFile) throw Error("file-size");
  const doc = JSON.parse(raw);
  if (
    (doc?.format !== version && doc?.format !== withStatistics) ||
    !Array.isArray(doc.rows) ||
    doc.rows.length !== subjects.length
  )
    throw Error("scope");
  const rows = new Map<string, unknown>(doc.rows.map((r: { id: string }) => [r.id, r]));
  const next = new Map<string, LocalNotes>();
  for (const s of subjects) {
    const r = rows.get(s.sample.id) as (LocalNotes & { link: string }) | undefined;
    if (!r || r.link !== (await fingerprint(s))) throw Error("scope");
    if (
      !validText(r.note, maxNote) ||
      !r.keywords ||
      typeof r.keywords !== "object" ||
      Array.isArray(r.keywords) ||
      Object.keys(r.keywords).length > maxKeys
    )
      throw Error("invalid");
    const keywords: Record<string, string> = {};
    for (const [name, value] of Object.entries(r.keywords)) {
      if (!name || checkKey(name, Object.keys(keywords)) !== name || !validText(value, maxValue))
        throw Error("invalid");
      keywords[name] = value;
    }
    const statistics: Record<string, StatisticBinding> = {};
    if (r.statistics !== undefined) {
      if (
        doc.format !== withStatistics ||
        !r.statistics ||
        typeof r.statistics !== "object" ||
        Array.isArray(r.statistics)
      )
        throw Error("invalid");
      const names = Object.keys(keywords);
      for (const [key, ref] of Object.entries(r.statistics)) {
        if (
          !key ||
          names.length >= maxKeys ||
          checkKey(key, names) !== key ||
          !ref ||
          Object.keys(ref).sort().join() !== "column,table,uid" ||
          !validText(ref.uid, 36) ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(ref.uid) ||
          !validText(ref.table, 256) ||
          !ref.table.trim() ||
          !validText(ref.column, 4096) ||
          !ref.column.trim() ||
          /^(?:keyword|statistic|working):/.test(ref.column)
        )
          throw Error("invalid");
        names.push(key);
        statistics[key] = ref;
      }
    }
    next.set(s.sample.id, {
      note: r.note,
      keywords,
      ...(Object.keys(statistics).length ? { statistics } : {}),
    });
  }
  return next;
}
