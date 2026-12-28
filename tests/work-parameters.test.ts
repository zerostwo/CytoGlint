import test from "node:test";
import assert from "node:assert/strict";
import type { Sample, Workspace } from "../src/types";
import { aliasIdentity } from "../src/channel-aliases.ts";
import { parameterCsv, thresholdCaption, workChannels, workCompensation, workParameters } from "../src/work-parameters.ts";

const l = (en:string) => en;
const channel = (name:string) => ({name, label:"", range: 1e5});
const sample = (id:string, names:string[]) => ({
  id, name:id + ".fcs", events:123, original_channels:names.map(channel),
  channels:names.map(channel), plots:[], gates:[], compensation_state:null,
}) as unknown as Sample;
const record = (sample_id:string, keywords:Record<string,string> = {}) => ({sample_id,keywords});
function prepare() {
  const a = sample("a",["FL1-A","FL1-H"]);
  const b = sample("b",["FL1-H","FL2-A"]);
  const workspace = {samples:[a,b]} as Workspace;
  return {a,b,workspace};
}

test("acquisition parameters follow stable sample IDs, file order and separate aliases", () => {
  const {a,b,workspace} = prepare();
  a.channels = ["FL1-H","FL1-A","Virtual-A"].map(channel);
  a.source_original_channels = ["FL1-H","FL1-A"].map(channel);
  a.original_channels[0].label = "Marker 1";
  const aliases = new Map([[a.id, { identity:aliasIdentity(a), values:new Map([[1,"CD45"]]) }]]);
  const records = [
    record(b.id, { $TR:"SSC-A,300", $P1N:"FL1-H", $P1G:"1.99" }),
    record(a.id, { $tr:"FSC-A,50", $P2N:"FL1-A", $P2G:"2.12345678", $P2V:"205", $BTIM:"09:12", $ETIM:"09:15" }),
  ];
  const rows = workParameters(workspace, ["a","b"], records, aliases);
  const found = rows[0].signals.get("FL1-A")!;
  assert.equal(found.amplifier,2.12345678);
  assert.equal(found.voltage,205);
  assert.equal(found.gain,undefined);
  assert.equal(found.label,"Marker 1");
  assert.equal(found.alias,"CD45");
  assert.equal(rows[0].start,"09:12");
  assert.equal(rows[0].end,"09:15");
  assert.equal(rows[0].threshold,"FSC-A,50");
  assert.equal(rows[1].threshold,"SSC-A,300");
  assert.equal(rows[1].signals.get("FL1-H")!.amplifier,1.99);
  assert.deepEqual(workChannels(rows,"",false),["FL1-A","FL1-H","FL2-A"]);
  assert.deepEqual(workChannels(rows,"cd45",false),["FL1-A"]);
  assert.deepEqual(workChannels(rows,"Marker",false),["FL1-A"]);
  assert.deepEqual(workChannels(rows,"Virtual",false),[]);
  a.events++;
  assert.equal(workParameters(workspace,["a"],[records[1]],aliases)[0].signals.get("FL1-A")!.alias,undefined);
});

test("missing, conflicting, unavailable or duplicated signals never get invented values", () => {
  const {a,b,workspace} = prepare();
  b.unavailable_channels = {1:"No measurements"};
  a.original_channels.push(channel("FL1-A"));
  const rows = workParameters(workspace, ["a","b"], [
    record(a.id, {$TR:"FSC-A,55",$tr:"SSC-A,77",$P1N:"FL1-A",$P1V:"205"}),
    record(b.id, {$P1N:"FL1-A",$P1V:"205"}),
  ],new Map());
  const item = rows[0].signals.get("FL1-A")!;
  assert.equal(item.ambiguous,true);
  assert.equal(item.voltage,undefined);
  assert.equal(rows[1].signals.get("FL1-H")!.voltage,undefined);
  assert.ok(rows.every(r=>r.threshold===undefined));
  assert.deepEqual(workChannels(rows,"",true),["FL1-H"]);
  assert.deepEqual(workChannels(rows,"FL2",false),["FL2-A"]);
  assert.doesNotMatch(parameterCsv(rows,["FL2-A"],true,true,l),/FL2-A/);
});

test("CSV uses full precision, respects hidden gain columns and protects spreadsheet text", () => {
  const {a,workspace} = prepare();
  a.display_name = "=private";
  a.compensation_state = {channels:[0,1],method:"compensation"} as Sample["compensation_state"];
  const rows = workParameters(workspace,["a"],[record("a",{$P1N:"FL1-A",$P1G:"1.23456789",$P1V:"320"})],new Map());
  const full = parameterCsv(rows,["FL1-A"],true,false,l);
  assert.match(full,/"'=private"/);
  assert.match(full,/"Matrix · 2"/);
  assert.match(full,/,1\.23456789,320/);
  assert.doesNotMatch(full,/FL1-H/);
  assert.doesNotMatch(parameterCsv(rows,["FL1-A"],false,false,l),/PnG|PnV|1\.23456789|320/);
  a.compensation_state = null;
  a.compensated = true;
  assert.equal(workCompensation(a,l),"Applied");
});

test("a partial or stale metadata response invalidates the whole table", () => {
  const {workspace} = prepare();
  for(const records of [[record("a")],[record("a"),record("a")],[record("a"),record("wrong")]])
    assert.throws(()=>workParameters(workspace,["a","b"],records,new Map()),/invalid-scope/);
});

test("trigger captions round only simple settings and retain compound records", () => {
  assert.equal(thresholdCaption("FSC-A,135.4567888"),"FSC-A · 135.46");
  assert.equal(thresholdCaption("SSC-H,12,FSC-H,13.1111"),"SSC-H,12,FSC-H,13.1111");
  assert.equal(thresholdCaption("FSC-H,0"),"FSC-H · 0");
  assert.equal(thresholdCaption(),"—");
});
