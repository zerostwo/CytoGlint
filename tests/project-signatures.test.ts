import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachProofs,
  detachProofs,
  projectDigest,
  validPurpose,
  verifyProofs,
  type ProjectProof,
} from "../src/project-signatures.ts";
import { splitPresentation, embedPresentation, encodeWebProject } from "../src/project-presentation.ts";
import { autoRules, readRules } from "../src/scope-layout.ts";
import { archiveBook, defaultDoc } from "../src/scope-book.ts";
import { resolveText } from "../src/report-fields.ts";
import type { Sample, Workspace } from "../src/types";

const source = '{"format":"FlowForge","session":{"name":"Sample A","events":[1.0,0.000001]}}';
const fixture: ProjectProof = {
  role: "author",
  signer: "Operator",
  comment: '1 }, " , 2\\',
  digest: "a".repeat(64),
  parent: "",
  origin: "https://flowforge.example",
  time: "2026-01-01T00:00:00.000Z",
  key: "",
  nonce: "A".repeat(43),
  client: "",
  auth: "",
  signature: "",
};

test("Signature envelope keeps the exact engine bytes and presentation separate", async () => {
  const presentation = { version: 1 as const, samples: [], reports: { body: "{signatureInfo}" } };
  const project = embedPresentation(source, presentation);
  const file = attachProofs(project, [fixture]);
  assert.equal(attachProofs(project, []), project);
  assert.deepEqual(detachProofs(file), { project, records: [fixture] });
  assert.deepEqual(splitPresentation(file), { text: source, presentation });
  assert.equal(detachProofs(attachProofs(source, [fixture])).project, source);
  assert.equal(await projectDigest(detachProofs(file).project), await projectDigest(project));
  assert.notEqual(await projectDigest(project), await projectDigest(source));
});
test("Signature history bounds, unrecognized fields and invalid purpose", () => {
  assert.equal(validPurpose(fixture), true);
  for (const signer of ["", " ", "line\nbreak", "a".repeat(49)])
    assert.equal(validPurpose({ ...fixture, signer }), false);
  assert.throws(() => attachProofs(source, Array(65).fill(fixture)));
  assert.throws(() => attachProofs(source, [{ ...fixture, comment: "x".repeat(257) }]));
  assert.throws(() => attachProofs(source, [Object.assign({ extra: "x" }, fixture)]));
  const file = attachProofs(source, [fixture]);
  assert.throws(() => detachProofs(file.slice(0, 30)));
  assert.throws(() => detachProofs(file.replace('"version":1', '"version":2')));
  assert.throws(() => attachProofs(file, [fixture]));
});
test("Signature history never displays a missing proof as a verified snapshot", async () => {
  const row = { ...fixture, digest: await projectDigest(source) };
  const [same, other] = await verifyProofs([row, fixture], source);
  assert.equal(same.valid, false);
  assert.equal(same.sourceMatches, true);
  assert.equal(other.valid, false);
  assert.equal(other.sourceMatches, false);
  assert.equal(same.fingerprint, "");
});
test("Report templates persist only signature references and use the current project at rendering", () => {
  const options = { ...autoRules, signatureInfo: true };
  assert.deepEqual(readRules(options), options);
  assert.equal(readRules({ ...options, signatureInfo: "person" }), undefined);
  const book = archiveBook(
    { samples: [] } as unknown as Workspace,
    new Map([["@file", { ...defaultDoc, options }]]),
  );
  assert.ok(JSON.stringify(book).includes('"signatureInfo":true'));
  const sample = { id: "s", name: "Demo", events: 5 } as Sample;
  assert.equal(resolveText("{signatureInfo}", sample, 0, 1, {}, true), "项目快照 · 无签名");
  assert.equal(resolveText("{signatureStamp}", sample, 0, 1), "Unsigned");
  assert.equal(
    resolveText("{signatureStamp}", sample, 0, 1, { signatureStamp: "Demo · {events}" }),
    "Demo · {events}",
  );
});

test("Verify the exact Web envelope, then pass the original bytes to the engine", async () => {
  const raw = '{"format":"flowforge-project","version":72,"value":-0.0}';
  const data = {version:1 as const,samples:[],reports:{title:"Synthetic"}};
  const tagged = encodeWebProject(raw,data);
  const record = {...fixture,digest:await projectDigest(tagged)};
  const file = attachProofs(tagged,[record]);
  const {project,records} = detachProofs(file);
  assert.equal(project,tagged);
  assert.deepEqual(records,[record]);
  assert.equal((await verifyProofs(records,project))[0].sourceMatches,true);
  const {text,presentation} = splitPresentation(file);
  assert.equal(text,raw);
  assert.deepEqual(presentation,data);
  assert.equal((await verifyProofs(records,text))[0].sourceMatches,false);
  assert.equal(attachProofs(encodeWebProject(text,data),records),file);
});
