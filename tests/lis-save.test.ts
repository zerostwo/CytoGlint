import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync } from "fflate";
import {
  lisFilename,
  lisFiles,
  lisFolderSupported,
  lisRememberedFolder,
  lisZip,
  LisSaveError,
  pickLisFolder,
  saveLisFolder,
} from "../src/lis-save.ts";

const image = (name: string) => ({ name, blob: new Blob([name]) });
const table = "标本,Mean\r\n鼠,0.00000123456789\r\n";
const files = () => lisFiles("测定", table, [image("A/one.png"), image("B/two.jpg")]);
const signal = () => new AbortController().signal;
const issue =
  (code: LisSaveError["code"], written: string[] = [], path?: string) =>
  (e: unknown) => {
    assert.ok(e instanceof LisSaveError);
    assert.equal(e.code, code);
    assert.deepEqual(e.written, written);
    if (path) assert.equal(e.path, path);
    return true;
  };

test("LIS ZIP stores UTF-8 names, exactly one CSV BOM, all image formats and unmodified values", async () => {
  const names = ["图 1.png", "A/2.jpg", "3.bmp", "4.gif", "5.tif"];
  const list = lisFiles("测定.CSV", "\uFEFF" + table, names.map(image));
  const data = await lisZip(list, signal());
  assert.equal(data.type, "application/zip");
  const entries = unzipSync(new Uint8Array(await data.arrayBuffer()));
  assert.deepEqual(Object.keys(entries), ["LIS Results/测定.csv", ...names.map((n) => "LIS Plots/" + n)]);
  assert.deepEqual(entries["LIS Results/测定.csv"], new TextEncoder().encode("\uFEFF" + table));
  for (const name of names) assert.deepEqual(entries["LIS Plots/" + name], new TextEncoder().encode(name));
  const single = await lisZip(lisFiles("A", table, []), signal());
  assert.deepEqual(Object.keys(unzipSync(new Uint8Array(await single.arrayBuffer()))), ["LIS Results/A.csv"]);
});

test("LIS names preserve image extensions, avoid device names and disambiguate case and normalization", () => {
  const long = "细胞".repeat(110);
  const names = [
    "A/CON.png",
    "A/con.png",
    "B/é.bmp",
    "B/e\u0301.bmp",
    "LPT¹/AUX .tif",
    "CONOUT$/a?b*.gif",
    long + "/" + long + ".jpeg",
  ];
  const paths = lisFiles("..\\one:two", table, names.map(image)).map((file) => file.path);
  assert.deepEqual(paths.slice(0, 7), [
    "LIS Results/_one_two.csv",
    "LIS Plots/A/_CON.png",
    "LIS Plots/A/_con_2.png",
    "LIS Plots/B/é.bmp",
    "LIS Plots/B/é_2.bmp",
    "LIS Plots/_LPT¹/_AUX.tif",
    "LIS Plots/_CONOUT$/a_b_.gif",
  ]);
  assert.ok(paths[7].endsWith(".jpeg") && new TextEncoder().encode(paths[7]).length <= 255);
  assert.equal(lisFiles("NUL.data", table, [])[0].path, "LIS Results/_NUL.data.csv");
  for (const name of ["/root.png", "../a.png", "a/  .. /b.bmp", "a//b.jpg", "C:/c.png", "x\\b.jpg", "x.exe"])
    assert.throws(() => lisFiles("A", table, [image(name)]), issue("invalid"));
});

test("LIS file preview always agrees with the planned CSV name", () => {
  for (const raw of ["", ".csv", "  ", "A.CSV", "／A", "../../", "\\0", "E:\\A\\B", "x\uD800", "CONIN$"]) {
    const display = lisFilename(raw);
    assert.ok(display.endsWith(".csv") && !/[\\/:]/.test(display));
    assert.equal(lisFiles(raw, table, [])[0].path, "LIS Results/" + display);
  }
});

test("LIS validates all paths and content before writing or zipping", async () => {
  const { folder, store } = memory();
  for (const path of ["LIS Plots/../b.png", "a.png", "LIS Plots/PRN.png", "LIS Results/second.csv"]) {
    const list = files();
    list[2].path = path;
    await assert.rejects(
      saveLisFolder(folder, list, signal(), () => {}),
      issue("invalid", [], path),
    );
    await assert.rejects(lisZip(list, signal()), issue("invalid", [], path));
  }
  assert.equal(store.size, 0);
  const list = files();
  await assert.rejects(lisZip([...list, list[2]], signal()), issue("collision"));
  assert.throws(() => lisFiles("A", table, [{ name: "x.png", blob: new Blob() }]), issue("invalid"));
  assert.throws(() => lisFiles("A", table, [image("q.png"), image("q.png/s.png")]), issue("collision"));
});

test("LIS ZIP spans chunks, responds to cancellation and rejects ZIP32 overflow before reading", async () => {
  const list = files();
  const bytes = new Uint8Array(1024 * 1024 + 31).fill(53);
  list[1].blob = new Blob([bytes]);
  const data = await lisZip(list, signal());
  assert.deepEqual(unzipSync(new Uint8Array(await data.arrayBuffer()))[list[1].path], bytes);
  const stop = new AbortController();
  const task = lisZip(list, stop.signal);
  stop.abort();
  await assert.rejects(task, issue("cancelled"));
  await assert.rejects(lisZip(list, stop.signal), issue("cancelled"));
  await assert.rejects(lisZip(Array(65535).fill(list[0]), signal()), issue("limit"));
  list[1].blob = new (class extends Blob {
    get size() {
      return 0xfffffff0;
    }
    slice(): Blob {
      assert.fail("must reject before reading");
    }
  })();
  await assert.rejects(lisZip(list, signal()), issue("limit"));
});

