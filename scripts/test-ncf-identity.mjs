// Run with node scripts/test-ncf-identity.mjs <rebuilt WASM directory>.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { readExchange, syntheticFcs } from "./synthetic-exchange.mjs";

const dir = resolve(process.argv[2] ?? "server/gate-engine");
const { default: init, Analyzer } = await import(pathToFileURL(resolve(dir, "flow_core.js")));
await init({module_or_path: readFileSync(resolve(dir, "flow_core_bg.wasm"))});

for (const embedded of [false, true]) {
  test("NCF identity processing survives reopen, embedded spillover = " + embedded, () => {
    const spill = "2,FL1-A,FL2-A,1,0.25,0,1";
    const src = syntheticFcs({FLOWFORGE_NCF_SD:"1", FLOWFORGE_NCF_SC:"8",
      ...(embedded ? {$SPILLOVER:spill} : {})});
    const spec = {sd:"1", sc:"8", plate:"Test", well:"A1", events:4, channels:src.names,
      compensation:{method:"compensation", channels:[2,3], matrix:[[1,0],[0,1]]},
      plots:[{id:"p1", kind:"scatter", name:"Synthetic", ranges:{},
        settings:{x:0, y:1, x_transform:{type:"linear"}, y_transform:{type:"linear"}, max_points:100}}],
      gates:[]};
    const a = new Analyzer(), b = new Analyzer(), c = new Analyzer();
    try {
      a.import_ncf_review("well", src.bytes, JSON.stringify(spec));
      const raw = a.export_raw_events("fcs", false);
      const current = a.export_events("fcs", false);
      const before = readExchange(current, "FCS3.1");
      const original = readExchange(raw, "FCS3.1");
      assert.deepEqual(before.events, src.events);
      assert.deepEqual(original.events, src.events);
      assert.equal(original.tags.$SPILLOVER, embedded ? spill : undefined);
      assert.equal(original.tags.FLOWFORGE_PROCESSING, undefined);
      b.import_project(a.export_project());
      assert.deepEqual(b.export_raw_events("fcs", false), raw);
      const imported = JSON.parse(c.import_fcs("current.fcs", current)).samples[0];
      const reopened = b.export_events("fcs", false);
      console.log({embedded, current:current.length, reopened:reopened.length,
        reimported:imported.compensated, status:imported.fcs_compensation_import?.status});
      assert.equal(imported.compensated, false);
      assert.equal(imported.fcs_compensation_import.status, "unsupported");
      assert.deepEqual(readExchange(c.export_events("fcs", false), "FCS3.1").events, src.events);
      assert.equal(before.tags.$SPILLOVER, undefined);
      assert.equal(before.tags.FLOWFORGE_PROCESSING, "compensation; source columns immutable");
      assert.deepEqual(reopened, current);
    } finally { a.free(); b.free(); c.free(); }
  });
}
