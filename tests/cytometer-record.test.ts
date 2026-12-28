import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sample } from "../src/types";
import { instrumentGroups } from "../src/cytometer-record.ts";

const l=(en:string)=>en;
const empty={status:"missing"} as const;
const sample={
  id:"s1",original_channels:[{name:"BL1-A"},{name:"BL2-A"}],
  native_acquisition:{
    detector_channels:{"BL1-A":"M1","BL2-A":"M2"},
    provenance:{kind:"fcs_native_acquisition_v1",instrument_path:"decoded_native_snapshot",
      acquisition:{gain_records:[{stored_setting:123,affected_detectors:["M1"]}],
        instrument:{lasers:[{id:0,power:0},{id:-1,power:5},{id:1,power:null},{id:3,power:51.112345}]}}},
    channel_gains:{status:"decoded",value:{M1:200,M2:999}},
    laser_powers:{status:"decoded",value:{nm640:44.75}},laser_power_percentages:{status:"decoded",value:{nm640:0.8}},
    area_qc:empty,height_qc:empty,linear_gain:{status:"decoded",value:false},
  }
} as unknown as Sample;
const detail={sample_id:"s1",keywords:{$P1N:"BL1-A",$P1V:"0",$P1G:"1.12458",$P2N:"wrong",$P2V:"482",$CYTSN:"000014"}};
test("status keeps measured power separate from calibration and excludes effective detector defaults",()=>{
  const groups=instrumentGroups(sample,detail,"status",l);
  const list=(name:string)=>groups.find(g=>g.title.startsWith(name))!.rows.map(r=>r.value);
  assert.deepEqual(list("Fluid"),[]);
  assert.deepEqual(list("Photodetector"),[200]);
  assert.deepEqual(list("Laser"),[0,51.112345]);
  assert.deepEqual(list("Calibration"),[44.75]);
  assert.deepEqual(list("Amplifier"),[1.12458]);
  assert.deepEqual(list("Voltage"),[0]);
});
test("record identity, duplicate tags and original channel order are enforced",()=>{
  assert.throws(()=>instrumentGroups(sample,{...detail,sample_id:"s2"},"status",l));
  const duplicate={...detail,keywords:{...detail.keywords,$cytsn:"12344",$p1g:"12"}};
  assert.equal(instrumentGroups(sample,detail,"device",l)[0].rows[1].value,"000014");
  assert.equal(instrumentGroups(sample,duplicate,"device",l)[0].rows[1].value,undefined);
  assert.ok(!instrumentGroups(sample,duplicate,"status",l).some(g=>g.title.includes("Amplifier")));
});
test("scalar status shows only finite, unambiguous slots and never serializes private metadata",()=>{
  const s=structuredClone(sample);
  s.native_acquisition!.provenance={kind:"fcs_native_acquisition_v1",instrument_path:"legacy_scalar_status",
    acquisition:{instrument_source:{kind:"legacy_scalar_status",fields:[
      {keyword:"NCStatusLaser1",state:"finite",value:0,raw:"private"},
      {keyword:"NCStatusLaser2",state:"finite",value:-1},
      {keyword:"NCStatusLaser3",state:"finite",value:20},
      {keyword:"NCStatusLaser3",state:"finite",value:30},
      {keyword:"NCStatusPMT3",state:"unknown_present",value:122},
      {keyword:"NCStatusPMT4",state:"finite",value:Infinity},
      {keyword:"NCStatusPMT5",state:"finite",value:400.258956},
    ]}}};
  const groups=instrumentGroups(s,detail,"status",l);
  assert.deepEqual(groups[2].rows.map(v=>v.value),[0]);
  assert.deepEqual(groups.find(g=>g.title.startsWith("PMT"))!.rows.map(v=>v.value),[400.258956]);
  assert.ok(!JSON.stringify(groups).includes("private"));
});
