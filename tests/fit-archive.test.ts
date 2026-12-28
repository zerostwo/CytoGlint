import { test } from "node:test";
import assert from "node:assert/strict";
import { archiveFits, restoreFits, newFitLink, inFitSession } from "../src/fit-archive.ts";
import { sourceForFit, type FitInput, type FitResult, type StoredFit } from "../src/fit-record.ts";
import { liveSource } from "../src/batch-data.ts";
import { fitSeries } from "../src/batch-fits.ts";
import { reportFits } from "../src/report-analysis.ts";
import type { Sample, Workspace } from "../src/types";

function sample(id = "s1") {
  const channels = [
    { name: "A", label: "DNA", range: 16 },
    { name: "B", label: "DNA", range: 16 },
  ];
  return {
    id,
    name: "Raw " + id,
    events: 200,
    channels,
    original_channels: structuredClone(channels),
    compensated: true,
    compensation_state: {
      channels: [0, 1],
      method: "compensation",
      matrix: [
        [1, 0.02],
        [0.01, 1],
      ],
      weights: null,
    },
    gates: [
      {
        id: "g" + id,
        parent_id: null,
        name: "Cells",
        count: 160,
        x: 0,
        shape: { type: "range", min: 0, max: 16 },
      },
    ],
    plots: [],
  } as unknown as Sample;
}
const workspace = (...samples: Sample[]) => ({ samples }) as Workspace;
function result(q: FitInput): FitResult {
  return {
    ...q,
    channel_name: "A",
    status: "ok",
    bins: 16,
    min: 0,
    max: 16,
    x: Array.from({ length: 16 }, (_, i) => i + 0.5),
    counts: Array(16).fill(10),
    included: 160,
    excluded: 0,
    selected_events: 160,
    result: { converged: true },
    metrics: { freq_g1: q.sample_id === "s1" ? 54 : 52 },
  } as unknown as FitResult;
}
function recipe(s: Sample, id = "1", groupId = "pair"): StoredFit {
  const input: FitInput = {
    kind: "djf",
    sample_id: s.id,
    gate_id: s.gates[0].id,
    channel: 0,
    bins: 16,
    min: 0,
    max: 16,
    s_shape: "trapezoid",
    g1_mean: 5,
    g1_cv: 6,
    fixed: ["g1_cv"],
  };
  const source = sourceForFit(s, input)!;
  return {
    id,
    linkId: newFitLink(),
    groupId,
    input,
    source,
    status: "ok",
    sample: s.name,
    channel: "A",
    name: "周期 " + id,
    population: "Cells",
    result: result(input),
  };
}
const replay = async (q: FitInput) => result(q);

test("Portable fits retain the same report and series bindings, but never accept old measurements", async () => {
  const a = sample(),
    b = sample("s4"),
    records = [recipe(a), recipe(b, "2")];
  assert.equal(archiveFits([]), undefined);
  const saved = archiveFits(records)!;
  assert(!JSON.stringify(saved).includes('"result"'));
  assert(!JSON.stringify(saved).includes('"metrics"'));
  const input = JSON.parse(JSON.stringify(saved));
  input.rows[1].result = { status: "ok", metrics: { freq_g1: 99999 } };
  input.rows[1].status = "ok";
  const owner = workspace(b, { ...a, sourceName: a.name, name: "Alias" });
  const calls: FitInput[] = [];
  const out = await restoreFits(input, owner, async (q) => {
    calls.push(q);
    return result(q);
  });
  assert.deepEqual(
    calls,
    records.map((r) => r.input),
  );
  assert.equal(out.failed, 0);
  assert.equal(out.records[0].sample, "Alias");
  assert.equal(out.records[1].result?.metrics.freq_g1, 52);
  assert.deepEqual(archiveFits(out.records), saved);
  const reportKey = (r: StoredFit[]) => reportFits(a, r)[0].key;
  assert.equal(reportKey(out.records), reportKey(records));
  assert.notEqual(reportKey(out.records), reportKey([recipe(a)]));
  const series = (r: StoredFit[]) =>
    fitSeries(liveSource([a, b], undefined, undefined, false, r), "cycle", (en) => en);
  assert.equal(series(out.records).length, 1);
  assert.equal(series(out.records)[0].id, series(records)[0].id);
  assert.ok(series(out.records)[0].ready);
});

