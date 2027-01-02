// One private Analyzer per active well. No network listener and no browser-supplied
// file paths. The optimized server artifact is pinned separately from the offline worker.
import { installChannels } from "./channel-pool.mjs";
import { drawingBlocks } from "./drawing-blocks.mjs";
import { createReadStream, createWriteStream, readFileSync } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { gzipSync, createGzip, createGunzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";
const stem = process.argv[2];
const core = await import(pathToFileURL(stem + ".js").href);
const binary = readFileSync(stem + "_bg.wasm");
if (
  createHash("sha256").update(binary).digest("hex") !==
  process.argv[3]
)
  throw Error("Engine version mismatch");
const compiled = await WebAssembly.compile(binary);
const wasm = await core.default({ module_or_path: compiled });
if (core.summarize_channel) installChannels(stem, compiled);
const engine = new core.Analyzer();
let source, pack;

const projectLimit = 512 * 1024 ** 2;
const presentationLimit = 1024 ** 2;
const prefix = Buffer.from('{"flowforge_presentation":');

function checkPresentation(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== 1)
    throw Error("Invalid presentation");
}

class PresentationTooLarge extends Error {}

// Match the browser's 64-level bound. Do not scan beyond the small optional
// first field; the project following it can be hundreds of MB.
function presentationEnd(bytes, start) {
  if (bytes[start] !== 0x7b) throw Error("Invalid presentation");
  let depth = 0, quoted = false;
  const limit = Math.min(bytes.length, start + presentationLimit);
  for (let i = start; i < limit; i++) {
    const c = bytes[i];
    if (quoted) {
      if (c === 0x5c) i++; // escaped byte
      else if (c === 0x22) quoted = false;
    } else if (c === 0x22) quoted = true;
    else if (c === 0x7b || c === 0x5b) { // { or [
      if (++depth > 64) throw Error("Presentation nesting limit");
    } else if ((c === 0x7d || c === 0x5d) && --depth === 0) {
      return i + 1;
    }
  }
  throw Error("Invalid or oversized presentation");
}

function presentationPrefix(value) {
  if (value === undefined) return;
  checkPresentation(value);
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > presentationLimit) throw new PresentationTooLarge();
  presentationEnd(bytes, 0);
  return Buffer.concat([prefix, bytes, Buffer.from(",")]);
}

// Persistence boundary only. Both prefixes occupy the same bytes. Never
// reserialize event values, change a WASM pointer or duplicate a large export.
// V8 R3 rejects the web format before it can discard newer view settings.
const engineHeader = Buffer.from('{"format":"flowforge-project",');
const webHeader = Buffer.from('{"format":"flowforge-web-002",');
if (engineHeader.length !== webHeader.length) throw Error("Header size mismatch");

function takePresentation(dest) {
  const bytes = Buffer.from(
    dest.buffer, dest.byteOffset,
    Math.min(dest.byteLength, prefix.length + presentationLimit + 1 + webHeader.length),
  );
  if (!bytes.subarray(0, prefix.length).equals(prefix)) {
    if (bytes.subarray(0, webHeader.length).equals(webHeader)) engineHeader.copy(bytes);
    return;
  }
  const end = presentationEnd(bytes, prefix.length);
  if (bytes[end] !== 0x2c) throw Error("Missing project");
  const text = bytes.toString("utf8", prefix.length, end);
  checkPresentation(JSON.parse(text));
  // Erase the optional field in place. Leading JSON whitespace keeps the
  // allocation pointer and size identical for wasm-bindgen ownership.
  bytes.fill(0x20, 0, end);
  bytes[end] = 0x7b;
  if (bytes.subarray(end, end + webHeader.length).equals(webHeader))
    engineHeader.copy(bytes, end);
  return text;
}

// Internal library versions share the browser autosave codec. A tail marker
// distinguishes the lossless event block from every legacy JSON revision.
// The public JSON export keeps its original format.
const revisionMarker = Buffer.from("FFREV001");

