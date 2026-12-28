import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultReportOptions,
  planReports,
  reportMembers,
  reportBranches,
  distinctReportFiles,
  reportListLabels,
  reportUnits,
  projectUnits,
  reportTimestamp,
  reportView,
} from "../src/report-batch.ts";
import { reportPDF } from "../src/report-pdf.ts";
import type { Workspace, Sample, PlotState, PlotView } from "../src/types";

function workspace() {
  const samples = ["A", "a", "A", "a", "A"].map(
    (name, i) => ({ id: "s" + i, name, gates: [], plots: [] }) as unknown as Sample,
  );
  const node = (id: string, parent_id: string | null, sample_ids?: string[]) => ({
    id,
    parent_id,
    name: "rep../α",
    kind: sample_ids ? "specimen" : "group",
    sample_ids: sample_ids ?? [],
    control: null,
  });
  return {
    samples,
    experiment_hierarchy: {
      name: "Exp:A",
      nodes: [
        node("g1", null),
        node("g2", "g1"),
        node("a", "g1", ["s0", "s1"]),
        node("b", "g1", ["s2"]),
        node("c", "g2", ["s3"]),
      ],
    },
  } as unknown as Workspace;
}
test("report membership uses specimen IDs, including homonyms and nested groups", () => {
  const m = reportMembers(workspace(), false);
  assert.deepEqual(
    reportUnits("sample", m).map((r) => r.members.length),
    [1, 1, 1, 1, 1],
  );
  assert.deepEqual(
    reportUnits("specimen", m).map((r) => r.members.length),
    [2, 1, 1, 1],
  );
  assert.deepEqual(
    reportUnits("group", m).map((r) => r.members.length),
    [3, 1, 1],
  );
  assert.deepEqual(
    reportUnits("file", m).map((r) => r.members.length),
    [5],
  );
  assert.equal(m[3].groupPath, "rep../α / rep../α");
  assert.equal(m[4].group, undefined);
});
test("merge only checked reports, never pull unselected siblings into the document", () => {
  const units = reportUnits("sample", reportMembers(workspace(), true)).slice(1, 4);
  const merged = planReports(units, { ...defaultReportOptions, merge: "group" }, "now");
  assert.deepEqual(
    merged.map((d) => d.units.map((u) => u.members[0].sample.id)),
    [["s1", "s2"], ["s3"]],
  );
  assert.equal(new Set(merged.map((d) => d.filename)).size, 2);
  assert.deepEqual(planReports([], { ...defaultReportOptions, merge: "file" }, "stamp"), []);
});
test("automatic PDF names use local timestamp and safe collision-resistant stems", () => {
  const stamp = reportTimestamp(new Date(2026, 1, 2, 9, 8, 7));
  assert.equal(stamp, "20260202_090807");
  const units = reportUnits("sample", reportMembers(workspace(), true));
  const names = planReports(units, defaultReportOptions, stamp).map((d) => d.filename);
  assert.ok(names.every((n) => !/[\/\\:]/.test(n) && n.endsWith(".pdf")));
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, names.length);
  assert.equal(
    planReports(units, { ...defaultReportOptions, prefix: false }, stamp)[0].filename,
    "A_" + stamp + ".pdf",
  );
});
test("missing, hidden, mismatched and ambiguous plot views cannot provide an image", () => {
  const w = workspace(),
    sample = w.samples[0];
  const p = { id: "p0", visible: true, kind: "scatter", population_gate_id: null } as PlotState;
  const v = { id: p.id, sample_id: sample.id, data: {} } as PlotView;
  w.plot_views = [v];
  assert.equal(reportView(w, sample, p), v);
  assert.equal(reportView(w, w.samples[1], p), undefined);
  assert.equal(reportView(w, sample, { ...p, visible: false }), undefined);
  assert.equal(reportView(w, sample, { ...p, population_gate_id: "missing" }), undefined);
  assert.equal(reportView(w, sample, { ...p, kind: "spectrum" }), undefined);
  for (const data of [{ sample_id: "s2" }, { plot_id: "other" }, { available: false }]) {
    w.plot_views = [{ ...v, data: { ...v.data, ...data } }];
    assert.equal(reportView(w, sample, p), undefined);
  }
  w.plot_views = [v, v];
  assert.equal(reportView(w, sample, p), undefined);
});
test("PDF cross-reference offsets count binary bytes and each layout retains A4 orientation", () => {
  const page = { width: 80, height: 114, bytes: new Uint8Array([255, 216, 0, 1, 128, 255, 217]) };
  const text = Buffer.from(reportPDF([page, { ...page, width: 114, height: 80 }])).toString("latin1");
  assert.match(text, /\/Pages \/Count 2 /);
  assert.match(text, /\/MediaBox \[0 0 595\.28 841\.89\]/);
  assert.match(text, /\/MediaBox \[0 0 841\.89 595\.28\]/);
  const xref = Number(text.match(/startxref\n(\d+)/)?.[1]);
  const lines = text.slice(xref).split("\n");
  assert.equal(lines[0], "xref");
  for (let i = 1; i < 9; i++) assert.ok(text.startsWith(i + " 0 obj", Number(lines[2 + i].slice(0, 10))));
  assert.throws(() => reportPDF([]));
  assert.throws(() => reportPDF([{ ...page, bytes: new Uint8Array() }]));
});

