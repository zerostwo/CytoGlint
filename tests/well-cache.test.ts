import test from "node:test";
import assert from "node:assert/strict";
import { planWellSwitch } from "../src/well-cache.ts";

const MiB = 1024 ** 2;
const well = (id: string, dirty = false) => ({
  id, dirty, worker: {}, view: {sample: id}, bytes: 85 * MiB as number | undefined,
});
type Slot = ReturnType<typeof well>;
const heap = (s: Slot) => s.bytes;
const open = (...wells: Slot[]) => new Map(wells.map(s => [s.id, s]));

test("cycling three browser wells preserves worker identity, then evicts only the oldest clean one", () => {
  const a = well("a"), b = well("b"), c = well("c"), d = well("d");
  const slots = open(a,b);
  assert.deepEqual(planWellSwitch(slots,"c").commit(c,8,heap), []);
  for (const dest of [a,b,c,a]) {
    const plan = planWellSwitch(slots,dest.id);
    assert.equal(plan.hit, dest);
    assert.equal(plan.edited, undefined);
    assert.deepEqual(plan.commit(dest,8,heap), []);
    assert.equal(slots.get(dest.id)?.worker, dest.worker);
  }
  assert.deepEqual(planWellSwitch(slots,"d").commit(d,8,heap),[b]);
  assert.deepEqual([...slots.keys()],["c","a","d"]);
});

test("unknown or small device, missing worker sizes and large heaps retain the two-session limit", () => {
  for (const device of [undefined,4,8]) {
    for (const size of [undefined,0,128*MiB+1]) {
      for (const id of ["a","b","c"]) {
        const a=well("a"), b=well("b"), c=well("c"), slots=open(a,b);
        if (device===8) [a,b,c].find(s=>s.id===id)!.bytes=size;
        assert.deepEqual(planWellSwitch(slots,"c").commit(c,device,heap),[a]);
        assert.deepEqual([...slots.keys()],["b","c"]);
      }
    }
  }
  const a=well("a"), b=well("b"), c=well("c"), slots=open(a,b,c);
  c.bytes=256*MiB;
  assert.deepEqual(planWellSwitch(slots,"b").commit(b,16,heap),[a]);
  assert.deepEqual([...slots.keys()],["c","b"]);
});

test("four local wells share the heap budget and the two most recent remain editable", () => {
  const a=well("a"), b=well("b"), c=well("c"), d=well("d");
  const slots=open(a,b,c);
  assert.deepEqual(planWellSwitch(slots,"d").commit(d,16,heap),[]);
  assert.deepEqual([...slots.values()],[a,b,c,d]);
  c.dirty=true;
  d.dirty=true;
  const hit=planWellSwitch(slots,"b");
  assert.equal(hit.edited,c);
  assert.deepEqual(hit.commit(b,16,heap),[c]);
  assert.deepEqual([...slots.values()],[a,d,b]);
  assert.equal(d.dirty,true);
  d.dirty=false;
  d.bytes=128*MiB;
  a.bytes=128*MiB;
  assert.deepEqual(planWellSwitch(slots,"e").commit(well("e"),16,heap),[a]);
  assert.deepEqual([...slots.keys()],["d","b","e"]);
});

test("a third-well hit still asks before discarding edits and cancellation leaves all sessions intact", () => {
  const a=well("a"), b=well("b",true), c=well("c",true), slots=open(a,b,c);
  const hit=planWellSwitch(slots,"a");
  assert.equal(hit.hit,a);
  assert.equal(hit.edited,b);
  assert.equal(hit.editedId,"b");
  assert.equal(planWellSwitch(slots,"b").editedId,undefined);
  assert.equal(planWellSwitch(slots,"c").editedId,undefined);
  const failed=planWellSwitch(slots,"d");
  assert.equal(failed.edited,b);
  assert.equal(failed.editedId,"b");
  assert.deepEqual([...slots.values()],[a,b,c]);
  assert.deepEqual(hit.commit(a,16,heap),[b]);
  assert.deepEqual([...slots.values()],[c,a]);
  assert.throws(()=>failed.commit(well("d"),16,heap),/Well changed/);
  assert.deepEqual([...slots.values()],[c,a]);
});

test("reject stale consent, newly edited wells and stale session identities before any eviction", () => {
  for (const change of ["edit","view","replace"]) {
    const a=well("a",change==="view"), b=well("b"), c=well("c"), slots=open(a,b);
    const pending=planWellSwitch(slots,"c");
    if(change==="edit") a.dirty=true;
    if(change==="view") a.view={sample:"changed"};
    if(change==="replace") slots.set("a",well("a"));
    const original=[...slots.values()];
    assert.throws(()=>pending.commit(c,16,heap),/Well changed/);
    assert.deepEqual([...slots.values()],original);
  }
});