async function saveWell(path, presentation, format, previous) {
  const header = presentationPrefix(presentation);
  const staging = format === "stage_draft";
  const binary = staging || format === "export_draft" ||
    (format === "save_well" && engine.large_ncf_revision());
  // Large exports can exceed 300 MB. Feed UTF-8 chunks into gzip and keep the
  // compressed project on the server. Recheck its size and digest at commit.
  const serialize = binary ? wasm.analyzer_export_draft : wasm.analyzer_export_project;
  const [ptr, length, error, failed] = serialize(engine.__wbg_ptr);
  if (failed) {
    const reason = wasm.__wbindgen_externrefs.get(error);
    wasm.__externref_table_dealloc(error);
    throw reason;
  }
  let dest;
  try {
    const bytes = Buffer.from(wasm.memory.buffer, ptr >>> 0, length);
    const end = binary ? length - 4 : length;
    const start = binary ? end - bytes.readUInt32LE(end) : 0;
    if (start < 0 || start % 4 || (binary && !start) ||
        !bytes.subarray(start, end).subarray(0, engineHeader.length).equals(engineHeader))
      throw Error("Unexpected engine export format");
    if (staging) {
      // The caller uploads only the small view header. Leave changed event
      // columns in the same private staging area as an ordinary autosave.
      if (start > projectLimit || end - start > 64 * 1024 ** 2)
        throw Error("Invalid draft size");
      const data = bytes.subarray(0, start);
      const sha = createHash("sha256").update(data).digest("hex");
      if (sha !== previous) await writeFile(path, data, { flag: "wx", mode: 0o600 });
      return {
        kind: "saved",
        body: Buffer.from(JSON.stringify({ source, size: start, sha, text: bytes.toString("utf8", start, end) })),
      };
    }
    webHeader.copy(bytes, start);
    // The augmented archive must still fit the existing restore ceiling.
    const extra = header ? header.length - 1 : 0;
    if (length + extra + (binary ? revisionMarker.length : 0) > projectLimit)
      throw "Project exceeds the 512 MiB restore limit.";
    if (binary) bytes.writeUInt32LE(end - start + extra, end);
    dest = createWriteStream(path, { flags: "wx", mode: 0o600 });
    function* blocks(from, to) {
      for (let i = from; i < to; i += 1024 * 1024)
        yield bytes.subarray(i, Math.min(to, i + 1024 * 1024));
    }
    async function* chunks() {
      yield* blocks(0, start);
      if (header) yield header;
      yield* blocks(start + (header ? 1 : 0), length);
      if (binary) yield revisionMarker;
    }
    await pipeline(chunks(), createGzip({ level: 1 }), dest);
  } finally {
    wasm.__wbindgen_free(ptr, length, 1);
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return {
    kind: "saved",
    body: Buffer.from(
      JSON.stringify({
        source,
        size: dest.bytesWritten,
        sha: hash.digest("hex"),
      }),
    ),
  };
}

// Only our own, SHA-verified, single-member gzip snapshots enter this path.
// Use this pinned build's wasm-bindgen bytes ABI to avoid a second 350 MB
// buffer and a further 350 MB JS string during project import.
async function restoreWell({ path, sha }) {
  const file = await open(path, "r");
  try {
    const end = (await file.stat()).size;
    const footer = Buffer.alloc(4);
    if (end < 18 || (await file.read(footer, 0, 4, end - 4)).bytesRead !== 4)
      throw Error("Missing size");
    const length = footer.readUInt32LE();
    if (length === 0 || length > projectLimit) throw Error("Invalid size");
    const ptr = wasm.__wbindgen_malloc(length, 1) >>> 0;
    const dest = new Uint8Array(wasm.memory.buffer, ptr, length);
    const hash = createHash("sha256");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let n = 0;
    const stream = file.createReadStream({ start: 0, autoClose: false });
    stream.on("data", (chunk) => hash.update(chunk));
    await pipeline(
      stream,
      createGunzip({ chunkSize: 256 * 1024 }),
      async (chunks) => {
        for await (const chunk of chunks) {
          if (n + chunk.length > length) throw Error("Excess data");
          dest.set(chunk, n);
          n += chunk.length;
        }
      },
    );
    if (n !== length || hash.digest("hex") !== sha)
      throw Error("Incorrect version data");
    const frame = Buffer.from(dest.buffer, dest.byteOffset, dest.length);
    const binary = frame.subarray(-revisionMarker.length).equals(revisionMarker);
    const textEnd = binary ? length - revisionMarker.length - 4 : length;
    const textStart = binary ? textEnd - frame.readUInt32LE(textEnd) : 0;
    if (textStart < 0 || textStart % 4 || (binary && !textStart)) throw Error("Invalid event frame");
    const text = frame.subarray(textStart, textEnd);
    // Validate UTF-8 before passing string bytes to wasm-bindgen. The event
    // payload preceding a draft is arbitrary binary and must stay untouched.
    for (let i = 0; i < text.length; i += 256 * 1024)
      decoder.decode(text.subarray(i, i + 256 * 1024), { stream: true });
    decoder.decode();
    const presentation = takePresentation(text);
    // analyzer_import_project takes ownership of its input allocation, just
    // as in flow_core.js. Free only the returned string. A failed import
    // always retires the whole process.
    const restore = binary ? wasm.analyzer_import_revision : wasm.analyzer_import_project;
    const [out, size, , failed] = restore(engine.__wbg_ptr, ptr, length);
    if (failed) throw Error("Invalid project");
    try {
      return {
        json: decoder.decode(new Uint8Array(wasm.memory.buffer, out >>> 0, size)),
        presentation,
      };
    } finally {
      wasm.__wbindgen_free(out, size, 1);
    }
  } finally {
    await file.close();
  }
}

// Same pure dispatcher and JSON round trip as resolving the slider one
// position at a time. A rejected step leaves previous_percent untouched.
function resolveBatch({ values, interaction, plot_id, source, target }) {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > 32 ||
    !values.every(Number.isFinite) ||
    !Number.isFinite(interaction?.previous_percent)
  )
    throw Error("Invalid slider positions");
  let previous = interaction.previous_percent;
  const outcomes = values.map((percent) => {
    try {
      const json = engine.dispatch_delta(
        "resolve_quick_compensation",
        JSON.stringify({
          source,
          target,
          percent,
          plot_id,
          interaction: { ...interaction, previous_percent: previous },
        }),
      );
      const result = JSON.parse(json);
      if (!Number.isFinite(result.percent)) throw Error("Invalid result");
      previous = result.percent;
      return { value: result };
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) throw error;
      return {
        error:
          typeof error === "string"
            ? error.slice(0, 512)
            : "Could not resolve compensation.",
      };
    }
  });
  return JSON.stringify(outcomes);
}

