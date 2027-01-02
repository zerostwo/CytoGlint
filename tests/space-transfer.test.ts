import { test } from "node:test";
import assert from "node:assert/strict";
import {
  finishTransfer,
  openSavedCopy,
  readCatalogue,
  retryableTransferStatus,
  retryTransfer,
  TransferError,
  uploadToSpace,
} from "../src/space-transfer.ts";

const uploadId = "b".repeat(32);
const saved = { id: "a".repeat(64), sha: "f".repeat(64), sd: "17" };
const response = (data: unknown, status = 200) => Response.json(data, { status });

test("metadata retries include truncated JSON but never retry a source mismatch or a verified refusal", async () => {
  for (const first of [new Response('{"samples":['), response({}, 504)]) {
    let reads = 0;
    const result = await readCatalogue(
      async () => (++reads === 1 ? first : response(saved)),
      undefined,
      "incomplete",
    );
    assert.equal(reads, 2);
    assert.deepEqual(result.data, saved);
  }
  let reads = 0;
  await assert.rejects(
    readCatalogue(
      async () => {
        reads++;
        return response({}, 409);
      },
      undefined,
      "incomplete",
    ),
    /409/,
  );
  assert.equal(reads, 1);
  const refused = await readCatalogue(
    async () => {
      reads++;
      return Response.json(
        { specimens: [] },
        { status: 422, headers: { "X-Flow-NCF-Stage": "layout" } },
      );
    },
    undefined,
    "incomplete",
  );
  assert.equal(reads, 2);
  assert.equal(refused.response.status, 422);
  assert.deepEqual(refused.data, { specimens: [] });
});

test("cancelling a metadata load cannot publish its late response", async () => {
  const controller = new AbortController();
  await assert.rejects(
    readCatalogue(
      async () => {
        controller.abort();
        return response(saved);
      },
      controller.signal,
      "incomplete",
    ),
    { name: "AbortError" },
  );
});

test("a lost commit response is recovered by receipt, never by replaying the POST", async () => {
  let commits = 0,
    polls = 0,
    ref = "";
  const stages: string[] = [];
  const result = await finishTransfer(
    async (path, data) => {
      if (data) {
        commits++;
        const payload = data as { progress: string; background: boolean };
        assert.equal(payload.background, true);
        assert.match(payload.progress, /^[0-9a-f]{32}$/);
        ref = payload.progress;
        throw new TransferError(504, "proxy");
      }
      assert.equal(path, "space/result/" + ref);
      if (++polls === 1) throw new TransferError(404, "not yet registered");
      if (polls === 2) return response({ stage: "done", ...saved }, 202);
      return response(saved);
    },
    "space/import/google",
    { open: true },
    false,
    (s) => stages.push(s.stage),
  );
  assert.equal(commits, 1);
  assert.equal(polls, 3);
  assert.deepEqual(result, saved);
  assert.deepEqual(stages, ["waiting", "waiting"]);
});

test("truncated progress and final bodies retry only the original receipt", async () => {
  let submitted = 0;
  const lookups: string[] = [];
  const value = await finishTransfer(
    async (path, body) => {
      if (body) {
        submitted++;
        return response({}, 202);
      }
      lookups.push(path);
      if (lookups.length === 1) return new Response('{"stage":', { status: 202 });
      if (lookups.length === 2) return new Response('{"id":');
      return response(saved);
    },
    "space/import/nextcloud",
    { open: true },
    false,
    () => {},
  );
  assert.deepEqual(value, saved);
  assert.equal(submitted, 1);
  assert.equal(lookups.length, 3);
  assert.equal(new Set(lookups).size, 1);
});

test("opening needs a complete commit receipt, even from a synchronous server", async () => {
  for (const data of [
    null,
    {},
    { id: saved.id },
    { ...saved, sd: "1&other" },
    { ...saved, id: [saved.id] },
  ]) {
    await assert.rejects(
      finishTransfer(
        async () => response(data),
        "space/import/google",
        { open: true },
        false,
        () => {},
      ),
      /could not be confirmed/,
    );
  }
  assert.deepEqual(
    await finishTransfer(
      async () => response(saved),
      "space/import/google",
      { open: true },
      false,
      () => {},
    ),
    saved,
  );
});

test("a last-minute stop does not undo a successful commit", async () => {
  for (const stopped of [false, true]) {
    const controller = new AbortController();
    const op = finishTransfer(
      async (path) => {
        if (path.includes("/import/")) {
          controller.abort();
          return response({}, 202);
        }
        if (path.includes("/stop/")) return response({ cancelling: stopped });
        assert.match(path, /space\/result/);
        if (stopped) throw new DOMException("Cancelled", "AbortError");
        return response(saved);
      },
      "space/import/google",
      { open: true },
      false,
      () => {},
      controller.signal,
    );
    if (stopped) await assert.rejects(op, { name: "AbortError" });
    else assert.deepEqual(await op, saved);
  }
});

