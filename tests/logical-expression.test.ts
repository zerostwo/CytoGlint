import { test } from "node:test";
import assert from "node:assert/strict";
import { availableLogicalOperands, logicalName, logicalParent, otherOperand } from "../src/logical-expression.ts";
import type { Gate } from "../src/types";

function row(id: string, parent_id: string | null, right_id?: string, left_id?: string): Gate {
  return { id, parent_id, name: id, ...(right_id ? { logic: {
    op: left_id ? "and" : "not", right_id, left_id: left_id ?? null,
  }} : {}) } as Gate;
}

test("editing excludes self, parent descendants, both operand branches and mixed transitive references", () => {
  const gates = [
    row("last", "geom", "through"),
    row("through", null, "child"),
    row("child", "binary"),
    row("binary", null, "geom", "edit"),
    row("other", null, "edit", "geom"),
    row("edit", null, "geom"),
    row("peer", null, "geom"),
    row("geom", null),
  ];
  assert.deepEqual(availableLogicalOperands(gates, "edit").map(g => g.id), ["peer","geom"]);
  assert.deepEqual(availableLogicalOperands(gates), gates);
});

test("NOT to binary retains the previous left operand or selects another eligible population", () => {
  const gates = [row("p", null), row("q", null), row("r", "q")];
  assert.equal(otherOperand(gates,"p","p"),"q");
  assert.equal(otherOperand(gates,"p","r"),"r");
  assert.equal(otherOperand(gates,"p","missing"),"q");
  assert.equal(otherOperand(gates.slice(0,1),"p"),"");
});

test("logical names keep brackets and operation while resolving repeated collisions within 32 UTF-16 units", () => {
  assert.equal(logicalName("not","","P1",new Set()),"NOT [P1]");
  assert.equal(logicalName("and","A","B",new Set()),"[A] AND [B]");
  assert.equal(logicalName("or","A","B",new Set(["[A] OR [B]","[A] OR [B] 2"])),"[A] OR [B] 3");
  for (const op of ["and","or","not"] as const) {
    const used = new Set<string>();
    for (let i=0;i<22;i++) {
      const name = logicalName(op,"𠮷".repeat(16),"B"+"𠮷".repeat(15),used);
      assert(name.length<=32);
      assert(!/[\ud800-\udfff]/u.test(name));
      assert(name.includes(op.toUpperCase()));
      assert(name.includes("…]"));
      assert(!used.has(name));
      used.add(name);
    }
  }
});

test("a short operand keeps its full name on either side of the expression", () => {
  const long = "Long gate name ".repeat(3);
  assert.match(logicalName("and","A",long,new Set()),/^\[A\] AND \[.+…\]$/);
  assert.match(logicalName("or",long,"B",new Set()),/^\[.+…\] OR \[B\]$/);
});

test("strict common parent preview matches nested, sibling, independent and unary scopes", () => {
  const gates = [row("P",null),row("S","P"),row("A","P"),row("B","A"),row("X",null)];
  assert.equal(logicalParent(gates,"or","A","B"),"P");
  assert.equal(logicalParent(gates,"and","B","S"),"P");
  assert.equal(logicalParent(gates,"and","X","B"),null);
  assert.equal(logicalParent(gates,"not","X","B"),"A");
});
