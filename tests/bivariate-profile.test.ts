import test from "node:test";
import assert from "node:assert/strict";
import { gridProfile, gridToken, rememberGridProject } from "../src/bivariate-profile.ts";
import { saveGridAxes, readGridAxes } from "../src/bivariate-profile-axes.ts";
import { sourceLogicle } from "../src/axis-preview.ts";
import type { Snapshot } from "../src/ncf-data";

const sample = { id: "id-private", name: "sample-private", events: 4200, channels: [
  { name: "channel-private", label: "marker-private", range: 65536 },
  { name: "channel-2", label: "marker-2", range: 65536 },
] };
const samples = [sample];
const axes = sample.channels.map((c, index) => ({ name: c.name, index }));
const gates = [{ name: "gate-private" }];
const model = gridToken("synthetic");
const digest = "d".repeat(64);

test("same file after restart, different events with identical displayed descriptors, and order-sensitive schemas", async () => {
  const open = (text: string) => {
    const session = {};
    rememberGridProject(session, new Blob([text]), samples);
    return gridProfile({ session }, samples, true);
  };
  const a = await open("fixture1");
  assert.equal(a.temporary, false);
  assert.doesNotMatch(a.key, /private|fixture/);
  assert.equal((await open("fixture1")).key, a.key);
  assert.notEqual((await open("fixture2")).key, a.key);
  const session = {};
  rememberGridProject(session, new Blob(["fixture1"]), samples);
  assert.notEqual((await gridProfile({ session }, samples, false)).key, a.key);
  assert((await gridProfile({ session }, [{ ...sample, channels: [...sample.channels].reverse() }], true)).temporary);
  assert((await gridProfile({ session }, [...samples, { ...sample, id: "second" }], true)).temporary);
  assert((await gridProfile({ session, origins: JSON.stringify([["1", "2", digest]]) }, samples, true)).temporary);
});

test("no reliable identity keeps choices in the open session only, including rejected reads", async () => {
  const session = {};
  const open = (owner = session) => gridProfile({ session: owner }, samples, true);
  const a = await open();
  assert(a.temporary);
  a.storage.setItem(a.key, "1");
  assert.equal((await open()).storage.getItem(a.key), "1");
  assert.equal((await open({})).storage.getItem(a.key), null);
  const unreadable = new Blob(["data"]);
  unreadable.slice = () => { throw Error("unavailable"); };
  rememberGridProject(session, unreadable, samples);
  const fresh = await open();
  assert(fresh.temporary);
  assert.equal(fresh.storage.getItem(a.key), null);
  assert((await gridProfile({ session: {}, origins: '["name"]' }, samples, true)).temporary);
});

test("large local projects use bounded chunks, with no whole-file ArrayBuffer", async () => {
  const session = {}, bytes = new Uint8Array(2 * 1024 * 1024 + 7);
  const file = new Blob([bytes]), slice = file.slice.bind(file), sizes: number[] = [];
  file.slice = (start, end) => { const chunk = slice(start, end); sizes.push(chunk.size); return chunk; };
  file.arrayBuffer = () => assert.fail("whole document copied");
  rememberGridProject(session, file, samples);
  assert.equal((await gridProfile({ session }, samples, true)).temporary, false);
  assert.deepEqual(sizes, [1048576, 1048576, 7]);
});

test("NCF file, well, revision, and validated origin lists never fall back to an ambiguous SD", async () => {
  const get = (sd: string, sha = digest) => {
    const snapshot = { sha, library: { key: "demo", sd }, samples: [{ id: "1" }, { id: "2" }] } as unknown as Snapshot;
    return gridProfile({ session: {}, snapshot }, samples, true);
  };
  const a = await get("1");
  assert(!a.temporary);
  assert.notEqual((await get("2")).key, a.key);
  assert.notEqual((await get("1", "e".repeat(64))).key, a.key);
  assert((await get("3")).temporary);
  assert((await get("1", "invalid")).temporary);
  assert((await gridProfile({ session: {}, origins: JSON.stringify([["a","b","?"]]) }, samples, true)).temporary);
  const origins = JSON.stringify([["a", "b", digest]]);
  const live = await gridProfile({ session: {}, origins }, samples, true);
  assert(!live.temporary);
  assert.notEqual((await gridProfile({ session: {}, origins, revision: digest }, samples, true)).key, live.key);
});

test("accept only edited numeric axes and a channel position without exposing labels or draft data", () => {
  const name = axes[1].name;
  const view = { transform: { type: "asinh" as const, cofactor: 321.125 }, range: [-500, 64444] as [number, number] };
  const accepted = { [axes[0].name]: { transform: { type: "linear" as const }, range: null }, [name]: { ...view, metadata: "private", matrix: [0.234] } };
  const saved = JSON.stringify({ axes: saveGridAxes(axes, name, accepted, new Set([name]), model) });
  assert.doesNotMatch(saved, /private|channel|metadata|matrix|linear/);
  const loaded = readGridAxes(saved, axes, gates, model);
  assert.equal(loaded.choice, name);
  assert.deepEqual(loaded.views[name], view);
  assert.deepEqual(Object.keys(loaded.views), [name]);
  assert.deepEqual(Object.keys(readGridAxes(saved, axes, gates, "changed").views), []);
});

test("Bi source parameters survive only with matching values and resolvable population metadata", () => {
  const transform = sourceLogicle(65536, 125);
  const source = { range: 65536, below_zero: 125, automatic_population: { gate_name: gates[0].name } };
  const view = { transform, range: null, logicle_setting: { transform, source } };
  const name = axes[0].name;
  const saved = JSON.stringify({ axes: saveGridAxes(axes, name, { [name]: view }, new Set([name]), model) });
  assert.doesNotMatch(saved, /private|channel|marker|gate_name/);
  assert.deepEqual(readGridAxes(saved, axes, gates, model).views[name], view);
  assert.deepEqual(Object.keys(readGridAxes(saved, axes, [], model).views), []);
  assert.deepEqual(Object.keys(readGridAxes(saved.replace('"below":125','"below":221'), axes, gates, model).views), []);
});

test("malformed, duplicate, invisible and unavailable choices never inject values into the grid", () => {
  const item = { index: 0, transform: { type: "log10" }, range: [1, 10] };
  const hidden = readGridAxes(JSON.stringify({axes:{choice:0,views:[item],model}}), axes.map(a => ({ ...a, visible:false })), gates, model);
  assert.equal(hidden.choice, undefined);
  assert.deepEqual(Object.keys(hidden.views), []);
  for (const views of [
    [null], [item, item], [{ ...item, range: [-1, 10] }], [{ ...item, index: "1" }], [{ ...item, range: [1, 2, 3] }],
    [{ ...item, transform: { type: "bad" } }], [{ ...item, transform: { type: "asinh", cofactor: 0 } }],
  ]) {
    const raw = JSON.stringify({ axes: { choice: 0, views, model } });
    const result = readGridAxes(raw, axes, gates, model);
    assert.deepEqual(Object.keys(result.views), []);
  }
});