test("opening a saved drive revision only checks that copy, including on retry and cancellation", async () => {
  const controller = new AbortController();
  const copy = { id: saved.id, digest: saved.sha, samples: [{ id: "17" }, { id: "18", error: "bad" }] };
  const verified = { ...saved, reused: true };
  const paths: string[] = [];
  const open = (reply: () => Response) => openSavedCopy(async (path, body, signal) => {
    paths.push(path);
    assert.equal(signal, controller.signal);
    assert.deepEqual(body, { ticket: "fresh", id: saved.id });
    return reply();
  }, "nextcloud", "fresh", copy, false, controller.signal);
  assert.deepEqual(await open(() => paths.length === 1 ? new Response("{") : response(verified)), verified);
  assert.equal(paths.length, 2);
  for (const bad of [{ id: "x" }, { sha: "x" }, { sd: "18" }, { sd: "19" }, { reused: false }]) {
    await assert.rejects(open(() => response({ ...verified, ...bad })), /My space/);
  }
  await assert.rejects(open(() => {
    controller.abort();
    return response(verified);
  }), { name: "AbortError" });
  assert.deepEqual([...new Set(paths)], ["space/reuse/nextcloud"]);
});

test("gateway JSON errors retain chunk, sample and receipt recovery", async () => {
  const reason = "Temporary interruption";
  const chunk = "space/uploads/" + uploadId + "/8388608";
  for (const path of [chunk, "sample/id/1", "library", "space/result/ref", "space/finish/key", "space/stop/ref", "space/reuse/nextcloud"]) {
    assert.equal(retryableTransferStatus(path, 503, reason), true);
    for (const status of [401, 409, 413, 422, 429, 507]) {
      assert.equal(retryableTransferStatus(path, status, reason), false);
    }
  }
  assert.equal(retryableTransferStatus("space/import/cloud", 502, "drive_error"), false);
  assert.equal(retryableTransferStatus("space/uploads", 503, reason), false);
  const calls: string[] = [];
  const result = await uploadToSpace(
    async (path) => {
      calls.push(path);
      if (path === "space/uploads") return response({ id: uploadId });
      if (path.startsWith("space/finish/")) throw new TransferError(503, reason);
      if (path.startsWith("space/result/")) return response(saved);
      if (calls.length === 2) throw new TransferError(503, reason);
      return response({ ok: true });
    },
    new File(["ncftest"], "retry.ncf"), "", false, () => {}, new AbortController().signal,
  );
  assert.equal(result.id, saved.id);
  assert.deepEqual(calls.slice(0, 4), [
    "space/uploads", "space/uploads/" + uploadId + "/0", "space/uploads/" + uploadId + "/0",
    "space/finish/" + uploadId,
  ]);
  assert.equal(calls.length, 5);
  assert.match(calls[4], /^space\/result\//);
});

test("smaller chunks on 413 and replay after a lost acknowledgement keep offsets exact", async () => {
  const calls: number[][] = [];
  const phases: string[] = [];
  const MiB = 1024 ** 2;
  const file = new File([new Uint8Array(5 * MiB + 13)], "full.ncf");
  const result = await uploadToSpace(
    async (path, data) => {
      if (path === "space/uploads") return response({ id: uploadId });
      if (path.startsWith("space/finish/")) return response({ id: saved.id });
      assert.ok(data instanceof Blob);
      calls.push([Number(path.split("/").at(-1)), data.size]);
      if (calls.length === 1) throw new TransferError(413, "too big");
      if (calls.length === 2) throw new TypeError("network");
      return response({ ok: true });
    },
    file,
    "",
    false,
    (s) => phases.push(s.stage),
    new AbortController().signal,
  );
  assert.deepEqual(calls, [
    [0, file.size],
    [0, 4 * MiB],
    [0, 4 * MiB],
    [4 * MiB, MiB + 13],
  ]);
  assert.equal(result.id, saved.id);
  assert.equal(phases.at(-1), "indexing");
});

test("cancelled chunk upload cleans temporary bytes and never commits", async () => {
  const ctrl = new AbortController();
  const calls: string[] = [];
  await assert.rejects(
    uploadToSpace(
      async (path) => {
        calls.push(path);
        if (path === "space/uploads") return response({ id: uploadId });
        if (path.includes("/cancel/")) return response({ ok: true });
        ctrl.abort();
        throw ctrl.signal.reason;
      },
      new File(["synthetic"], "demo.ncf"),
      "",
      false,
      () => {},
      ctrl.signal,
    ),
    { name: "AbortError" },
  );
  assert.deepEqual(calls, [
    "space/uploads",
    "space/uploads/" + uploadId + "/0",
    "space/cancel/" + uploadId,
  ]);
  let attempts = 0;
  await assert.rejects(
    retryTransfer(async () => {
      attempts++;
      throw new TransferError(409, "changed");
    }),
    /changed/,
  );
  assert.equal(attempts, 1);
});
