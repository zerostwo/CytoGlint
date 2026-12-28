import test from "node:test";
import assert from "node:assert/strict";
import {
  matchPanel,
  tumorPanel,
  families,
  populationCsv,
  type PopulationReport,
} from "../src/populations.ts";
import type { Sample } from "../src/types";
function match(labels: string[]) {
  return matchPanel(
    {
      hidden_channel_indices: [labels.length - 1],
      unavailable_channels: { [labels.length - 2]: "Unavailable" },
    } as Sample,
    labels.map((label) => ({ label, name: "Detector", range: 262144 })),
  );
}
test("mouse marker names require independent, unique, usable channels", () => {
  const panel = match([
    "CD45",
    "CD3e BV605",
    "CD8α",
    "IFN-γ",
    "NK1.1",
    "F4/80",
    "Ly-6G",
    "CD38",
    "CD45RA",
    "CD11b",
    "CD19",
  ]);
  assert.deepEqual(panel.mapping, {
    CD45: 0,
    CD3: 1,
    CD8: 2,
    IFNg: 3,
    "NK1.1": 4,
    "F4/80": 5,
    Ly6G: 6,
  });
  assert.deepEqual(
    match(["CD4", "CD4", "CD45 CD3", "PE-A", "APC-A"]).mapping,
    {},
  );
  assert.deepEqual(
    match(["FSC-H", "FSC-A", "SSC-A", "Live/Dead", "ignored", "ignored"])
      .mapping,
    { "FSC-A": 1, "SSC-A": 2, dead: 3 },
  );
});
test("family counts omit functional children and unresolved CD11b, CSV preserves signed medians", () => {
  const r = {
    input: { sample_id: "a", channels: { CD3: 0 }, cuts: {} },
    sample_name: "=1+2",
    method: "v1",
    fits: {},
    immune: 100,
    unknown: 25,
    outside: null,
    rows: ["CD3", "CD4", "IFNg", "CD11b", "F4/80", "NK1.1"].map((x, i) => ({
      x,
      name: x,
      id: String(i),
      count: 25,
      denominator: 100,
      median: -1.5,
      classified: [0, 4, 5].includes(i),
    })),
  } as unknown as PopulationReport;
  assert.deepEqual(families(r), { lymphoid: 50, myeloid: 25 });
  const csv = populationCsv([r]);
  assert.match(csv, /"'=1\+2"/);
  assert.match(csv, /"Unknown","CD45\+",25,100,25/);
  assert.match(csv, /,-1\.5,/);
});

test("tumor screen pairs CD45 height and area only for the same detector", () => {
  const channels = ["FSC-H", "FSC-A", "SSC-A", "RL4-H", "RL4-A"].map(
    (name) => ({
      name,
      label: name.startsWith("RL") ? "AF700 CD45" : name,
      range: 262144,
    }),
  );
  const sample = { channels } as Sample;
  assert.deepEqual(tumorPanel(sample, channels), {
    "FSC-H": 0,
    "FSC-A": 1,
    "SSC-A": 2,
    CD45: 3,
  });
  channels[4].name = "RL3-A";
  assert.equal(tumorPanel(sample, channels).CD45, undefined);
  assert.equal(
    tumorPanel({ ...sample, hidden_channel_indices: [3] }, channels).CD45,
    4,
  );
});

import { immuneSettings, immuneInput, checkedScreen } from "../src/immune-batch.ts";
function plateSample(names = ["FSC-A", "SSC-A", "FSC-H", "RL4-H"]) {
  return {
    id: "s1",
    events: 6000,
    channels: names.map((name) => ({
      name,
      label: name === "RL4-H" ? "AF700 CD45" : name,
      range: 1e6,
    })),
  } as Sample;
}
test("immune batch follows detector + stain, never offsets, ambiguity or a hidden channel", () => {
  const source = plateSample();
  const settings = immuneSettings(
    source,
    immuneInput(source, { k: 4.5, floor: 42 }, true),
  );
  const next = plateSample(["RL4-H", "SSC-A", "FSC-H", "FSC-A"]);
  const input = immuneInput(next, settings, true);
  assert.deepEqual(input.channels, {
    "FSC-A": 3,
    "SSC-A": 1,
    "FSC-H": 2,
    CD45: 0,
  });
  assert.equal(input.tumor, 4.5);
  assert.deepEqual(input.cuts, { "FSC-A": 42 });
  assert.throws(() =>
    immuneInput({ ...next, hidden_channel_indices: [0] }, settings, true),
  );
  assert.throws(() =>
    immuneInput(
      { ...next, channels: [...next.channels, next.channels[0]] },
      settings,
      true,
    ),
  );
  next.channels[0].label = "AF700 CD45RA";
  assert.throws(() => immuneInput(next, settings, true));
  assert.throws(() => immuneInput(next, { k: 4 }, true));
  assert.throws(() =>
    immuneInput({ ...source, events: 3999 }, settings, false),
  );
});
test("immune batch rejects stale settings, crossed counts and empty selections", () => {
  const sample = plateSample(),
    input = immuneInput(sample, { k: 4 }, false);
  const target = {
    id: "61",
    well: "C2",
    group: "Arg1",
    name: "Ctrl",
    events: 6000,
  };
  const rows = [5999, 5900, 5700, 100].map((count, i, all) => ({
    id: "g" + i,
    count,
    parent: i ? "g" + (i - 1) : null,
    denominator: i ? all[i - 1] : 6000,
  }));
  const r = {
    input,
    method: "flowforge-tumor-screen-v1",
    total: 6000,
    preview_token: "x",
    rows,
  } as PopulationReport;
  assert.equal(checkedScreen(target, input, r, false), r);
  for (const bad of [
    { total: 5000 },
    { input: { ...input, tumor: 5 } },
    { preview_token: "" },
    { rows: [] },
    { rows: rows.slice().reverse() },
    { rows: rows.map((x, i) => (i === 2 ? { ...x, count: 7000 } : x)) },
  ]) {
    assert.throws(() =>
      checkedScreen(target, input, { ...r, ...bad } as PopulationReport, false),
    );
  }
});