function qcCheck(valid) {
  if (!valid) throw Error("Invalid original acquisition or QC result");
}

// Only the CLI's FCS3.1 writer feeds this path. It escapes delimiters by
// doubling them and writes both NCF identifiers to the primary TEXT segment.
// The public sample details command intentionally hides internal keywords.
function verifyAcquisition(bytes, m) {
  const end = Number(bytes.toString("ascii", 18, 26)) + 1;
  qcCheck(
    bytes.toString("ascii", 0, 6) === "FCS3.1" &&
    Number(bytes.toString("ascii", 10, 18)) === 58 &&
    Number.isInteger(end) && end > 58 && end <= 58 + 16 * 1024 ** 2 &&
    end + m.events * m.channels.length * 4 === bytes.length,
  );
  const text = bytes.toString("latin1", 58, end);
  const delimiter = text[0];
  const fields = text.replaceAll(delimiter + delimiter, "\0").split(delimiter);
  qcCheck(fields[0] === "" && fields.at(-1) === "" && fields.length % 2 === 0);
  const ids = new Map();
  for (let i = 1; i < fields.length - 1; i += 2) {
    if (fields[i] === "FLOWFORGE_NCF_SD" || fields[i] === "FLOWFORGE_NCF_SC") {
      qcCheck(!ids.has(fields[i]));
      ids.set(fields[i], fields[i + 1]);
    }
  }
  qcCheck(ids.get("FLOWFORGE_NCF_SD") === m.source.sample && ids.get("FLOWFORGE_NCF_SC") === m.sc);
}