test("Changed gate, compensation, unavailable channel or origin never launch a silent refit", async () => {
  const saved = archiveFits([recipe(sample())])!;
  for (const mutate of [
    (s: Sample) => (s.name = "other"),
    (s: Sample) => (s.compensation_state!.matrix[0][1] = 0.05),
    (s: Sample) => (s.channels[0].label = "DAPI"),
    (s: Sample) => s.gates.splice(0),
    (s: Sample) => Object.assign(s.gates[0], { shape: { type: "range", min: 1, max: 16 } }),
    (s: Sample) => (s.unavailable_channels = { 0: "Unmeasured" }),
    (s: Sample) => s.events++,
    (s: Sample) => (s.id = "other"),
  ]) {
    const s = sample();
    mutate(s);
    let calls = 0;
    const out = await restoreFits(saved, workspace(s), async (q) => {
      calls++;
      return result(q);
    });
    assert.equal(calls, 0);
    assert.equal(out.failed, 1);
    assert(!out.records.length || (out.records[0].status === "stale" && !out.records[0].result));
    if (out.records.length) assert.equal(out.records[0].source.count, null);
    assert.deepEqual(reportFits(s, out.records), []);
  }
  const s = sample();
  s.gates[0].name = "Renamed";
  assert.equal((await restoreFits(saved, workspace(s), replay)).records[0].population, "Renamed");
});

test("Watson and floating proliferation keep constraints, reject a changed model and share a single source", async () => {
  const s = sample(),
    a = recipe(s),
    b = recipe(s, "2", "division");
  const q = { sample_id: s.id, channel: 0, gate_id: s.gates[0].id, bins: 16 };
  a.input = {
    ...q,
    kind: "watson",
    g1_mean: 4,
    g2_mean: 8,
    g2_g1_ratio: 2,
    fixed: ["g1_mean"],
    max_iterations: 120,
  };
  b.input = {
    ...q,
    kind: "proliferation",
    model: "floating",
    generations: 3,
    parent_mean: 2,
    sigma: 0.08,
    fixed: ["sigma"],
  };
  const saved = archiveFits([a, b])!;
  assert.equal(saved.sources.length, 1);
  const run = async (q: FitInput) => ({
    ...result(q),
    result: { converged: true, model: { type: q.model } },
  });
  const read = await restoreFits(saved, workspace(s), run);
  assert.equal(read.failed, 0);
  assert.deepEqual(
    read.records.map((row) => row.input),
    [a.input, b.input],
  );
  const wrong = await restoreFits(saved, workspace(s), async (q) => ({
    ...result(q),
    result: { converged: true, model: { type: "standard" } },
  }));
  assert.equal(wrong.failed, 1);
  assert.equal(wrong.records[0].status, "ok");
  assert.equal(wrong.records[1].status, "error");
  assert.equal(wrong.records[1].result, undefined);
});

