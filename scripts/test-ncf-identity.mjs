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

test("a whole NCF retains each SD, gate, matrix, specimen and active row on reopen", () => {
  const a=new Analyzer(), b=new Analyzer();
  try {
    for (const id of ["4","9","7"]) {
      const src=syntheticFcs({FLOWFORGE_NCF_SD:id,FLOWFORGE_NCF_SC:"8"});
      const plot="ncf-"+id+"-p1";
      const spec={sd:id,sc:"8",plate:"Test",well:"A"+id,events:4,channels:src.names,
        compensation:{method:"compensation",channels:[2,3],matrix:[[1,id==="9"?0.1:0],[0,1]]},
        plots:[{id:plot,kind:"scatter",name:"Synthetic",ranges:{},
          settings:{x:0,y:1,x_transform:{type:"linear"},y_transform:{type:"linear"},max_points:100}}],
        gates:[{id:"ncf-"+id+"-g1",name:"G1",owner:plot,
          shape:{type:"rectangle",x_min:0,x_max:200,y_min:0,y_max:200}}]};
      a.stage_ncf("Repeat",src.bytes,JSON.stringify({id,sc:"8",events:4,spec}));
    }
    const view=JSON.parse(a.finish_ncf(JSON.stringify({paths:[["A"],["B"],["A"]]}),1));
    const ids=view.samples.map(s=>s.id);
    assert.equal(new Set(ids).size,3);
    assert.equal(view.active_id,ids[1]);
    assert.deepEqual(view.experiment_hierarchy.nodes.map(n=>n.sample_ids),[[ids[0],ids[2]],[ids[1]]]);
    assert.deepEqual(view.samples.map(s=>s.gates[0].id),["ncf-4-g1","ncf-9-g1","ncf-7-g1"]);
    const project=a.export_project();
    {
      const draft = a.export_draft();
      const end = draft.length - 4;
      const begin = end - new DataView(draft.buffer,draft.byteOffset).getUint32(end,true);
      const head = new TextDecoder().decode(draft.subarray(begin,end));
      const events = draft.slice(0,begin);
      assert.ok(begin > 4 && begin % 4 === 0);
      assert.throws(()=>b.import_project(head));
      // Browsers restore split autosave data. Hosted sessions restore a
      // single framed revision, optionally with fresh acquisition limits.
      let restored;
      if (typeof b.import_revision === "function") {
        const revision = Buffer.concat([draft, Buffer.from("FFREV001")]);
        assert.throws(()=>b.import_revision(draft));
        assert.throws(()=>b.import_revision(revision.subarray(4)));
        restored = b.import_revision(revision);
      } else {
        assert.throws(()=>b.import_draft(head,events.slice(4)));
        restored = b.import_draft(head,events);
      }
      const resume = JSON.parse(restored);
      assert.equal(resume.active_id,view.active_id);
      assert.deepEqual(resume.experiment_hierarchy,view.experiment_hierarchy);
      assert.deepEqual(resume.samples.map(s=>s.gates),view.samples.map(s=>s.gates));
      assert.deepEqual(b.export_raw_events("fcs",false),a.export_raw_events("fcs",false));
      assert.deepEqual(b.export_events("fcs",false),a.export_events("fcs",false));
      assert.equal(a.export_project(),project);
    }
    const reopened=JSON.parse(b.import_project(project));
    assert.deepEqual(reopened.experiment_hierarchy,view.experiment_hierarchy);
    assert.deepEqual(reopened.samples.map(s=>s.gates),view.samples.map(s=>s.gates));
    assert.deepEqual(reopened.samples.map(s=>s.compensation_state.matrix[0][1]),[0,0.1,0]);
    assert.deepEqual(b.export_raw_events("fcs",false),a.export_raw_events("fcs",false));
  } finally { a.free(); b.free(); }
});
