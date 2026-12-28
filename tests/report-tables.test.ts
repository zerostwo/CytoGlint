import test from "node:test";
import assert from "node:assert/strict";
import { defaultFileTable, fileTablePages, fileTableSection } from "../src/file-table.ts";
import { displayTableCell, parseBinding, tableScopes, linkedView, projectedTable, tableRequests } from "../src/report-tables.ts";
import { continueTable, parseReportTemplate, reportItem, automaticLayout } from "../src/report-layout.ts";
import { localViews, newViewId, type View } from "../src/batch-views.ts";
import { type TableSettings } from "../src/batch-settings.ts";
import { tableData, savedSource, type BatchSource, type BatchSample } from "../src/batch-data.ts";
import type { Snapshot } from "../src/ncf-data";

const l = (en: string) => en;
const sample = (id: string, events: number, value: number | null): BatchSample => ({
  id,
  events,
  name: "Test " + id,
  group: "Specimen",
  time: "",
  plate: "Plate",
  well: "A" + id,
  populations: [
    {
      id: "",
      name: "",
      parentId: null,
      count: events,
      reason: null,
      measurements: [{ parameter: "A", plot: "", axis: "", mean: value }],
    },
  ],
});
const src: BatchSource = {
  id: "workspace",
  saved: false,
  samples: [sample("1", 10, 2.453), sample("2", 20, 0), sample("3", 13, null), sample("4", 40, 0)],
};
const cfg: TableSettings = {
  type: "table",
  mode: "samples",
  shown: ["sample", "formula1", "events"],
  sort: { id: "events", dir: -1 },
  query: "test",
  plate: "Plate",
  gate: "",
  metric: "count",
  only: false,
  removed: ["2"],
  excluded: ["4"],
  summary: true,
  aliases: [{ id: "events", name: "N" }],
  formulas: [
    {
      id: "formula1",
      name: "Half",
      expression: "[events]/2",
      format: "number",
      decimals: 1,
      grouping: false,
    },
  ],
};

