import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { syntheticFcs, readExchange, precisionFcs } from "../scripts/synthetic-exchange.mjs";
import { gainRecord, studioGain } from "../src/studio-gains.ts";

import { ENGINE_VERSION as pin } from "../src/engine-version.ts";
const dir = new URL("../public/wasm/" + pin + "/", import.meta.url);
const { default: init, Analyzer } = await import(new URL("flow_core.js", dir));
await init({module_or_path: readFileSync(new URL("flow_core_bg.wasm", dir))});
const analyze = (src, run) => {
  const a = new Analyzer();
  try {
    const view = JSON.parse(a.import_fcs("synthetic.fcs", src.bytes));
    const dispatch = (action, input) => JSON.parse(a.dispatch(action, JSON.stringify(input)));
    return run(a, view, dispatch);
  } finally { a.free(); }
};
const req = {gate_id:null, expected_count:4, format:"fcs31", range:"default", aliases:false, raw:true};

for (const [format, version] of [["fcs30", "FCS3.0"], ["fcs31", "FCS3.1"]]) {
  const src = syntheticFcs({$P3G:2.25, $P3V:321, $P4V:120}, true, version);
  test(version + " exchange verifies events, parameters, metadata and selected population", () =>
    analyze(src, (a, view, dispatch) => {
      const sample_id = view.active_id, plot_id = view.active_plot_id;
      dispatch("compensate", {channels:[2,3], matrix:[[1,0.25],[0,1]], method:"compensation"});
      const linear = {type:"linear"};
      dispatch("set_plot", {plot_id, settings:{x:0, y:1, x_transform:linear, y_transform:linear, max_points:100}});
      const gated = dispatch("add_gate", {plot_id, name:"G", shape:{type:"range", min:3.5, max:5.5}});
      assert.equal(gated.gates[0].count, 2);
      const before = a.export_project();
      const write = patch => a.export_event_selection(JSON.stringify({...req, sample_id, format, ...patch}));
      for (const gate of [null, gated.gates[0].id]) {
        const input = gate ? src.events.slice(1,3) : src.events;
        const scope = {gate_id:gate, expected_count:input.length};
        for (const [raw, gain] of [[true,false],[false,false],[false,true]]) {
          const patch = gain ? {gains:[1,1,2,1,1]} : {};
          const bytes = write({...scope, raw, ...patch});
          const exported = readExchange(bytes, version);
          const {tags, names, events} = exported;
          const expected = input.map(([x,y,a,b,w]) => [x,y,raw ? a : (a-b/4)*(gain ? 2 : 1),b,w]);
          assert.deepEqual(events, expected);
          assert.deepEqual(names, src.names);
          assert.equal(tags.$P3S, "FITC CD3");
          assert.equal(tags.$P4S, "PE CD4");
          assert.equal(tags.$P3G, gain ? "1" : "2.25");
          assert.equal(tags.$P3R, gain ? "524288" : "262144");
          if (gain) {
            assert.equal(tags.FLOWFORGE_PROCESSING, "post_gain");
            assert.deepEqual(JSON.parse(tags.FLOWFORGE_POST_GAIN), patch.gains);
            assert.equal(tags.$P3V, undefined);
            assert.equal(tags.$CYT, undefined);
          } else {
            if (raw) assert.equal(tags.FLOWFORGE_PROCESSING, undefined);
            else assert.match(tags.FLOWFORGE_PROCESSING, /^compensation/);
            assert.equal(tags.$P3V,"321");
            assert.equal(tags.$P4V,"120");
            assert.equal(tags.$P4G,undefined);
            assert.equal(tags.BATCH,"Trial|A");
            for (const key of ["$DATE", "$CYT", "$P1R", "$P2R", "$P4R", "$P5R"])
              assert.equal(tags[key], String(src.tags[key]));
          }
          analyze({bytes}, (b, loaded, read) => {
            const s = loaded.samples[0];
            const record = gainRecord(s.id, read("sample_details", {sample_ids:[s.id]}));
            assert.equal(studioGain(s,record,false)([{index:2}]).value, gain ? "—" : "G 2.25");
            assert.equal(s.events, expected.length);
            assert.equal(s.gates.length, 0);
            assert.deepEqual(s.original_channels.map(c => c.name), src.names);
            const columns = JSON.parse(b.export_project()).session.samples[0].original.column_bits;
            columns.forEach((bits, i) =>
              assert.deepEqual([...new Float32Array(Uint32Array.from(bits).buffer)], expected.map(row => row[i])));
          });
        }
      }
      assert.throws(() => write({gains:[1,1,2,1,1]}), /Raw events/);
      assert.throws(() => write({expected_count:1}), /empty or changed/);
      assert.equal(a.export_project(), before);
    }));
}
test("FCS 3.1 preserves Unicode, 3.0 fails closed and nonlinear input is refused", () => {
  analyze(syntheticFcs({$P4S:"标记"}), (a, w) => {
    const out = format => a.export_event_selection(JSON.stringify({...req, format, sample_id:w.active_id}));
    assert.equal(readExchange(out("fcs31"),"FCS3.1").tags.$P4S,"标记");
    assert.throws(() => out("fcs30"), /non-ASCII/);
  });
  analyze(syntheticFcs({$P1E:"4,1"}), (a,w) => {
    assert.throws(() => a.export_event_selection(JSON.stringify({...req,sample_id:w.active_id})), /linearized/);
  });
});

