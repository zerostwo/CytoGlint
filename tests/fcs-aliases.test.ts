import { test } from "node:test";
import assert from "node:assert/strict";
import type { Channel, Sample, Workspace } from "../src/types";
import { applyAliases, planAliases } from "../src/channel-aliases.ts";
import { fcsAliasParts } from "../src/fcs-aliases.ts";

const channel = (name: string, label = ""): Channel => ({ name, label, range: 65536 });
function specimen() {
  const channels = [
    channel("FSC-A"),
    channel("FL1-A", "FITC"),
    channel("FL1-H", "Height"),
    channel("Time"),
  ];
  const sample = {
    id: "demo",
    name: "demo.fcs",
    events: 2,
    channels,
    original_channels: structuredClone(channels),
    source_original_channels: [channels[3], channels[2], channels[1], channels[0]],
  } as Sample;
  const w = { samples: [sample] } as Workspace;
  const edit = (alias: string) =>
    applyAliases(w, new Map(), planAliases(w, new Map(), sample.id, new Map([[1, alias]])));
  return { sample, edit };
}

// Mimic the exact shape returned by write_configured(aliases=true), including
// already-swapped N/S fields. The event bytes include an embedded delimiter.
function engineFile(channels: Channel[], legacy = false, custom: Record<string, string> = {}) {
  const tags = new Map<string, string>(
    Object.entries({
      $MODE: "L",
      $BYTEORD: "1,2,3,4",
      $DATATYPE: "F",
      $NEXTDATA: "0",
      $BEGINSTEXT: "0",
      $ENDSTEXT: "0",
      $BEGINANALYSIS: "0",
      $ENDANALYSIS: "0",
      $BEGINDATA: "0".repeat(20),
      $ENDDATA: "0".repeat(20),
      $PAR: String(channels.length),
      $TOT: "2",
      $COM: "custom|text|",
      $CYT: "Synthetic",
    }),
  );
  channels.forEach((c, i) => {
    const name = c.label.trim() || c.name;
    const p = "$P" + (i + 1);
    tags.set(p + "N", name);
    if (c.label) tags.set(p + "S", name === c.name ? c.label : c.name);
    tags.set(p + "B", "32");
    tags.set(p + "E", "0,0");
    tags.set(p + "R", "65536");
  });
  for (const [k, v] of Object.entries(custom)) tags.set(k, v);
  const text = () =>
    Buffer.from(
      "|" +
        [...tags]
          .flat()
          .map((s) => s.replaceAll("|", "||"))
          .join("|") +
        "|",
    );
  const body = Buffer.alloc(channels.length * 8, 124);
  const begin = 58 + text().length,
    end = begin + body.length - 1;
  tags.set("$BEGINDATA", String(begin).padStart(20, "0"));
  tags.set("$ENDDATA", String(end).padStart(20, "0"));
  return Buffer.concat([
    Buffer.from(
      (legacy ? "FCS3.0" : "FCS3.1") +
        "    " +
        [58, begin - 1, begin, end, 0, 0].map((n) => String(n).padStart(8)).join(""),
    ),
    text(),
    body,
  ]);
}

