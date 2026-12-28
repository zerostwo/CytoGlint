import { test } from "node:test";
import assert from "node:assert/strict";
import { reportItem } from "../src/report-layout.ts";
import { autoRules } from "../src/scope-layout.ts";
import {
  scopeHistory,
  planScopes,
  archiveBook,
  readBook,
  travelScopes,
  scopeSource,
  importScopeSource,
} from "../src/scope-book.ts";
import { reportFormat, type ReportLayout } from "../src/report-layout.ts";
import type { Workspace } from "../src/types";
import { type LinkTarget } from "../src/report-link.ts";
import type { Sample } from "../src/types";
const sample = (id: string) =>
  ({
    id,
    name: "Tube " + id,
    channels: [{ name: "DNA", label: "Blue" }],
    plots: [],
    gates: [{ id: "g" + id, name: "Alive", parent_id: null }],
  }) as unknown as Sample;
function fit(id: string) {
  return {
    kind: "fit",
    label: "Accepted fit",
    description: {
      kind: "fit",
      name: "Cycle " + id,
      model: "djf",
      parameter: "DNA",
      marker: "Blue",
      path: ["Alive"],
    },
    key: JSON.stringify(["private-session", id, "private-fit-" + id, "g" + id, 0, "djf"]),
    fields: [{ id: "rms", title: "rms" }],
  } satisfies LinkTarget;
}
function table(id: string) {
  return {
    kind: "table",
    label: "Local view " + id,
    description: { kind: "table", name: "Panel " + id, saved: false, mode: "samples", metric: "count" },
    binding: { saved: false, scope: id.repeat(64), uid: id.repeat(8) + "-abcd-abcd-abcd-123456789012" },
    fields: [{ id: "private-key-" + id, title: "Total events" }],
  } satisfies LinkTarget;
}

const choices = (id: string) => [fit(id), table(id)];
const curve = (id: string) => reportItem("fit", { ownerId: id, text: fit(id).key, columns: ["rms"] });
const panel = (id: string) =>
  reportItem("table", { ownerId: id, text: "", table: table(id).binding, columns: ["private-key-" + id] });