import { visualDefaults } from "../src/report-batch.ts";
test("layout defaults never include private report text, filters, selected names or IDs", () => {
  const opt = visualDefaults({
    header: "subject",
    footer: "private",
    plots: false,
    plotNames: ["T cell subset"],
    ids: ["s1"],
    perRow: -1,
    level: "file",
  });
  assert.equal(opt.header, "");
  assert.equal(opt.footer, "CytoGlint");
  assert.equal(opt.plotNames, null);
  assert.equal(opt.perRow, 2);
  assert.equal(opt.plots, false);
  assert.equal(opt.level, "sample");
  assert.ok(!Object.hasOwn(opt, "ids"));
});
test("file and group page breaks keep interleaved specimens together", () => {
  const m = reportMembers(workspace(), true);
  for (const level of ["group", "file"] as const) {
    const [u] = reportUnits(level, [m[0], m[2], m[1]]);
    assert.deepEqual(
      u.members.map((v) => v.sample.id),
      ["s0", "s1", "s2"],
    );
  }
});

test("project reports include each real scope and merge only selected layouts at the requested level", () => {
  const units = projectUnits(reportMembers(workspace(), true));
  const keys = (rows: typeof units) => rows.map(u => u.project!.key);
  assert.deepEqual(keys(units), ["@file", "a", "s0", "s1", "b", "s2", "c", "s3", "s4"]);
  assert.deepEqual(projectUnits([]), []);
  const rows = units.filter(u => u.project!.key !== "s1");
  const batch = (merge: typeof defaultReportOptions.merge) =>
    planReports(rows, { ...defaultReportOptions, level: "file", merge }, "2026");
  assert.deepEqual(batch("sample").map(d => keys(d.units)), keys(rows).map(k => [k]));
  assert.deepEqual(batch("specimen").map(d => keys(d.units)), [
    ["@file"], ["a","s0"], ["b","s2"], ["c","s3"], ["s4"],
  ]);
  assert.deepEqual(batch("group").map(d => keys(d.units)), [
    ["@file"], ["a","s0","b","s2"], ["c","s3"], ["s4"],
  ]);
  assert.deepEqual(batch("file").map(d => keys(d.units)), [keys(rows)]);
  const names = batch("sample").map(d => d.filename.toLowerCase());
  assert.equal(new Set(names).size, rows.length);
  assert.ok(names.every(n => !n.includes("/") && !n.includes(":")));
  assert.ok(names[2].endsWith("_a_2026.pdf"));
});
test("group merge keeps groupless specimens separate from each other and unassigned tubes", () => {
  const w = workspace();
  for (const node of w.experiment_hierarchy!.nodes) node.parent_id = null;
  const units = projectUnits(reportMembers(w,false));
  const plan = planReports(units, { ...defaultReportOptions, merge:"group" }, "2026");
  assert.deepEqual(plan.map(d => d.units.map(u => u.project!.key)), [
    ["@file"], ["a","s0","s1"], ["b","s2"], ["c","s3"], ["s4"],
  ]);
});

import { singleReportName } from "../src/report-batch.ts";
import { missingAutoSource } from "../src/single-report.ts";
import { autoRules } from "../src/scope-layout.ts";
test("direct report PDF filenames omit path components, bidi controls and oversized UTF-8 stems",()=>{
  const date = new Date(2026,1,2,9,8,7);
  assert.equal(singleReportName(" .. ",date),"Report_20260202_090807.pdf");
  const name = singleReportName("../A:B\\C\u202e"+ "样本".repeat(60),date);
  assert.doesNotMatch(name,/[\\/:*\u202e]/);
  assert.ok(Buffer.byteLength(name)<=125);
  assert.match(name,/_20260202_090807\.pdf$/);
});
test("automatic single sample export checks requested sources even if the captured image was skipped",()=>{
  const w=workspace(), s=w.samples[0];
  const p={id:"p0",name:"Test",visible:true,kind:"scatter",population_gate_id:null} as PlotState;
  s.plots=[p];
  const v={id:p.id,sample_id:s.id,data:{}} as PlotView;
  w.plot_views=[v];
  const keys=[JSON.stringify([s.id,p.id])];
  assert.equal(missingAutoSource(w,s,autoRules,keys),false);
  assert.equal(missingAutoSource(w,s,autoRules,[]),true);
  assert.equal(missingAutoSource(w,s,{...autoRules,plots:false},[]),false);
  assert.equal(missingAutoSource(w,s,{...autoRules,selection:{plotNames:["Other"]}},[]),false);
  assert.equal(missingAutoSource(w,s,{...autoRules,selection:{plots:['["s0","missing"]']}},keys),true);
  assert.equal(missingAutoSource(w,s,{...autoRules,matrix:true},keys),true);
  assert.equal(missingAutoSource(w,s,{...autoRules,gains:true},keys),true);
  w.plot_views=[v,v];
  assert.equal(missingAutoSource(w,s,autoRules,keys),true);
});