test("engine DATA reused; full-name mapping survives raw reordering, label swaps and multi-byte working labels", () => {
  const { sample, edit } = specimen();
  for (const raw of [true, false]) {
    const original = engineFile(raw ? sample.source_original_channels! : sample.channels);
    const baseline = Buffer.from(original);
    for (const alias of ["CD3 荧光", "CD3|green", "|CD3"]) {
      const [header, data] = fcsAliasParts(original, sample, edit(alias), raw, 2, "fcs31");
      assert.equal(data.buffer, original.buffer);
      assert.deepEqual(Array.from(data), Array.from(original.subarray(-32)));
      const head = Buffer.from(header).toString("utf8");
      const sep = head[58],
        p = raw ? "$P3" : "$P2";
      assert.ok(head.includes(sep + p + "N" + sep + alias.replaceAll(sep, sep + sep) + sep));
      assert.ok(head.includes(sep + p + "S" + sep + "FL1-A" + sep));
      assert.ok(head.includes("$COM" + sep + "custom|text|".replaceAll(sep, sep + sep) + sep));
      assert.ok(head.includes((raw ? "$P2N" : "$P3N") + sep + "Height" + sep));
      assert.equal(Number(head.slice(18, 26)), header.length - 1);
      assert.equal(Number(head.slice(26, 34)), header.length);
      assert.equal(Number(head.slice(34, 42)), header.length + data.length - 1);
      for (const [key, n] of [
        ["$BEGINDATA", header.length],
        ["$ENDDATA", header.length + data.length - 1],
      ] as const)
        assert.ok(head.includes(key + sep + String(n).padStart(20, "0") + sep));
    }
    assert.deepEqual(original, baseline);
    assert.strictEqual(fcsAliasParts(original, sample, new Map(), raw, 2, "fcs31")[0], original);
  }
});

test("FCS 3.0 requires ASCII; linked metadata is rejected even for unlabeled detectors", () => {
  const { sample, edit } = specimen();
  sample.channels[1].label = "";
  sample.channels[2].label = "";
  const old = engineFile(sample.channels, true);
  assert.throws(() => fcsAliasParts(old, sample, edit("荧光"), false, 2, "fcs30"), /3.1/);
  assert.equal(fcsAliasParts(old, sample, edit("CD4"), false, 2, "fcs30").length, 2);
  for (const tag of [
    "$SPILL",
    "#spillover",
    "CoMp",
    "DFC_SETUP",
    "$SpectralMatrix",
    "unmixingMatrix",
    "#ncreference1",
    "NcChannel2",
    "#NCSpill1",
    "$ncFluoro2",
  ]) {
    const file = engineFile(sample.channels, false, { [tag]: "test" });
    assert.throws(() => fcsAliasParts(file, sample, edit("CD4"), false, 2, "fcs31"), /channel-linked/, tag);
  }
});

test("reject stale channels, wrong layer, bad offsets, population changes and mismatched keyword identities", () => {
  const { sample, edit } = specimen();
  const state = edit("CD3"),
    out = engineFile(sample.channels);
  const write = (b: Uint8Array, raw = false, n = 2) => fcsAliasParts(b, sample, state, raw, n, "fcs31");
  const wrong: Record<string, string>[] = [
    { $P2S: "missing" },
    { $P2N: "other" },
    { $p2n: "FITC" },
    { $P3B: "64" },
    { $TOT: "1" },
    { $NEXTDATA: "2" },
  ];
  for (const pair of wrong) assert.throws(() => write(engineFile(sample.channels, false, pair)));
  assert.throws(() => write(out, true));
  assert.throws(() => write(out, false, 1));
  assert.throws(() => write(out.subarray(0, -1)));
  for (const offset of [0, 10, 18, 26, 34, 42, 50, 58]) {
    const copy = Buffer.from(out);
    copy[offset] = 48 + 8;
    assert.throws(() => write(copy));
  }
  sample.events++;
  assert.throws(() => write(out));
});

test("a raw stain matching a working alias, ambiguous names or a nonmatching pulse cannot be substituted", () => {
  const { sample, edit } = specimen();
  sample.source_original_channels = structuredClone(sample.source_original_channels!);
  const raw = sample.source_original_channels;
  const write = () => fcsAliasParts(engineFile(raw), sample, edit("CD4"), true, 2, "fcs31");
  raw[1].label = "cd4";
  assert.throws(write, /ambiguous/);
  raw[1].label = "";
  raw[1].name = "fl1-A";
  assert.throws(write, /ambiguous/);
  raw[1].name = "FL1-H";
  raw[2].name = "FL1-W";
  assert.throws(write, /Cannot verify/);
});