function setup() {
  const samples = ["a", "b", "c", "d", "e", "f"].map((id, i) => ({
    ...sample(id),
    name: i % 2 ? "Tube 2" : "Tube 1",
  }));
  const w = {
    samples,
    experiment_hierarchy: {
      name: "Collection",
      nodes: [
        { id: "source", kind: "specimen", sample_ids: ["a", "b"], name: "First" },
        { id: "next", kind: "specimen", sample_ids: ["d", "c"], name: "Second" },
        { id: "third", kind: "specimen", sample_ids: ["f", "e"], name: "Third" },
      ],
    },
  } as unknown as Workspace;
  const doc: ReportLayout = {
    format: reportFormat,
    landscape: true,
    header: "Panel {reportTitle}",
    footer: "{page}/{pages}",
    bands: { header: [reportItem("text", { text: "", y: 5, h: 20 })] },
    pages: [[], [curve("b"), curve("a"), reportItem("box")], [], [panel("a"), { ...curve("a"), start: 3 }], []],
  };
  const create = (manual = doc) =>
    scopeSource(
      w,
      "source",
      { options: autoRules, manual },
      false,
      new Map([
        ["a", choices("a")],
        ["b", choices("b")],
      ]),
    );
  const clip = create();
  const [c, d, e, f] = ["c", "d", "e", "f"].map(choices);
  const links = {
    catalogs: new Map([
      [
        "next",
        new Map([
          ["c", c],
          ["d", d],
        ]),
      ],
      [
        "third",
        new Map([
          ["e", e],
          ["f", f],
        ]),
      ],
    ]),
    choices: new Map([
      [
        "next",
        new Map([
          ["0-0", c[0]],
          ["0-1", c[1]],
          ["1-0", d[0]],
        ]),
      ],
      [
        "third",
        new Map([
          ["0-0", e[0]],
          ["0-1", e[1]],
          ["1-0", f[0]],
        ]),
      ],
    ]),
  };
  return { w, doc, clip, links, create };
}
test("whole specimen templates preserve margins, blank pages, links, and one transaction across specimens", () => {
  const { w, doc, clip, links } = setup();
  assert.doesNotMatch(clip.raw, /private|ownerId|uid|columns.*private|results|session/);
  const source = importScopeSource(clip.raw, "My file", true);
  const old = scopeHistory(),
    keys = ["next", "third"];
  assert(!planScopes(w, old, keys, source, true).next);
  const plan = planScopes(w, old, keys, source, false, undefined, links);
  assert(plan.next, JSON.stringify(plan.rows.map((r) => r.error)));
  const next = plan.next;
  const saved = readBook(w, JSON.parse(JSON.stringify(archiveBook(w, next.docs))));
  assert.equal(saved.skipped, 0);
  for (const [key, one, two] of [
    ["next", "c", "d"],
    ["third", "e", "f"],
  ]) {
    const page = saved.docs.get(key)!.manual!;
    assert.deepEqual(
      page.pages.map((p) => p.length),
      [0, 3, 0, 2, 0],
    );
    assert.equal(page.landscape, true);
    assert.equal(page.header, doc.header);
    assert.equal(page.footer, doc.footer);
    assert.equal(page.bands!.header![0].y, 5);
    assert.deepEqual(
      page.pages[1].map((r) => r.ownerId),
      [two, one, undefined],
    );
    assert.equal(page.pages[1][0].text, fit(two).key);
    assert.equal(page.pages[3][1].text, fit(one).key);
    assert.equal(page.pages[3][1].start, 3);
    assert.deepEqual(page.pages[3][0].table, table(one).binding);
    assert.deepEqual(page.pages[3][0].columns, ["private-key-" + one]);
  }
  const undo = travelScopes(next, false)!;
  assert.equal(undo.docs.size, 0);
  assert.equal(travelScopes(undo, true)!.docs, next.docs);
});
test("unmatched result, wrong target, stale selection or a duplicate tube blocks the entire group", () => {
  const { w, clip, links } = setup();
  const plan = (pairs?: string[]) =>
    planScopes(
      w,
      scopeHistory(),
      ["source", "next", "third"],
      clip,
      false,
      pairs
        ? new Map([
            [
              "third",
              new Map([
                ["0", pairs[0]],
                ["1", pairs[1]],
              ]),
            ],
          ])
        : undefined,
      links,
    );
  assert(plan().next);
  assert(!plan(["e", "e"]).next);
  assert(!plan(["f", "e"]).next);
  links.catalogs.get("third")!.set("e", choices("e"));
  assert(!plan().next);
  links.catalogs.get("third")!.set("e", []);
  assert.match(plan().rows[1].error!, /No matching/);
  assert(!planScopes(w, scopeHistory(), ["@file"], clip, true, undefined, links).next);
});
test("reject inconsistent paper sizes, blank page overflow, missing references and stale links", () => {
  const { clip, create, doc } = setup();
  for (const change of [
    (x: any) => (x.after = 198),
    (x: any) => (x.before = -1),
    (x: any) => (x.objects.groups[0].objects.landscape = false),
    (x: any) => (x.frame.pages = []),
    (x: any) => (x.objects.groups[0].objects.links = []),
    (x: any) => (x.objects.order[0][0] = 41),
    (x: any) => (x.objects.groups[1].objects.pages[0][0].text = "local"),
  ]) {
    const x = JSON.parse(clip.raw);
    change(x);
    assert.throws(() => importScopeSource(JSON.stringify(x), "Invalid", true));
  }
  doc.pages[1][0].text = fit("a").key;
  assert.throws(() => create(doc));
});

test("embedded views use only target settings, reopen and export again without disclosing row filters", () => {
  const { w, clip, links } = setup();
  const target = links.catalogs.get("next")!.get("c")![1];
  const settings = {
    type: "table",
    mode: "samples",
    metric: "count",
    query: "local-filter",
    plate: "",
    gate: "",
    shown: ["sample", "events"],
    excluded: ["d"],
    only: false,
    autoAdd: false,
  } as const;
  const independent = { saved: false, scope: "1".repeat(64), settings: structuredClone(settings) };
  const embedded = { ...links, embed: true };
  const apply = () => planScopes(w, scopeHistory(), ["next"], clip, false, undefined, embedded);
  assert(!apply().next);
  Object.assign(target, { independent });
  const plan = apply();
  assert(plan.next, plan.rows[0].error ?? "Expected a valid plan");
  const reopened = readBook(w, archiveBook(w, plan.next.docs));
  const saved = reopened.docs.get("next")!;
  const ref = saved.manual!.pages[3][0].table!;
  assert.deepEqual(ref, independent);
  assert(!ref.uid);
  const catalog = new Map<string, LinkTarget[]>(links.catalogs.get("next")!);
  catalog.set("c", [fit("c"), { ...table("c"), binding: ref } as LinkTarget]);
  const outgoing = scopeSource(w, "next", saved, false, catalog);
  assert.doesNotMatch(outgoing.raw, /local-filter|private|settings|excluded|ownerId|uid/);
  assert.throws(() => scopeSource(w, "next", saved, false, links.catalogs.get("next")));
  assert.equal(
    planScopes(w, scopeHistory(), ["next"], clip, false, undefined, links).next!.docs.get("next")!.manual!
      .pages[3][0].table!.uid,
    table("c").binding.uid,
  );
});