test("Batch chooser distinguishes same-named samples and specimens without renaming reports", () => {
  const members = reportMembers(workspace(), false);
  const sample = reportUnits("sample", members);
  const labels = reportListLabels(sample, "sample", false);
  assert.deepEqual([...labels.values()], ["A · s0", "a · s1", "A · s2", "a · s3", "A · s4"]);
  assert.equal(sample[0].name, "A");
  const specimen = reportUnits("specimen", members);
  assert.deepEqual([...reportListLabels(specimen, "specimen", false).values()],
    ["rep../α · a", "rep../α · b", "rep../α · c", "A"]);
  const project = projectUnits(members);
  const names = reportListLabels(project, "file", true);
  assert.equal(names.get(sample[0].id), "A · 样本 · s0");
  assert.equal(names.get(specimen[1].id), "rep../α · 标本 · b");
  assert.equal(names.size,project.length);
});

test("Batch chooser keeps specimen IDs separate, labels homonyms and groups project reports only once",()=>{
  const members=reportMembers(workspace(),false);
  const rows=reportUnits("sample",[members[0],members[2],members[1],members[3],members[4]]);
  const grouped=reportBranches(rows,"sample");
  assert.deepEqual(grouped.map(b=>b.rows.map(r=>r.members[0].sample.id)),
    [["s0","s1"],["s2"],["s3"],["s4"]]);
  assert.deepEqual(grouped.map(b=>b.label),
    ["rep../α / rep../α · a","rep../α / rep../α · b","rep../α / rep../α / rep../α",undefined]);
  assert.deepEqual(reportBranches(reportUnits("specimen",members),"specimen").map(b=>b.rows.length),[1,1,1,1]);
  const saved=reportBranches(projectUnits(members),"sample");
  assert.deepEqual(saved.map(b=>b.rows.map(u=>u.project?.key)),
    [["@file"],["a","s0","s1"],["b","s2"],["c","s3"],["s4"]]);
  assert.deepEqual(reportBranches([],"sample"),[]);
});

test("PDF basename planning uses the destination's Unicode and reserved-device rules",()=>{
  const w=workspace();
  const names=["Tube","Ｔｕｂｅ","Straße","STRASSE","ＣＯＮ.fcs"];
  w.samples.forEach((r,i)=>{r.name=names[i]});
  const units=reportUnits("sample",reportMembers(w,false));
  const options={...defaultReportOptions,prefix:false};
  const labels=reportListLabels(units,"sample",false);
  assert.deepEqual([...labels.values()],["Tube · s0","Ｔｕｂｅ · s1","Straße · s2","STRASSE · s3","ＣＯＮ.fcs"]);
  const output=planReports(units,options,"20260202_090807").map(f=>f.filename);
  assert.deepEqual(output,["Tube_20260202_090807.pdf","Ｔｕｂｅ_20260202_090807_2.pdf",
    "Straße_20260202_090807.pdf","STRASSE_20260202_090807_2.pdf","_ＣＯＮ.fcs_20260202_090807.pdf"]);
  assert.equal(new Set(output.map(n=>n.normalize("NFKC").toUpperCase())).size,output.length);
  assert.match(singleReportName("．．／F：B"),/^_F_B_/);
  assert.match(singleReportName("ILC2⁺"),/^ILC2⁺_/);
  assert.ok(Buffer.byteLength(singleReportName("NUL."+"a".repeat(250)))<=125);
  assert.deepEqual(w.samples.map(r=>r.name),names);
});

test("Pre-numbered original well files keep distinct memberships when compatibility names overlap",()=>{
  const files=["A","Ａ","A_2","a"].map((n,i)=>({filename:n+".pdf",wells:[i]}));
  const fixed=distinctReportFiles(files);
  assert.deepEqual(fixed.map(f=>f.filename),["A.pdf","Ａ_2.pdf","A_2_2.pdf","a_3.pdf"]);
  assert.deepEqual(fixed.map(f=>f.wells),files.map(f=>f.wells));
  assert.equal(files[1].filename,"Ａ.pdf");
});
