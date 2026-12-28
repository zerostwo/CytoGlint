import test from "node:test";
import assert from "node:assert/strict";
import {
  activeReagentLots, isExpiredLot, isReagentLot, parseLots, putLot, qcParticles,
  readLotFile, reagentLotStorageKey, saveLots, selectedLots, selectLot, validLotDate,
  type LotRow, type ReagentLot,
} from "../src/reagent-lots.ts";

const a: ReagentLot = { type: qcParticles, id: "T1", expires: "2028-02-29" };
const b: ReagentLot = { type: qcParticles, id: "T2" };
const c: ReagentLot = { type: "Control", id: "T1" };
const known: ReagentLot = {
  type: qcParticles, id: "SS001742", file: "SS001742.lot",
  sha256: "12da480c6d827ff692ae0407669b3ff3a096a6dd28916d666072d72ff602dc02",
};

test("Lot metadata rejects unsafe fields, unpaired file references and unlisted fingerprints", () => {
  for (const x of [a,b,c,known,{...known,expires:a.expires}]) assert.equal(isReagentLot(x),true);
  for (const x of [null, {}, [], { ...a, file: "SS001742.lot" }, { ...b, sha256: known.sha256 },
    { ...known, id: "SS001743" }, { ...known, type: "Custom" },
    { ...known, file: "SS001742.lot\n" }, { ...known, file: "SS001704.lot" },
    { ...known, sha256: "0".repeat(64) }, { ...b, bytes: "AAA" }, { ...a, expires: 1 }])
    assert.equal(isReagentLot(x),false);
  for (const value of ["", " ", " A", "A\tB", "x/y", "x\\y", "\x00", "A\u202dB", "+1", "=1", "@X", "-1", "X".repeat(65)]) {
    assert.equal(isReagentLot({ ...b, type:value }),false);
    assert.equal(isReagentLot({ ...b, id:value }),false);
  }
});

test("Lot expiry is an inclusive local calendar date with genuine leap years", () => {
  for (const d of ["2028-02-29","2025-01-31","2000-02-29","9999-12-31"]) assert.ok(validLotDate(d));
  for (const d of ["", "0000-01-02", "2025-2-01", "1900-02-29", "2025-02-29", "2025-04-31", "2028-13-01",
    "2024-00-15", "2025-05-00", "2027-01-01T01:20Z"]) assert.ok(!validLotDate(d));
  assert.equal(isExpiredLot(a, new Date(2028,1,29,23,59,59)),false);
  assert.equal(isExpiredLot(a, new Date(2028,2,1,0,0,0)),true);
  assert.equal(isExpiredLot(b, new Date(2028,2,1,0,0,0)),false);
});

test("Lot file import rejects renamed, novel, empty and forged files even with a known ID", async () => {
  const file = (name: string, data = "synthetic") => new File([data], name);
  for (const name of ["A.lot", "SS001742.json", "../SS001742.lot", "SS001742.lot  ", "SS001742.lot.exe"])
    await assert.rejects(readLotFile(file(name)), /name/);
  await assert.rejects(readLotFile(file("SS999999.lot")), /unknown/);
  for (const bytes of ["", "synthetic", "0".repeat(7240), "0".repeat(1_048_577)])
    await assert.rejects(readLotFile(file("SS001742.lot", bytes)), /mismatch/);
});

test("Lot selection allows one active ID per type and preserves independent prior samples", () => {
  const initial = putLot(putLot([],a),c);
  const sample = selectedLots(initial);
  const changed = putLot(initial,b);
  assert.deepEqual(selectedLots(changed),[c,b]);
  const restored = selectLot(changed,qcParticles,"T1");
  assert.deepEqual(selectedLots(restored),[a,c]);
  assert.deepEqual(selectedLots(selectLot(restored,qcParticles,"")),[c]);
  assert.deepEqual(sample,[a,c]);
  const edited = putLot(initial,{ ...a,id:"X" },initial[0]);
  assert.deepEqual(selectedLots(edited),[c,{...a,id:"X"}]);
  assert.throws(()=>putLot(initial,{ ...a,id:"t1" }),/duplicate/);
  assert.throws(()=>putLot(initial,a,edited[0]), /changed/);
  assert.deepEqual(parseLots(JSON.stringify(initial)),initial);
  assert.deepEqual(initial.map(row=>row.active),[true,true]);
});

test("Lot reimport keeps the existing date and never creates duplicate IDs", () => {
  const input = putLot([], { ...a, id:known.id });
  const refreshed = putLot(putLot(input,known),known);
  assert.deepEqual(selectedLots(refreshed),[{ ...known, expires:a.expires }]);
  assert.equal(refreshed.length,1);
  assert.throws(()=>putLot(refreshed, { ...a,id:known.id }),/duplicate/);
});

test("Lot storage rejects damaged records, ambiguous activity and invalid capacities", () => {
  const first = { ...a, active:true };
  assert.deepEqual(parseLots(null),[]);
  for (const rows of [{}, null, [false], [null], [first, first], [a], [{ ...first, active:0 }],
    [{ ...first, type:"qc particles" }], [first,{ ...b, active:true }],
    [first,{...a, active:false}], [{ ...first, expires:"2025-02-29" }]]) {
    assert.throws(()=>parseLots(JSON.stringify(rows)));
  }
  assert.throws(()=>parseLots("not JSON"),/invalid/);
  assert.throws(()=>parseLots(JSON.stringify(Array.from({length:33},(_,i)=>({...first,type:String(i)})))),/capacity/);
  assert.throws(()=>parseLots(JSON.stringify(Array(501).fill(first))),/capacity/);
});

test("Lot changes only persist on save and stale dialogs do not overwrite browser storage", () => {
  let data: string|null = null;
  const desc = Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true, value:{
    getItem:(k:string)=>k===reagentLotStorageKey ? data : null,
    setItem:(k:string, value:string)=>{assert.equal(k,reagentLotStorageKey); data=value;},
  }});
  try {
    const draft: LotRow[] = putLot([],a);
    assert.deepEqual(activeReagentLots(),[]);
    saveLots(draft,null);
    assert.deepEqual(activeReagentLots(),[a]);
    assert.throws(()=>saveLots([],null),/changed/);
    assert.deepEqual(activeReagentLots(),[a]);
    data = "{bad";
    assert.deepEqual(activeReagentLots(),[]);
    saveLots([],data);
    assert.deepEqual(activeReagentLots(),[]);
    Object.defineProperty(globalThis,"localStorage",{configurable:true, get:()=>{throw Error("denied")}});
    assert.deepEqual(activeReagentLots(),[]);
    assert.throws(()=>saveLots(draft,null),/storage/);
  } finally {
    if (desc) Object.defineProperty(globalThis,"localStorage",desc);
    else Reflect.deleteProperty(globalThis,"localStorage");
  }
});
