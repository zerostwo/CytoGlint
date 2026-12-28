import { test } from "node:test";
import assert from "node:assert/strict";
import { compareQcFile } from "../src/qc-file.ts";
const report = { serial: "01", tested: "2025-03-12 14:12:03", source: "reports.csv" };
const kw = { $CYTSN: "01", $DATE: "12-Mar-2025", $BTIM: "14:12:03.01" };
test("instrument and acquisition clock match to seconds", () => {
  assert.equal(compareQcFile(report, "test.fcs", kw).state, "same");
  assert.equal(compareQcFile(report, "test.fcs", { ...kw, $CYTSN: "1" }).state, "different");
  assert.equal(compareQcFile(report, "test.fcs", { ...kw, $BTIM: "14:12:04" }).state, "different");
  assert.equal(compareQcFile(report, "test.fcs", { ...kw, $DATE: "2025-03-13" }).state, "different");
});
test("invalid, missing or date-only metadata remains unverified", () => {
  for (const partial of [
    { $DATE: "31-FEB-2025" },
    { $CYTSN: "" },
    { $DATE: "" },
    { $BTIM: "24:00:00" },
    { $BTIM: "14:12" },
  ])
    assert.equal(compareQcFile(report, "test.fcs", { ...kw, ...partial }).state, "unknown");
  assert.equal(compareQcFile({ ...report, tested: "2025-03-12" }, "test.fcs", kw).state, "unknown");
});
test("an explicit FCS filename can contradict but cannot prove provenance", () => {
  const run = { ...report, source: "C:\\QC\\test.fcs" };
  assert.equal(compareQcFile(run, "test.fcs", {}).state, "unknown");
  assert.equal(compareQcFile(run, "other.fcs", kw).state, "different");
  assert.equal(compareQcFile(run, "test.fcs", { ...kw, $FIL: "other.fcs" }).state, "different");
  assert.equal(compareQcFile(run, "test.fcs", { ...kw, $FIL: "/QC/test.fcs" }).state, "same");
});
