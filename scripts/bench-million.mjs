// node scripts/bench-million.mjs <engine-folder> [events-per-sample] [trials]
// Local worker protocol only. Use the same script for each pair of builds.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { restorePlotTransfer } from "../src/plot-transfer.ts";
import { plotUpdates } from "../src/plot-updates.ts";

const folder = process.argv[2];
assert(folder, "Pass a browser or server engine folder");
const events = Number(process.argv[3] ?? 1_000_000);
const trials = Number(process.argv[4] ?? 6);
assert(Number.isInteger(events) && events >= 4096 && events <= 2_000_000);
assert(Number.isInteger(trials) && trials > 0 && trials <= 100);
const stem = resolve(folder, "flow_core");
const core = await import(pathToFileURL(stem + ".js"));
const bytes = readFileSync(stem + "_bg.wasm");
const module = new WebAssembly.Module(bytes);
const { memory } = core.initSync({ module });
if (core.summarize_channel) {
  const { installChannels } = await import("../server/channel-pool.mjs");
  installChannels(stem, module);
}

const analyzer = new core.Analyzer();
const complete = plotUpdates();
const results = new Map();
const hash = createHash("sha256");
const shape = { type: "rectangle", x_min: 0, x_max: 33500, y_min: 0, y_max: 32000 };
let measured = false;
function request(label, command, payload = {}) {
  const input = JSON.stringify(payload);
  const start = performance.now();
  analyzer.begin_plot_transfer();
  const result = JSON.parse(analyzer.dispatch_delta(command, input));
  const data = analyzer.take_plot_transfer();
  if (data.length) restorePlotTransfer(result, data);
  if (result.plot_views) complete(result, command !== "preview_gate");
  const elapsed = performance.now() - start;
  if (measured) {
    if (!results.has(label)) results.set(label, []);
    results.get(label).push({ elapsed, bytes: data.byteLength });
  } else {
    // Compare complete reconstructed views including points and history.
    hash.update(JSON.stringify(result));
  }
  return result;
}

function prepare(i) {
  let view = request("open", "demo", { events });
  assert.equal(view.samples.at(-1).events, events);
  const id = view.active_id;
  for (const [x, y] of [[0, 2], [1, 3], [2, 4], [3, 4], [2, 3]]) {
    view = request("plot", "create_plot", {
      kind: "scatter", axis_initialization: "explicit",
      settings: { ...view.settings, x, y, x_transform: {type:"linear"}, y_transform: {type:"linear"} },
    });
  }
  const plot_id = view.active_plot_id;
  const gate = request("gate", "add_gate", { name: "Gate " + i, plot_id, shape });
  return { id, plot_id, gate: gate.gates[0].id };
}

try {
  const samples = [prepare(0), prepare(1)];
  for (let trial = -1; trial < trials; trial++) {
    measured = trial >= 0;
    for (const [index, sample] of samples.entries()) {
      const { id, plot_id, gate } = sample;
      request("switchAfterUndo", "select_sample", { id });
      request("warmSwitch", "select_sample", {id: samples[1 - index].id});
      const accepted = request("warmSwitch", "select_sample", { id });
      const move = { id: gate, shape: { ...shape, x_max: 24000 + 100 * trial + 20 * index } };
      const preview = request("previewGate", "preview_gate", move);
      const committed = request("commitGate", "set_gate", move);
      assert.deepEqual(committed.statistics, preview.statistics);
      assert.deepEqual(committed.gates, preview.gates);
      request("moveGate", "set_gate", { id: gate, shape });
      const input = { plot_id, source: 2, target: 3, percent: 12.5 + trial + index };
      request("resolve", "resolve_quick_compensation", input);
      const draft = request("previewComp", "preview_quick_workspace", input).workspace;
      const applied = request("commitComp", "quick_compensate", input);
      assert.deepEqual(applied.gates, draft.gates);
      assert.deepEqual(applied.statistics, draft.statistics);
      assert.deepEqual(applied.plot_views.filter(v => v.sample_id === id), draft.plot_views);
      const undo = request("undo", "undo_compensation");
      assert.deepEqual(undo.gates, accepted.gates);
      assert.deepEqual(undo.statistics, accepted.statistics);
    }
  }
  const metrics = {};
  for (const [name, rows] of results) {
    rows.sort((a, b) => a.elapsed - b.elapsed);
    const quantile = p => +rows[Math.ceil(rows.length * p) - 1].elapsed.toFixed(3);
    metrics[name] = { n: rows.length, p50: quantile(.5), p95: quantile(.95),
      maxPlotBytes: Math.max(...rows.map(r => r.bytes)) };
  }
  console.log(JSON.stringify({
    engine: createHash("sha256").update(bytes).digest("hex").slice(0, 12),
    events, trials, warmupDigest: hash.digest("hex"),
    wasmMiB: memory.buffer.byteLength / 1048576, metrics,
  }, null, 2));
} finally {
  analyzer.free();
}
