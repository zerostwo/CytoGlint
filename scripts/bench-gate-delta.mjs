// node --experimental-strip-types scripts/bench-gate-delta.mjs [engine-directory] [events] [trials] [raw-x-limit]
// Only the worker's dispatch_delta call is timed, including its JSON encoding.
// Uses a deterministic synthetic FCS, never a user workspace or remote server.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ENGINE_VERSION } from "../src/engine-version.ts";
import { syntheticFcs } from "./synthetic-exchange.mjs";

const folder = resolve(process.argv[2] || "public/wasm/" + ENGINE_VERSION);
const events = Number(process.argv[3] || 300000);
const trials = Number(process.argv[4] || 25);
const initialLimit = Number(process.argv[5] || 162000);
const channels = 8, warmup = 3;
assert(Number.isInteger(events) && events >= 4096 && events <= 3000000);
assert(Number.isInteger(trials) && trials > 0);
assert(Number.isInteger(initialLimit) && initialLimit >= warmup * 31 && initialLimit + trials * 31 < 262144);
const stem = resolve(folder, "flow_core");
const core = await import(pathToFileURL(stem + ".js").href);
const wasm = readFileSync(stem + "_bg.wasm");
const module = new WebAssembly.Module(wasm);
core.initSync({ module });
if (core.summarize_channel) {
  const { installChannels } = await import("../server/channel-pool.mjs");
  installChannels(stem, module);
}

function synthetic() {
  const { tags } = syntheticFcs();
  const start = tags.$BEGINDATA;
  const data = Buffer.alloc(start + 4 * channels * events, 32);
  Object.assign(tags, { $TOT: events, $PAR: channels, $ENDDATA: data.length - 1 });
  for (let i = 5; i <= channels; i++) {
    const p = "$P" + i;
    Object.assign(tags, { [p+"N"]: "FL"+(i-2)+"-A", [p+"B"]: 32, [p+"E"]: "0,0", [p+"R"]: 262144 });
  }
  const text = "!" + Object.entries(tags).flat().join("!") + "!";
  assert(text.length + 58 < start);
  const offsets = [58, 57 + text.length, start, data.length - 1, 0, 0];
  data.write("FCS3.1    " + offsets.map(n => String(n).padStart(8)).join("") + text);
  let seed = 187;
  for (let i = start; i < data.length; i += 4) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    data.writeFloatLE(seed >>> 14, i);
  }
  return data;
}

const analyzer = new core.Analyzer();
const bytes = synthetic();
const columnX = row => bytes.readFloatLE(1024 + row * channels * 4);
const times = new Map(), history = createHash("sha256");
function run(label, action, payload, measure) {
  const input = JSON.stringify(payload);
  const start = performance.now();
  const raw = analyzer.dispatch_delta(action, input);
  const ms = performance.now() - start;
  if (measure) {
    if (!times.has(label)) times.set(label, []);
    times.get(label).push(ms);
  }
  const view = JSON.parse(raw);
  // Reuse flags and drawing payloads may differ with caching. Compare the
  // actual gate metadata, all channel summaries, selection and undo history.
  history.update(JSON.stringify([view.gates, view.statistics, view.active_plot_id,
    view.selected_gate, view.edit_history, view.count]));
  return view;
}

const tx = v => Math.asinh(v/150);
const rect = limit => ({type:"rectangle",x_min:0,x_max:tx(limit+.5),y_min:0,y_max:tx(262144)});
const { active_id: sample_id, active_plot_id: plot_id, settings } =
  JSON.parse(analyzer.import_fcs("synthetic.fcs", bytes));
assert.deepEqual(settings.x_transform,{type:"asinh",cofactor:150});
const id = run("", "add_gate", {plot_id,name:"Parent",shape:rect(120000)}).gates[0].id;
const child = run("", "create_plot", {
  kind:"scatter",name:"Child",population_gate_id:id,settings:{...settings,x:2,y:3,max_points:2000},
}).active_plot_id;
run("", "activate_plot", {plot_id});

for (let i = -warmup; i < trials; i++) {
  const measure = i >= 0;
  const limit = initialLimit + i * 31;
  const shape = rect(limit);
  const preview = run("preview", "preview_gate", {id,shape}, measure);
  const accepted = run("commitPreview", "set_gate", {id,shape}, measure);
  assert.deepEqual(preview.statistics, accepted.statistics);
  assert.deepEqual(preview.gates, accepted.gates);
  const renamed = run("rename", "set_gate", {id,name:"Parent "+i}, measure);
  assert.deepEqual(renamed.statistics, accepted.statistics);
  const moved = run("move", "set_gate", {id,shape:rect(limit+19)}, measure);
  const query = run("statistics", "population_statistics", {sample_id,gate_id:id}, measure);
  assert.deepEqual(query.statistics, moved.statistics);
  let count = 0;
  for (let j=0;j<events;j++) if (columnX(j)<=limit+19) count++;
  assert.equal(query.count,count);
  assert.equal(moved.gates[0].count,count);
  assert(moved.statistics.every(s=>s.count===count));
  run("activateChild", "activate_plot", {plot_id:child}, measure);
  run("activateParent", "activate_plot", {plot_id}, measure);
}

// Independently check every final membership bit against the original FCS.
// The 80k chunk size is a query limit, not a sample of the population.
const lastLimit = initialLimit + (trials - 1) * 31 + 19;
for (let start = 0; start < events; start += 80000) {
  const indices = Array.from({length:Math.min(80000, events-start)}, (_,i)=>start+i);
  const query = JSON.stringify({sample_id,gate_ids:[id],indices});
  const mask = JSON.parse(analyzer.dispatch_delta("gate_display_masks",query)).masks[id];
  assert.equal(mask.length, Math.ceil(indices.length/4));
  for (const [i, row] of indices.entries()) {
    const bit = (Number.parseInt(mask[i>>2],16) >> (i % 4)) & 1;
    assert.equal(bit, Number(columnX(row)<=lastLimit));
  }
}

const timings = {};
for (const [k, ms] of times) {
  ms.sort((a,b)=>a-b);
  const percentile=p=>Number(ms[Math.ceil(ms.length*p)-1].toFixed(3));
  timings[k] = {p50:percentile(.5),p95:percentile(.95)};
}
console.log(JSON.stringify({wasm:createHash("sha256").update(wasm).digest("hex").slice(0,12),
  events,channels,warmup,trials,initialLimit,serverChannels:!!core.summarize_channel,
  semanticDigest:history.digest("hex"),milliseconds:timings},null,2));
analyzer.free();