test("Report selection follows the batch export across filters, removals, sorting, formulas and summary", () => {
  const t = projectedTable(src, cfg, l, 2, "Report");
  assert.deepEqual(t.columns, ["Summary", "Sample", "Half", "N"]);
  assert.deepEqual(t.raw!.slice(0, 2), [
    ["", "Test 3", "6.5", "13"],
    ["", "Test 1", "5", "10"],
  ]);
  assert.equal(t.rows[2][0], "Valid N");
  assert.equal(t.raw![2][3], "2");
  assert.equal(Number(t.raw![3][3]), 11.5);
  assert.throws(() => projectedTable(src, { ...cfg, query: "absent" }, l, 2, "Report"));
  const fresh = { ...src, samples: [sample("1", 99, null)] };
  assert.equal(projectedTable(fresh, cfg, l, 2, "Report").raw![0][2], "49.5");
});
test("Channel table keeps raw precision, missing values and genuine zero and requests its percentile set", () => {
  const c: TableSettings = {
    ...cfg,
    query: "",
    mode: "channels",
    shown: ["parameter", "mean", "hpcv"],
    aliases: [],
    ranks: [37.5],
    formulas: [],
    excluded: [],
    removed: [],
    summary: false,
    sort: undefined,
  };
  assert.deepEqual(tableRequests(c), ["mean", "p37.5", "hpcv"]);
  const t = projectedTable(src, c, l, 1, "Channels");
  assert.equal(t.raw![0][1], "2.453");
  assert.equal(t.rows[0][1], "2.5");
  assert.equal(t.rows[1][1], "0");
  assert.equal(t.rows[2][1], "—");
  assert.throws(() => projectedTable(src, { ...c, mode: "cycle", shown: ["sample"] }, l, 1, "fit"));
});
test("Standalone reports bind to an experiment and schema, never a count or another session", async () => {
  const session = {},
    a = await tableScopes(src, session);
  assert.deepEqual(
    await tableScopes({ ...src, samples: src.samples.map((s) => ({ ...s, events: 1 })) }, session),
    a,
  );
  assert.notEqual((await tableScopes(src, {})).independent, a.independent);
  assert.notEqual(
    (await tableScopes({ ...src, samples: [...src.samples].reverse() }, session)).independent,
    a.independent,
  );
  assert.deepEqual(
    await tableScopes(src, {}, "trusted origin"),
    await tableScopes(src, {}, "trusted origin"),
  );
  assert.notEqual((await tableScopes({ ...src, saved: true }, session)).linked, a.linked);
  const binding = { saved: false, scope: a.independent, settings: { ...cfg, statistics: [1234] } };
  const doc = automaticLayout([], 0, 1);
  doc.pages[0].push(reportItem("table", { table: binding }));
  const parsed = parseReportTemplate(JSON.stringify(doc));
  const stored = parsed.pages[0].find(item => item.kind === "table")?.table;
  assert.equal(stored?.scope, binding.scope);
  assert.ok(stored?.settings && !Object.hasOwn(stored.settings, "statistics"));
  // A random ID or scope can contain the digit sequence 1234.
  assert(!JSON.stringify(stored.settings).includes("1234"));
  const raw = JSON.stringify(parsed);
  assert(!raw.includes("Test 1"));
  assert(raw.includes("[events]/2"));
  assert.throws(() => parseBinding({ ...binding, scope: "other" }));
  assert.throws(() => parseBinding({ saved: false, scope: binding.scope, uid: "not an id" }));
});
test("Stable IDs survive updates and rename but cannot bind a same-name replacement or stale editor", async () => {
  const session = {},
    get = () => localViews(src, "table", session, undefined, l);
  const original: View = { uid: newViewId(), name: "Cells", settings: cfg };
  await (await get()).commit([original]);
  const old = await get();
  const updated = { ...original, name: "Counts", settings: { ...cfg, query: "Test 1" } };
  await (await get()).commit([updated]);
  const fresh = await get();
  const hit = linkedView(fresh.views, original.uid!)!;
  assert.equal(hit.name, "Counts");
  assert.equal(fresh.validate(hit).type, "table");
  assert.equal(projectedTable(src, hit.settings as TableSettings, l, 1, "Linked").raw![0][1], "Test 1");
  await assert.rejects(old.commit([original]));
  await fresh.commit([{ ...original, uid: newViewId() }]);
  assert.equal(linkedView((await get()).views, original.uid!), undefined);
  assert.equal(linkedView([original, original], original.uid!), undefined);
});

test("Per-object fields filter after sorting without overwriting the source or silently substituting missing columns", () => {
  const t = projectedTable(src, cfg, l, 2, "Report", ["sample", "formula1"]);
  assert.deepEqual(t.columns, ["Summary", "Sample", "Half"]);
  assert.deepEqual(t.raw![0], ["", "Test 3", "6.5"]);
  assert.deepEqual(cfg.shown, ["sample", "formula1", "events"]);
  assert.throws(() => projectedTable(src, cfg, l, 2, "Report", ["sample", "removed"]));
});
test("Continuation retains its binding and row range, can round-trip, and respects the page limit", () => {
  const doc = automaticLayout([], 0, 1);
  const item = reportItem("table", {
    limit: 3,
    start: 1,
    columns: ["sample"],
    table: { saved: false, scope: "a".repeat(64), uid: newViewId() },
  });
  doc.pages[0].push(item);
  assert.equal(continueTable(doc, 0, item, 4), undefined);
  const next = continueTable(doc, 0, item, 10)!;
  assert.equal(doc.pages.length, 1);
  assert.deepEqual(
    next.pages.flat().map((r) => r.start),
    [1, 4, 7],
  );
  assert.equal(new Set(next.pages.flat().map((r) => r.id)).size, 3);
  const roundtrip = parseReportTemplate(JSON.stringify(next));
  assert.deepEqual(roundtrip.pages[1][0].table, item.table);
  assert.deepEqual(roundtrip.pages[2][0].columns, ["sample"]);
  assert.equal(continueTable(doc, 0, item, 700), undefined);
});