function memory() {
  const store = new Map<string, string | null>();
  const opened: string[] = [],
    aborted: string[] = [];
  const hooks: { write?: (path: string) => void; close?: (path: string) => void; race?: (path: string) => void } =
    {};
  const directory = (prefix: string) => ({
    async getDirectoryHandle(name: string) {
      const path = prefix + name;
      if (store.has(path) && store.get(path) !== null) throw new DOMException("", "TypeMismatchError");
      store.set(path, null);
      return directory(path + "/");
    },
    async getFileHandle(name: string, options?: { create: boolean }) {
      const path = prefix + name;
      if (store.get(path) === null) throw new DOMException("", "TypeMismatchError");
      if (!store.has(path) && !options?.create) throw new DOMException("", "NotFoundError");
      if (!store.has(path)) store.set(path, "");
      return {
        name,
        getFile: async () => new Blob([store.get(path) ?? ""]),
        async createWritable() {
          opened.push(path);
          hooks.race?.(path);
          let contents: string;
          return {
            async write(blob: Blob) {
              hooks.write?.(path);
              contents = await blob.text();
            },
            async close() {
              hooks.close?.(path);
              store.set(path, contents);
            },
            async abort() {
              aborted.push(path);
            },
          };
        },
      };
    },
  });
  return { folder: directory("") as unknown as FileSystemDirectoryHandle, store, hooks, opened, aborted };
}

test("LIS directory skips existing empty and occupied names and commits results last", async () => {
  const { folder, store, opened } = memory();
  store.set("LIS Results/测定.csv", "original");
  store.set("LIS Plots/A/one.png", "");
  store.set("LIS Plots/A/one_2.png", null);
  const list = files();
  list[2].path = "LIS Plots/A/one_3.png";
  const progress: number[][] = [];
  const pending = saveLisFolder(folder, list, signal(), (n, total) => progress.push([n, total]));
  list[2].path = "../bad";
  const saved = await pending;
  assert.deepEqual(saved, ["LIS Plots/A/one_4.png", "LIS Plots/A/one_3.png", "LIS Results/测定_2.csv"]);
  assert.deepEqual(opened, saved);
  assert.equal(store.get(saved[0]), "A/one.png");
  assert.equal(store.get(saved[1]), "B/two.jpg");
  assert.equal(store.get(saved[2]), table);
  assert.equal(store.get("LIS Results/测定.csv"), "original");
  assert.equal(store.get("LIS Plots/A/one.png"), "");
  assert.equal(store.get("LIS Plots/A/one_2.png"), null);
  assert.deepEqual(progress, [
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});

test("LIS interrupted writes return only closed files and withhold the CSV", async () => {
  for (const at of ["cancelled", "permission", "write"] as const) {
    const { folder, hooks, aborted, store } = memory();
    const [csv, first, second] = files();
    const stop = new AbortController();
    hooks.write = (path) => {
      if (path !== second.path) return;
      if (at === "cancelled") stop.abort();
      if (at === "permission") throw new DOMException("", "NotAllowedError");
    };
    hooks.close = (path) => {
      if (path === second.path && at === "write") throw new Error("output failed");
    };
    await assert.rejects(
      saveLisFolder(folder, files(), stop.signal, () => {}),
      issue(at, [first.path], second.path),
    );
    assert.deepEqual(aborted, [second.path]);
    assert.equal(store.get(first.path), "A/one.png");
    assert.ok(!store.has(csv.path));
  }
});

test("LIS directory detects a writer that committed during reservation", async () => {
  const { folder, hooks, aborted, store } = memory();
  hooks.race = (path) => store.set(path, "other contents");
  await assert.rejects(
    saveLisFolder(folder, files(), signal(), () => {}),
    issue("collision", [], files()[1].path),
  );
  assert.deepEqual(aborted, [files()[1].path]);
  assert.equal(store.get(files()[1].path), "other contents");
});

test("LIS folder reuse is explicit, same-tab only, and cancellation retains the previous choice", async () => {
  const { folder } = memory();
  assert.equal(lisFolderSupported(), false);
  assert.equal(lisRememberedFolder(), undefined);
  let calls = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      async showDirectoryPicker(options: { mode: string; id: string; startIn?: FileSystemDirectoryHandle }) {
        assert.equal(options.mode, "readwrite");
        assert.equal(options.id, "flowforge-lis");
        if (calls++) {
          assert.equal(options.startIn, folder);
          throw new DOMException("", calls === 2 ? "AbortError" : "NotAllowedError");
        }
        assert.equal(options.startIn, undefined);
        return folder;
      },
    },
  });
  try {
    assert.equal(lisFolderSupported(), true);
    assert.equal(await pickLisFolder(), folder);
    assert.equal(calls, 1);
    assert.equal(lisRememberedFolder(), folder);
    await assert.rejects(pickLisFolder(), { name: "AbortError" });
    await assert.rejects(pickLisFolder(), issue("permission"));
    assert.equal(lisRememberedFolder(), folder);
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
});