test("WASM parser, sample details and UI distinguish amplifier, voltage-only, missing and invalid metadata", () => {
  for (const [tags, value, description] of [
    [{$P3G:2.25,$P3V:300}, "G 2.25", /\$P3G Amplifier gain 2.25/],
    [{$P3G:1}, "G 1", /\$P3G Amplifier gain 1/],
    [{$P3V:300}, "—", /\$P3V Detector voltage 300/],
    [{}, "—", /\$P3G unavailable/],
    [{$P3G:"bad"}, "—", /\$P3G invalid or unmatched/],
    [{$P3G:2.25,$P3E:"4,1"}, "—", /\$P3G invalid or unmatched/],
  ]) analyze(syntheticFcs(tags), (a,w,dispatch) => {
    const sample = w.samples[0];
    const detail = gainRecord(sample.id,dispatch("sample_details",{sample_ids:[sample.id]}));
    for (const [key,v] of Object.entries(tags)) assert.equal(detail.keywords[key],String(v));
    const result = studioGain(sample,detail,false)([{index:2}]);
    assert.equal(result.value,value);
    assert.match(result.title,description);
    assert.match(result.title,/No verified detector gain/);
  });
  assert.throws(() => analyze(syntheticFcs({$P3G:"1",$p3g:"2"}),()=>{}), /Duplicate TEXT/);
});