test("Malformed input, conflicting links and oversized batches cannot reach the engine", async () => {
  const a = sample(),
    b = sample("s4"),
    w = workspace(a, b);
  const raw = archiveFits([recipe(a)])!;
  for (const extra of [
    { bins: 1024 },
    { kind: "histogram" },
    { bad: true },
    { channel: -1 },
    { fixed: ["missing"] },
    { max_iterations: 1e6 },
    { s_shape: "gaussian" },
    { min: 17 },
    { max: NaN },
  ]) {
    const input = { ...raw.rows[0].input, ...extra };
    const out = await restoreFits({ ...raw, rows: [{ ...raw.rows[0], input }] }, w, replay);
    assert.deepEqual(out, { failed: 1, records: [] });
  }
  const pair = archiveFits([recipe(a), recipe(b, "2")])!;
  for (const patch of [{ linkId: pair.rows[0].linkId }, { id: pair.rows[0].id }]) {
    const out = await restoreFits(
      { ...pair, rows: [pair.rows[0], { ...pair.rows[1], ...patch }] },
      w,
      replay,
    );
    assert.deepEqual(out, { failed: 2, records: [] });
  }
  assert.deepEqual(await restoreFits(archiveFits([recipe(a), recipe(a, "3")]), w, replay), {
    failed: 2,
    records: [],
  });
  assert.deepEqual(await restoreFits({ ...raw, rows: Array(2048).fill(raw.rows[0]) }, w, replay), {
    failed: 2048,
    records: [],
  });
  assert.deepEqual(await restoreFits(undefined, w, replay), { failed: 0, records: [] });
  assert.equal((await restoreFits({ version: 99 }, w, replay)).failed, 1);
});

test("Failures and stale engine replies expose no metrics. A valid sibling survives.", async () => {
  const a = sample(),
    b = sample("s4"),
    raw = archiveFits([recipe(a), recipe(b, "2")])!;
  for (const patch of [
    { status: "not_converged" },
    { status: "invalid_fit" },
    { metrics: { freq_g1: Infinity } },
    { selected_events: 2 },
    { sample_id: b.id },
    { min: 2 },
    { result: { converged: false } },
    null,
  ]) {
    const out = await restoreFits(raw, workspace(a, b), async (q) => {
      if (q.sample_id === b.id) return result(q);
      if (!patch) throw Error("Engine unavailable");
      return { ...result(q), ...patch } as FitResult;
    });
    assert.equal(out.failed, 1);
    assert.notEqual(out.records[0].status, "ok");
    assert.equal(out.records[0].result, undefined);
    assert.equal(out.records[1].status, "ok");
    assert.deepEqual(reportFits(a, out.records), []);
  }
  let active = true,
    calls = 0;
  const cancelled = await restoreFits(
    raw,
    workspace(a, b),
    async (q) => {
      calls++;
      active = false;
      return result(q);
    },
    () => active,
  );
  assert.deepEqual(cancelled, { failed: 2, records: [] });
  assert.equal(calls, 1);
});

test("Identical NCF ordinals in cached workers, replacement wells and downloaded JSON are isolated", () => {
  const row = recipe(sample());
  const first = {} as Worker,
    second = {} as Worker;
  const entries = [{ ...row, session: first, well: "1" }, { ...row, session: second, well: "2" }, row];
  assert.deepEqual(
    entries.filter((e) => inFitSession(e, first, "1")),
    [entries[0]],
  );
  assert.deepEqual(
    entries.filter((e) => inFitSession(e, second, "1")),
    [],
  );
  assert.deepEqual(
    entries.filter((e) => inFitSession(e, first, "2")),
    [],
  );
  assert.deepEqual(
    entries.filter((e) => inFitSession(e)),
    [row],
  );
  const raw = archiveFits(entries.slice(0, 1))!;
  assert(!("session" in raw.rows[0]));
  assert(!("well" in raw.rows[0]));
});

test("Post gain stays in fit provenance, never in parameter names or portable report keys", async () => {
  const s = sample(), original = recipe(s);
  const unchanged = { ...s, post_gain: [1, 1] };
  assert.equal(sourceForFit(unchanged, original.input)?.signature, original.source.signature);
  const adjusted = { ...s, post_gain: [2, 1] };
  const saved = recipe(adjusted);
  assert.notEqual(saved.source.signature, original.source.signature);
  assert.equal(saved.source.channel, "A");
  const archive = archiveFits([saved]);
  const reopened = await restoreFits(archive, workspace(adjusted), replay);
  assert.equal(reopened.failed, 0);
  const fit = reportFits(adjusted, reopened.records)[0];
  assert.match(fit.label, /A\*/);
  assert.equal(fit.gain, 2);
  assert.equal(fit.record.channel, "A");
  assert.equal(fit.key, reportFits(adjusted, [saved])[0].key);
  const cleared = await restoreFits(archive, workspace(s), replay);
  assert.equal(cleared.failed, 1);
  assert.equal(cleared.records[0].status, "stale");
  assert.deepEqual(reportFits(s, [saved]), []);
  assert.deepEqual(reportFits(adjusted, [original]), []);
});