// Mirror qc-history.ts makeQcEntry on the server. Check every half-open
// range against its windows before discarding all per-event information.
function qcSummary(sample, channels, options, report) {
  const { events } = sample;
  const { method, windows, reason_ranges: ranges } = report;
  const width = options.window;
  qcCheck(
    method === "smartqc-window-v1" && report.basis === "original" &&
    report.sample_id === sample.id && report.events === events &&
    isDeepStrictEqual(report.input, options) &&
    Array.isArray(windows) && windows.length === Math.floor(events / width) &&
    Array.isArray(ranges) && ranges.length <= events,
  );
  const signals = options.channels.map((index) => ({ index, flagged: 0 }));
  const flags = new Uint8Array(windows.length);
  let rateWindows = 0, signalEvents = 0, rateEvents = 0;
  for (const [i, w] of windows.entries()) {
    qcCheck(
      w.start === i * width && w.end === (i + 1 === windows.length ? events : (i + 1) * width) &&
      Array.isArray(w.channels) && w.channels.length === signals.length &&
      typeof w.rate_flag === "boolean",
    );
    if (options.time === null) qcCheck(w.rate === null && !w.rate_flag);
    else qcCheck(w.rate === null ? w.rate_flag : Number.isFinite(w.rate) && w.rate > 0);
    if (w.rate_flag) {
      rateWindows++;
      rateEvents += w.end - w.start;
      flags[i] |= 8;
    }
    for (const [j, c] of w.channels.entries()) {
      qcCheck(c.channel === signals[j].index && typeof c.flagged === "boolean");
      if (c.flagged) {
        signals[j].flagged++;
        flags[i] |= 4;
      }
    }
    if (flags[i] & 4) signalEvents += w.end - w.start;
  }
  let flagged = 0, previous = 0;
  const reasons = [0, 0, 0, 0];
  for (const range of ranges) {
    qcCheck(Array.isArray(range) && range.length === 3 && range.every(Number.isSafeInteger));
    const [a, b, mask] = range;
    qcCheck(a >= previous && a < b && b <= events && mask >= 1 && mask <= 15);
    previous = b;
    flagged += b - a;
    for (let i = 0; i < 4; i++) if (mask & (1 << i)) reasons[i] += b - a;
    for (let pos = a; pos < b;) {
      const i = Math.min(windows.length - 1, Math.floor(pos / width));
      qcCheck((mask & 12) === flags[i]);
      pos = windows[i].end;
    }
  }
  qcCheck(
    reasons[2] === signalEvents && reasons[3] === rateEvents &&
    isDeepStrictEqual(report.reason_counts, reasons) &&
    report.flagged === flagged && report.good === events - flagged,
  );
  return {
    method, events, good: report.good, flagged, reasons, windows: windows.length,
    rateWindows: options.time === null ? null : rateWindows, options, channels, signals,
  };
}

function previewOriginal(m) {
  const bytes = readFileSync(m.path);
  verifyAcquisition(bytes, m);
  const workspace = JSON.parse(engine.import_fcs("acquisition.fcs", bytes));
  const [sample] = workspace.samples;
  qcCheck(
    workspace.samples.length === 1 && sample.id === workspace.active_id &&
    sample.events === m.events && m.events >= 400 && m.events <= 100_000_000,
  );
  const channels = (sample.source_original_channels ?? sample.original_channels)
    .map(({ name, label, range }) => ({ name, label, range }));
  qcCheck(channels.length > 0 && channels.length <= 1024 && channels.length === m.channels.length);
  for (const [i, c] of channels.entries()) {
    for (const value of [c.name, c.label]) {
      qcCheck(typeof value === "string" && Buffer.byteLength(value) <= 4096 &&
        !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value));
    }
    qcCheck(c.name.trim() && c.name === m.channels[i] && Number.isFinite(c.range) && c.range > 0);
  }
  // Match smart-preview.ts qcDefaults, never the saved well's working basis.
  const time = channels.findIndex((c) => /^time$/i.test(c.name.trim()));
  const input = {
    channels: channels.map((_, i) => i).filter((i) => i !== time),
    time: time < 0 ? null : time,
    window: Math.max(50, Math.min(500, Math.floor(m.events / 10))),
    threshold: 6,
  };
  qcCheck(input.channels.length > 0);
  const report = JSON.parse(engine.dispatch_delta("smart_qc_preview", JSON.stringify({ input })));
  const summary = qcSummary(sample, channels, input, report);
  const body = Buffer.from(JSON.stringify({ source: m.source, summary }));
  qcCheck(body.length <= 1024 ** 2);
  return { kind: "json", body };
}