test("native FCS gains require matching detector IDs and explicit, consistent gain settings", () => {
  const source = readFileSync(new URL("../fixtures/instrument/instrument-fcs-a10.fcs", import.meta.url));
  const data = Number(source.toString("ascii",26,34));
  function withSettings(extra, missingId) {
    let body = source.toString("utf8",58,data).replaceAll("600.5|","601.0|") + extra;
    if (missingId) body = body.replace("#NCP0C|1|","#NCP0Z|1|").replace("#NCP3C|1|","#NCP3Z|1|");
    const start = 58 + Buffer.byteLength(body), end = start + source.length - data - 1;
    const offsets = [58,start-1,start,end,0,0].map(n=>String(n).padStart(8)).join("");
    return {bytes:Buffer.concat([Buffer.from("FCS3.1    " + offsets + body), source.subarray(data)])};
  }
  for (const [extra, expected, missingId] of [["", "—"],["#NCP1G|550|#NCP4G|551|", "—"],
      ["#NCP1G|601|#NCP4G|601|", "—", true],
      ["#NCP1G|550|#NCP4G|550|", "550"]]) analyze(withSettings(extra, missingId), (a, w, dispatch) => {
    const sample = w.samples[0];
    const raw = dispatch("sample_details",{sample_ids:[sample.id]});
    assert.equal(raw[0].keywords["#NCP1G"], undefined);
    assert.equal(raw[0].keywords["#NCCytometerInfo"], undefined);
    const detail = gainRecord(sample.id, raw);
    const gain = i => studioGain(sample,detail,false)([{index:i},{index:i+3}]);
    assert.equal(detail.keywords.$P1V, "601.0");
    if (!extra || missingId) {
      assert.equal(sample.native_acquisition.channel_gains.value.BL1, 601);
      assert.equal(sample.native_acquisition.provenance.acquisition.gain_records[0].stored_setting, 601);
    }
    assert.equal(gain(0).value, expected);
    assert.equal(gain(1).value, "—");
    assert.equal(gain(2).value, "—");
    if (extra && expected !== "—") assert.match(gain(0).title, /#NCPnG/);
  });
});

test("original FCS retains spillover, current values prevent a second compensation", () => {
  const spill = "2,FL1-A,FL2-A,1,0.25,0,1";
  const src = syntheticFcs({$SPILLOVER:spill});
  analyze(src,(a,w) => {
    assert.equal(w.samples[0].fcs_compensation_import.status,"applied");
    const before = a.export_project();
    for (const raw of [true,false]) {
      const bytes = a.export_event_selection(JSON.stringify({...req, sample_id:w.active_id, raw}));
      const {tags,events} = readExchange(bytes,"FCS3.1");
      assert.equal(tags.$SPILLOVER,raw ? spill : undefined);
      assert.deepEqual(events,src.events.map(([x,y,a,b]) => [x,y,a,raw ? b : b-a/4]));
      const quick = raw ? a.export_raw_events("fcs",false) : a.export_events("fcs",false);
      assert.deepEqual(readExchange(quick,"FCS3.1").events,events);
      analyze({bytes}, (b, reopened) => {
        assert.equal(reopened.samples[0].compensated,raw);
        const current = readExchange(b.export_events("fcs",false),"FCS3.1");
        assert.deepEqual(current.events,src.events.map(([x,y,a,b])=>[x,y,a,b-a/4]));
      });
    }
    assert.equal(a.export_project(),before);
  });
});

// FL1-A carries the boundary values. The separate SSC-A → FL2-A matrix makes
// Current differ from Raw without using extreme inputs in an unstable solve.
const unpack = bits => [...new Float32Array(Uint32Array.from(bits).buffer)];
const numberText = value => Object.is(value,-0) ? "-0" : String(value);
const sourceKinds = {F:"F32", D:"D64", I:"I32"};
const versions = [["fcs30","FCS3.0"],["fcs31","FCS3.1"]];
test("source → engine → raw/current FCS precision, signed zero, subnormals and the 2^24 integer boundary", () => {
  const report = [];
  for (const type of Object.keys(sourceKinds)) for (const [,version] of versions) {
    const src = precisionFcs(type,version);
    const probe = src.events.map(row=>row[2]);
    const expected = src.events.map(row=>row.map(Math.fround));
    const changed = probe.filter((x,i)=>!Object.is(x,expected[i][2]));
    assert.equal(changed.length===0,type==="F");
    if (type !== "F") {
      assert.equal(expected[probe.indexOf(2**24)][2],2**24);
      assert.equal(expected[probe.indexOf(2**24+1)][2],2**24);
      assert.equal(expected[probe.indexOf(2**24+2)][2],2**24+2);
      assert.equal(expected[probe.indexOf(2**24+3)][2],2**24+4);
    }
    analyze(src,(a,w,dispatch) => {
      dispatch("compensate", {channels:[1,3],matrix:[[1,0],[0.25,1]],method:"compensation"});
      const snapshot = a.export_project();
      const {original,working} = JSON.parse(snapshot).session.samples[0];
      assert.equal(original.metadata.$DATATYPE,type);
      assert.equal(original.metadata.$P3B,type==="D"?"64":"32");
      const originalColumns = original.column_bits.map(unpack);
      const currentColumns = working.column_bits.map(unpack);
      for (const [i,row] of expected.entries()) {
        assert.deepEqual(originalColumns.map(c=>c[i]),row);
        assert.deepEqual(currentColumns.map(c=>c[i]),[...row.slice(0,3),8-row[1]/4]);
      }
      const samples = probe.map((x,i)=>({
        source:numberText(x), engine:numberText(originalColumns[2][i]), current:numberText(currentColumns[2][i]),
        importDelta:originalColumns[2][i]-x, rawBits:original.column_bits[2][i].toString(16).padStart(8,"0"),
      }));
      const outputs = [];
      for (const [format,target] of versions) for (const raw of [true,false]) {
        const bytes = a.export_event_selection(JSON.stringify({...req,sample_id:w.active_id,expected_count:probe.length,format,raw}));
        const result = readExchange(bytes,target);
        const columns = raw ? originalColumns : currentColumns;
        assert.deepEqual(result.names,src.names);
        assert.equal(result.events.length,probe.length);
        for (const [i,row] of result.events.entries()) assert.deepEqual(row,columns.map(c=>c[i]));
        const tags = result.tags;
        for (const key of ["$P3G","$P3V","$P4V","$P3S","$P4S","$DATE","$CYT","$TOT","$PAR"])
          assert.equal(tags[key],String(src.tags[key]));
        for (let n = 1; n <= 4; n++) assert.equal(+tags["$P"+n+"R"],+src.tags["$P"+n+"R"]);
        assert.equal(tags.BATCH,src.tags.Batch);
        assert.equal(tags.$P4G,undefined);
        assert.equal(!!tags.FLOWFORGE_PROCESSING,!raw);
        const label = format+(raw?"Raw":"Current");
        result.events.forEach((row,i)=>samples[i][label]=numberText(row[2]));
        outputs.push({target,raw,parameters:result.names,datatype:tags.$DATATYPE,width:tags.$P3B,
          range:tags.$P3R,amplifier:tags.$P3G,voltage:tags.$P3V,
          exportComparedWithEngine:{values:4*probe.length,mismatches:0}});
      }
      assert.equal(a.export_project(),snapshot);
      report.push({source:sourceKinds[type],version,events:probe.length,changedAtImport:changed.length,
        underflows:probe.filter((x,i)=>x!==0 && originalColumns[2][i]===0).length,
        maxAbsoluteImportDelta:Math.max(...samples.map(row=>Math.abs(row.importDelta))),samples,outputs});
    });
  }
  if (process.env.FCS_PRECISION_REPORT)
    writeFileSync(process.env.FCS_PRECISION_REPORT,JSON.stringify(report,null,2)+"\n");
});

test("overflow rejection keeps the active project intact, I32 significant bits follow $PnR",()=>{
  for (const [,version] of versions) {
    analyze(syntheticFcs(),a=>{
      const snapshot=a.export_project();
      for (const value of [1e39,-1e39,Number.MAX_VALUE,-Number.MAX_VALUE]) {
        assert.throws(()=>a.import_fcs("overflow.fcs",precisionFcs("D",version,[value]).bytes),/D64 value exceeds f32 storage range/);
        assert.equal(a.export_project(),snapshot);
      }
      for (const range of [2**32+1, 65535.5]) {
        assert.throws(()=>a.import_fcs("bad-range.fcs",precisionFcs("I",version,[17],range).bytes),/Integer parameter range/);
        assert.equal(a.export_project(),snapshot);
      }
    });
    const src = precisionFcs("I",version,[0,1,2**18-1,2**31+257],2**18);
    analyze(src,a=>{
      const original=JSON.parse(a.export_project()).session.samples[0].original;
      assert.deepEqual(unpack(original.column_bits[2]),[0,1,2**18-1,257]);
      assert.deepEqual(readExchange(a.export_raw_events("fcs",false),"FCS3.1").events.map(row=>row[2]),[0,1,2**18-1,257]);
    });
  }
});

test("compensation rounding precedes export and compensation overflow leaves working values intact", () => {
  for (const type of Object.keys(sourceKinds)) {
    const src = precisionFcs(type);
    analyze(src, (a,w,dispatch) => {
      const compensate = (from, factor) => dispatch("compensate", {
        channels:[from,3], matrix:[[1,0],[factor,1]], method:"compensation",
      });
      compensate(1, 0.1);
      const snapshot = a.export_project();
      const {original,working} = JSON.parse(snapshot).session.samples[0];
      const expected = src.events.map(([,y]) => Math.fround(8 - y*0.1));
      assert.notEqual(expected[0], 7.9);
      assert.deepEqual(unpack(original.column_bits[3]), src.events.map(row=>row[3]));
      assert.deepEqual(unpack(working.column_bits[3]), expected);
      for (const [format,target] of versions) {
        const bytes = a.export_event_selection(JSON.stringify({
          ...req, sample_id:w.active_id, expected_count:src.events.length, format, raw:false,
        }));
        assert.deepEqual(readExchange(bytes,target).events.map(row=>row[3]), expected);
      }
      if (type !== "I") {
        assert.throws(() => compensate(2, 2), /exceeds float32 range/);
        assert.equal(a.export_project(), snapshot);
      }
    });
  }
});