import { archiveFitViews, fitHost, fitReportWorkspace, hasFit, readFitViews, resolveFitViews, viewKey } from "../src/fit-views.ts";
import { defaultDisplay } from "../src/fit-panel.ts";

function fitWorkspaceFixture() {
  const s = sample(), row = recipe(s);
  const settings = fitHost(s, row.input).settings!;
  s.plots = [{id:"p1", kind:"scatter", name:"Plot 1", order:0, visible:true,
    selected_gate_id:s.gates[0].id, population_gate_id:null, settings:{...settings,x:1,y:0}}];
  const w = workspace(s);
  w.active_id=s.id; w.plots=s.plots;
  w.plot_views=[{id:"p1",sample_id:s.id,gates:s.gates,data:{points:[],bounds:[0,1,0,1],shown:1,total:s.events}}];
  const binding={sample:s.id,plot:"p1",link:row.linkId!,display:{...defaultDisplay,colors:{g1:"#baddec"}}};
  return {w,s,row,binding};
}

test("Fit placement creates a separate histogram and leaves the original axes and gates intact",()=>{
  const {s,w,row,binding}=fitWorkspaceFixture(), before=structuredClone(w);
  const division=fitHost(s,{...row.input,kind:"proliferation",channel:1});
  assert.equal(division.kind,"histogram");
  assert.equal(division.settings?.x,1);
  assert.equal(division.settings?.x_transform.type,"log10");
  assert.equal(division.population_gate_id,s.gates[0].id);
  const views=resolveFitViews([binding],w,[row]);
  assert.equal(views.get(viewKey(s.id,"p1"))?.record,row);
  const report=fitReportWorkspace(w,views,false);
  assert.equal(report.plots[0].kind,"histogram");
  assert.equal(report.plots[0].settings.x,0);
  assert.equal(report.plots[0].population_gate_id,s.gates[0].id);
  assert.equal(report.plot_views[0].data.histogram?.included,row.result?.included);
  assert.deepEqual(report.plot_views[0].gates,[]);
  assert.deepEqual(w,before);
});

test("Fit bindings contain settings only and reject ambiguous owners, wrong samples and malformed colors",()=>{
  const {s,w,row,binding}=fitWorkspaceFixture();
  const raw=archiveFitViews(resolveFitViews([binding],w,[row]))!;
  assert.deepEqual(raw,{version:1,rows:[binding]});
  assert.deepEqual(readFitViews(raw,w,[row]),{rows:[binding],skipped:0});
  assert.equal(readFitViews({...raw,rows:[binding,binding]},w,[row]).skipped,2);
  for(const invalid of [
    {...binding,plot:"unknown"},{...binding,sample:"s2"},{...binding,link:newFitLink()},
    {...binding,display:{...defaultDisplay,colors:{g1:"url(anything)"}}},
    {...binding,display:{...defaultDisplay,colors:{unknown:"#abcdef"}}},
  ]) {
    assert.deepEqual(readFitViews({...raw,rows:[invalid]},w,[row]),{rows:[],skipped:1});
  }
  assert.equal(archiveFitViews(resolveFitViews([binding],w,[])),undefined);
  assert.equal(readFitViews(raw,w,[{...row,input:{...row.input,sample_id:"other"}}]).skipped,1);
  s.plots[0].kind="spectrum";
  assert.equal(resolveFitViews([binding],w,[row]).size,0);
});

