import test from "node:test";
import assert from "node:assert/strict";
import { planWorkspaceMerge } from "../src/workspace-merge.ts";
import { mergeFcs, readMergeInfo } from "../src/fcs-merge.ts";
import type { EventSelection } from "../src/event-export";
import type { SampleDetail } from "../src/sample-details";
import type { Workspace } from "../src/types";

const en = (s: string) => s;
const ids = ["late", "early"];
const details = (id: string): SampleDetail => ({
  sample_id: id,
  keywords: {
    $FIL: "instrument-label.fcs",
    $MODE: "L",
    $DATATYPE: "F",
    $BYTEORD: "1,2,3,4",
    $CYT: "Synthetic",
    $CYTSN: "SN1",
    OPTICAL_CONFIGURATION: "405/488 v1",
    ABSOLUTE_COUNT_MODE: "on",
    $DATE: id === "late" ? "01-JAN-2027" : "31-DEC-2026",
    $BTIM: "09:10:00",
    $TIMESTEP: "0.01",
    $VOL: "25",
    $SRC: "Acquisition source",
    $SMNO: "Acquisition sample",
    $TOT: "2",
    $PAR: "2",
    $P1N: "A",
    $P1S: "Signal",
    $P1B: "32",
    $P1R: "65536",
    $P1E: "0,0",
    $P1V: "120",
    $P2N: "Time",
    $P2B: "32",
    $P2R: "65536",
    $P2E: "0,0",
    $P2G: "1",
  },
});
function bytes(id: string, patch: Record<string, string> = {}) {
  const tags = { ...details(id).keywords, ...patch };
  const text = Buffer.from("|" + Object.entries(tags).flat().join("|") + "|");
  const start = text.length + 58;
  const header = Buffer.from(
    "FCS3.1    " + [58, start - 1, start, start + 15, 0, 0].map((n) => String(n).padStart(8)).join(""),
  );
  const data = Buffer.alloc(16);
  [id === "late" ? 12 : 2, 3, -2.25, 7].forEach((v, i) => data.writeFloatLE(v, i * 4));
  return Buffer.concat([header, text, data]);
}
function setup() {
  const w = {
    samples: ids.map((id) => ({
      id,
      name: id === "late" ? "Late.fcs" : "早期",
      sourceName: id === "early" ? "Early.fcs" : undefined,
      display_name: id === "late" ? "Later" : undefined,
      events: 2,
      channels: [{ name: "Unrelated", range: 1, label: "" }],
      post_gain: [10],
      original_channels: [
        { name: "A", range: 65536, label: "Signal" },
        { name: "Time", range: 65536, label: "" },
      ],
    })),
    experiment_hierarchy: {
      name: "Test",
      nodes: ids.map((id) => ({ id, kind: "specimen", name: "Set " + id, sample_ids: [id] })),
    },
  } as unknown as Workspace;
  const records = ids.map(details);
  const requests: EventSelection[] = [],
    progress: number[][] = [];
  const abort = new AbortController();
  const io: Parameters<typeof planWorkspaceMerge>[3] = {
    details: async (selection) => {
      assert.deepEqual(selection, ids);
      return [...records].reverse();
    },
    signal: abort.signal,
    progress: (i, n) => progress.push([i, n]),
    read: async (query) => {
      requests.push(query);
      return bytes(query.sample_id);
    },
  };
  const run = () => planWorkspaceMerge(w, ids, en, io);
  return { w, records, requests, progress, abort, io, run };
}
test("workspace requests only raw all-event FCS31 and preserves source identity after sorting", async () => {
  const { run, w, records, requests, progress } = setup();
  const before = structuredClone({ w, records });
  const plan = await run();
  assert.deepEqual(
    requests,
    ids.map((sample_id) => ({
      sample_id,
      gate_id: null,
      expected_count: 2,
      raw: true,
      format: "fcs31",
      range: "default",
      aliases: false,
      include_keywords: false,
      include_note: false,
    })),
  );
  assert.deepEqual(progress, [
    [1, 2],
    [2, 2],
  ]);
  assert.deepEqual(
    plan.parts.map((p) => p.sampleId),
    ["early", "late"],
  );
  const { file, info } = await mergeFcs(plan, "Output.fcs");
  assert.deepEqual(await readMergeInfo(file), info);
  assert.deepEqual(
    info.inputs.map((i) => [i.file, i.sample, i.specimen, i.start, i.end]),
    [
      ["Early.fcs", "早期", "Set early", 1, 2],
      ["Late.fcs", "Later", "Set late", 3, 4],
    ],
  );
  const v = new DataView(await file.arrayBuffer());
  assert.deepEqual(
    Array.from({ length: 8 }, (_, i) => v.getFloat32(v.byteLength - 32 + 4 * i, true)),
    [2, 3, -2.25, 7, 12, 3007, -2.25, 3011],
  );
  assert.deepEqual({ w, records }, before);
});
test("validate original acquisition settings before normalized storage fields can erase differences", async () => {
  for (const [key, value] of [
    ["$CYT", "Unknown"],
    ["$CYTSN", "SN2"],
    ["OPTICAL_CONFIGURATION", "—"],
    ["ABSOLUTE_COUNT_MODE", "off"],
    ["$VOL", undefined],
    ["$TIMESTEP", "1"],
    ["$P2G", "10"],
    ["$P2E", "2,2"],
    ["$P2R", "16384"],
    ["$P1E", undefined],
    ["$P1E", "0.0,0"],
    ["$P1B", "16"],
    ["$P1V", "145"],
    ["$P1DATATYPE", "F"],
    ["$P1N", "B"],
    ["$P1S", "changed"],
    ["$P1R", "65536.0"],
    ["$BYTEORD", "4,3,2,1"],
    ["$DATATYPE", "I"],
    ["$BEGINANALYSIS", "2"],
    ["$TOT", "3"],
    ["$PAR", "4"],
    ["$DATE", "01-JAN-2027"],
    ["$cyt", "Synthetic"],
  ] as const) {
    const { records, run, requests } = setup();
    if (value === undefined) delete records[1].keywords[key];
    else records[1].keywords[key] = value;
    await assert.rejects(run(), key);
    assert.equal(requests.length, 0, key);
  }
});
test("repeated filenames and labels remain linked by sample ID, without a fabricated specimen", async () => {
  const { w, records, run } = setup();
  delete w.experiment_hierarchy;
  for (const s of w.samples) {
    s.name = "Duplicate";
    s.sourceName = "Same.fcs";
    delete s.display_name;
  }
  for (const record of records) record.merge_sources = [];
  const plan = await run();
  assert.deepEqual(
    plan.parts.map((p) => [p.sampleId, p.file.name, p.origin?.specimen]),
    [
      ["early", "Same.fcs", "Acquisition source"],
      ["late", "Same.fcs", "Acquisition source"],
    ],
  );
});
test("a valid original integer schema may produce a raw float32 plan", async () => {
  const { records, run } = setup();
  for (const { keywords } of records) Object.assign(keywords, { $DATATYPE: "I", $P1B: "16", $P2B: "16" });
  const plan = await run();
  assert.ok(plan.parts.every((p) => p.type === "F" && p.row === 8));
});
test("mismatched records, previous merges, stale exports and name ambiguity never produce a plan", async () => {
  for (const mutate of [
    ({ records }) => {
      records[1].sample_id = "unknown";
    },
    ({ records }) => {
      records[1].sample_id = records[0].sample_id;
    },
    ({ records }) => {
      records[0].merge_sources = [
        { sample_name: "A", file: "A.fcs", events: 2, date: "", time: "", start: 1, end: 2 },
      ];
    },
    ({ records }) => {
      for (let i = 0; i < 2048; i++) records[0].keywords["Tag" + i] = "x";
    },
    ({ w }) => {
      w.samples[0].sourceName = "/private/raw.fcs";
    },
    ({ w }) => {
      w.samples[0].display_name = "x".repeat(181);
    },
    ({ w }) => {
      w.experiment_hierarchy!.nodes[0].sample_ids.push("early");
    },
    ({ w }) => {
      w.samples[0].original_channels[0].range = 32;
    },
    ({ io }) => {
      io.read = async (q) => bytes(q.sample_id === "early" ? "late" : "early");
    },
    ({ io }) => {
      io.read = async (q) => bytes(q.sample_id, { $P2R: "8192" });
    },
    ({ io }) => {
      io.read = async (q) => bytes(q.sample_id, { $FIL: "other.fcs" });
    },
    ({ io }) => {
      io.read = async (q) => bytes(q.sample_id, { FLOWFORGE_MERGE_INFO: "invalid" });
    },
    ({ io }) => {
      io.read = async (q) => bytes(q.sample_id, { $DATATYPE: "I" });
    },
  ] as Array<(caseData: ReturnType<typeof setup>) => void>) {
    const data = setup();
    mutate(data);
    await assert.rejects(data.run());
  }
});
test("selection, sample count, event and value limits are checked before metadata IO", async () => {
  const { w, io, run } = setup();
  let calls = 0;
  io.details = async () => {
    calls++;
    return [];
  };
  for (const selected of [
    [],
    ["early"],
    ["early", "early"],
    ["early", "lost"],
    Array.from({ length: 4097 }, (_, i) => String(i)),
  ])
    await assert.rejects(planWorkspaceMerge(w, selected, en, io));
  for (const s of w.samples) s.events = 5_000_000;
  await assert.rejects(run(), /10 million/);
  for (const s of w.samples) {
    s.events--;
    s.original_channels = Array(11).fill(s.original_channels[0]);
  }
  await assert.rejects(run(), /100 million/);
  assert.equal(calls, 0);
});
test("cancellation stops at IO boundaries without reading further event buffers", async () => {
  const { abort, run, io } = setup();
  let count = 0;
  io.read = async (q) => {
    count++;
    abort.abort();
    return bytes(q.sample_id);
  };
  await assert.rejects(run(), { name: "AbortError" });
  assert.equal(count, 1);
  await assert.rejects(run(), { name: "AbortError" });
  assert.equal(count, 1);
});