test("A saved NCF report keeps expired gate statistics blank and does not fall back to live population values", () => {
  const rows = [0, 1].map((i) => ({
    id: "sd" + i,
    name: "Ctrl",
    events: 10,
    group: "G",
    spec: { plate: "A" },
    well: "A" + (i + 1),
    time: "",
    gates: [{ id: 1, name: "P1", parentId: null, stat: { expired: i === 1, inGate: 7, total: 10 } }],
    plots: [
      { name: "Plot", gateId: 1, inGate: 7, x: { name: "A" }, y: { name: "B" }, savedStats: { mean_x: 3.5 } },
    ],
  }));
  const saved = savedSource({ samples: rows, name: "Fixture.ncf", sha: "test" } as unknown as Snapshot);
  const view: TableSettings = {
    type: "table",
    mode: "gates",
    metric: "count",
    plate: "",
    query: "",
    gate: "",
    only: false,
    shown: ["id", "gate:P1"],
    excluded: [],
  };
  const table = projectedTable(saved, view, l, 2, "File");
  assert.deepEqual(table.rows, [
    ["sd0", "7"],
    ["sd1", "—"],
  ]);
  assert.deepEqual(table.raw, [
    ["sd0", "7"],
    ["sd1", ""],
  ]);
  assert.deepEqual(saved.samples[1].populations[1].measurements, []);
});

test("automatic table pagination retains row identity, raw values and summaries across wide and tall sections",()=>{
  const shown=Array.from({length:13},(_,i)=>"col"+i);
  const settings={...cfg,shown};
  const ref={saved:false,scope:"f".repeat(64),settings};
  const columns=["Summary",...shown];
  const rows=Array.from({length:108},(_,i)=>columns.map((name,n)=>n===0?(i===107?"Mean":""):name+" · "+i));
  const raw=rows.map(row=>row.map(v=>"raw-"+v));
  const table={name:"Wide",columns,rows,raw};
  const prepared={ref,settings,table};
  const style={...defaultFileTable,size:18,bold:true,color:"#ff8800"};
  for (const landscape of [false,true]) {
    const pages=fileTablePages(prepared,style,landscape,"subject");
    assert.ok(pages.length>5 && pages.length<200);
    const seen=new Set<string>();
    for(const [item] of pages) {
      assert.equal(item.size,18);
      assert.equal(item.color,style.color);
      assert.equal(item.bold,true);
      assert.ok((item.limit+2)*item.size<=(item.h-5)*.61);
      const section=fileTableSection(prepared,item);
      assert.deepEqual(section.columns.slice(0,2),["Summary","col0"]);
      assert.deepEqual(section.rows.map(r=>r.slice(0,2)),rows.slice(item.start,item.start+item.limit).map(r=>r.slice(0,2)));
      for (let i=0;i<section.rows.length;i++) {
        for (let j=2;j<section.columns.length;j++) {
          const id=section.columns[j]+" · "+(item.start+i);
          assert.equal(section.rows[i][j],id);
          assert.equal(section.raw![i][j],"raw-"+id);
          assert.ok(!seen.has(id));
          seen.add(id);
        }
      }
    }
    assert.equal(seen.size,rows.length*(shown.length-1));
  }
});

test("Batch and report share columns keep bounds even on copies without changing CV or counts", () => {
  const sample1 = sample("edge", 32768, 100);
  sample1.populations.push({ id: "g1", name: "A", parentId: null, count: 32767, reason: null, measurements: [] });
  const source = { ...src, samples: [sample1] };
  const { columns, rows } = tableData({ source, l,
    copies: [{id:"copy1",of:"percentParent"}],
    fields: [{gate:"A",parameter:"",metric:"total"}],
  }, "rows", "parent");
  for (const c of columns.filter(c => c.eventPercent && c.id !== "percentGrandparent")) {
    assert.equal(displayTableCell(rows[1].cells[c.id], c, 2), ">99.99");
  }
  assert.equal(columns.filter(c => c.eventPercent).length, 5);
  assert.equal(displayTableCell(99.9999, { id:"cv", name:"CV %", digits:2 }, 2), "100");
  assert.equal(displayTableCell(4500000, { id:"events", name:"Count", digits:0 }, 2), "4,500,000");
});