test("Plots sharing a fit retain independent result, sum, component and fill switches on reopen", () => {
  const { w, s, row, binding } = fitWorkspaceFixture();
  s.plots.push({ ...s.plots[0], id: "p2", order: 1 });
  const second = { ...binding, plot: "p2", display: {
    ...binding.display, stats: false, sum: false, components: false, fill: true,
  }};
  const initial = structuredClone({ w, row });
  const archive = archiveFitViews(resolveFitViews([binding, second], w, [row]))!;
  const saved = JSON.stringify(archive);
  assert.ok(!saved.includes('"metrics"') && !saved.includes('"result"'));
  const restored = readFitViews(JSON.parse(saved), w, [row]);
  assert.equal(restored.skipped, 0);
  const views = resolveFitViews(restored.rows, w, [row]);
  for (const expected of [binding, second]) {
    const v = views.get(viewKey(s.id, expected.plot))!;
    assert.deepEqual(v.display, expected.display);
    assert.equal(v.record, row);
  }
  // A malformed flag invalidates only the affected view.
  for (const key of ["stats", "sum", "components", "fill"]) {
    const corrupted = JSON.parse(saved);
    corrupted.rows[1].display[key] = 1;
    assert.deepEqual(readFitViews(corrupted, w, [row]), { rows: [binding], skipped: 1 });
  }
  assert.deepEqual({ w, row }, initial);
});

test("A stale fit is retained for refitting but never shown or exported as its underlying scatter plot",()=>{
  const {w,row,binding}=fitWorkspaceFixture();
  const views=resolveFitViews([binding],w,[{...row,status:"stale",result:undefined}]);
  assert.equal(hasFit(views.get(viewKey("s1","p1"))!),false);
  assert.equal(fitReportWorkspace(w,views,false).plot_views[0].data.available,false);
  assert.equal(archiveFitViews(views)?.rows[0].link,row.linkId);
});

test("Cycle archive replays synchrony, tail cutoff and peak bounds without storing computed data", async () => {
  const s = sample(), entry = recipe(s);
  Object.assign(entry.input, {
    synchronous_s: true, tail_sd: 2.5, g1_min: 4.5, g1_max: 5.5, g2_min: 9, g2_max: 12
  });
  const saved = archiveFits([entry])!;
  const analyze = async (q: FitInput) => {
    const fit = result(q);
    Object.assign(fit.result!, {
      synchronous_s: true, tail_sd: 2.5, s_shape: "trapezoid",
      sub_g1_count: 4, super_g2_count: null, sync_s_curve: Array(16).fill(0.5)
    });
    Object.assign(fit.metrics, {
      g1_mean: 5, g2_mean: 11, g1_sd: 0.3, g2_sd: 2, freq_s: 28,
      freq_sub_g1: 2.5, freq_super_g2: null, sub_g1_limit: 4.25, super_g2_limit: 16,
      sync_s_mean: 7, sync_s_sd: 0.5, freq_sync_s: 5
    });
    return fit;
  };
  const restored = await restoreFits(JSON.parse(JSON.stringify(saved)), workspace(s), analyze);
  assert.equal(restored.failed, 0);
  assert.deepEqual(restored.records[0].input, entry.input);
  assert.equal(restored.records[0].result?.metrics.freq_super_g2, null);
  assert.equal(restored.records[0].result?.metrics.freq_sub_g1, 2.5);
  assert.ok(!JSON.stringify(archiveFits(restored.records)).includes("sync_s_curve"));
  assert.equal((await restoreFits(saved, workspace(s), replay)).failed, 1);
  for (const patch of [
    { tail_sd: 0.9 }, { tail_sd: 6.1 }, { synchronous_s: "yes" }, { g1_min: 5.5 },
    { g1_max: "5.2" }, { g2_max: 8 }, { fixed: ["g1_min"] }, { kind: "watson", s_shape: undefined },
  ]) {
    const bad = structuredClone(saved);
    Object.assign(bad.rows[0].input, patch);
    const out = await restoreFits(bad, workspace(s), analyze);
    assert.equal(out.failed, 1);
    assert.equal(out.records.length, 0);
  }
});