async function execute(m) {
  const start = performance.now();
  let json, presentation;
  if (m.op === "qc-preview" && !source) return previewOriginal(m);
  if (m.op === "open" && !source) {
    const bytes = readFileSync(m.path);
    json = engine.import_ncf_review(m.name, bytes, JSON.stringify(m.spec));
    source = m.source;
  } else if (m.op === "restore" && !source) {
    if (m.acquisition) engine.stage_acquisition_limits(readFileSync(m.acquisition));
    ({ json, presentation } = await restoreWell(m));
    source = m.source;
  } else if (!source) throw Error("Missing source");
  else if (m.op === "save") return saveWell(m.path, m.presentation, m.format, m.previous);
  else if (m.op === "run") {
    const { command: c, payload: p } = m;
    if (c === "export_event_selection") {
      return { kind: "export", body: engine.export_event_selection(JSON.stringify(p ?? {})) };
    }
    if (c === "export_post_gain_events") {
      return { kind: "export", body: engine.export_post_gain_events(JSON.stringify(p ?? {})) };
    }
    if (c === "export_events" || c === "export_raw_events") {
      if (!["csv", "fcs"].includes(p?.format) || typeof p?.gated !== "boolean")
        throw Error("Invalid export options");
      const arr =
        c === "export_events"
          ? engine.export_events(p.format, p.gated)
          : engine.export_raw_events(p.format, p.gated);
      return { kind: "export", body: arr };
    }
    // No user input selects a Node method. The remaining commands are parsed
    // exclusively by the existing Wasm session dispatcher.
    json =
      c === "resolve_quick_batch"
        ? resolveBatch(p)
        : engine.dispatch_delta(c, JSON.stringify(p ?? {}));
  } else throw Error("Unknown operation");
  // Add just the timing field. Preserve every Rust coordinate/statistic literal.
  if (
    json.startsWith("{") &&
    json.includes('"samples":') &&
    json.includes('"plot_views":')
  ) {
    json = json.replace(
      '"elapsed_ms":0,',
      '"elapsed_ms":' + (performance.now() - start) + ",",
    );
  }
  if (m.frames && !pack) pack = drawingBlocks(m.frames);
  // Keep opaque UI keys (including "points" and "indices") out of the
  // drawing dictionary. Both wire versions accept an ordinary JSON opener;
  // changed plots start their shared block history on the next response.
  if (presentation !== undefined) {
    if (!json.startsWith("{")) throw Error("Invalid workspace");
    json = prefix.toString() + presentation + "," + json.slice(1);
  } else if (pack) json = pack(json);
  const data = Buffer.from(json);
  if (data.length > 64 * 1024 ** 2) process.exit(2); // Do not reuse a lost delta baseline.
  return data.length < 2048
    ? { kind: "json", body: data }
    : { kind: "gzip", body: gzipSync(data, { level: 1 }) };
}
const input = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
  terminal: false,
});
for await (const line of input) {
  let result;
  try {
    result = await execute(JSON.parse(line));
    if (result.body.length > 512 * 1024 ** 2)
      throw Error("Export exceeds transport budget");
  } catch (err) {
    // A trapped engine cannot safely continue; let the supervisor retire it.
    if (err instanceof WebAssembly.RuntimeError) process.exit(2);
    result = {
      status: err instanceof PresentationTooLarge ? 413 : 422,
      kind: "error",
      body: Buffer.from(
        typeof err === "string"
          ? err.slice(0, 512)
          : "The analysis could not be completed.",
      ),
    };
  }
  const { status = 200, kind, body } = result;
  process.stdout.write(
    JSON.stringify({ status, kind, size: body.length }) + "\n",
  );
  if (!process.stdout.write(body)) await once(process.stdout, "drain");
}
engine.free();
