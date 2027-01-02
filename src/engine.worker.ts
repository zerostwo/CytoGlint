/// <reference lib="webworker" />
// Hosted wells use a serialized remote session. Local and offline analyses
// still own event columns in this worker.
import { ENGINE_VERSION } from "./engine-version.ts";
import { fcsSha256 } from "./fcs-fingerprint.ts";
import { reviewBytes } from "./ncf-data";
import type { WellModule } from "./well-cache";
import { Compute, ComputeCapacity } from "./compute";
import { RemovalTransaction } from "./removal-transaction";
import { prepareSampleTransfer } from "./sample-transfer-transaction";
import { withPlannedNotes } from "./sample-removal";
import { MatrixImportReview } from "./matrix-import";
type Engine = {
  free: () => void;
  begin_plot_transfer?: () => void;
  take_plot_transfer?: () => Float64Array<ArrayBuffer>;
  import_ncf_review: (name: string, bytes: Uint8Array, spec: string) => string;
  dispatch_delta?: (command: string, payload: string) => string;
  dispatch_interactive?: (command: string, payload: string) => string;
  dispatch: (command: string, payload: string) => string;
  stage_ncf: (name:string, bytes:Uint8Array, record:string) => void;
  append_raw_ncf: (name:string, bytes:Uint8Array, record:string) => string;
  finish_ncf: (placement:string, start:number) => string;
  stage_fcs: (name: string, bytes: Uint8Array) => void;
  clear_staged: () => void;
  finish_fcs: () => string;
  finish_control_fcs: () => string;
  finish_organized: (placement: string) => string;
  import_fcs: (name: string, bytes: Uint8Array) => string;
  export_events: (format: string, gated: boolean) => Uint8Array;
  export_event_selection: (payload: string) => Uint8Array;
  export_post_gain_events: (payload: string) => Uint8Array;
  export_raw_events: (format: string, gated: boolean) => Uint8Array;
  export_project: () => string;
  large_ncf_revision: () => boolean;
  export_draft: () => Uint8Array<ArrayBuffer>;
  import_draft: (text: string, bytes: Uint8Array) => string;
  import_project: (text: string) => string;
};
let analyzer: Engine;
let memory: WebAssembly.Memory | undefined;
let createEngine: () => Engine;
const removals = new RemovalTransaction<Engine>();
const matrixImport = new MatrixImportReview();
let sourceWell = false;
let remote: Compute | undefined;
async function initialize(review: boolean, cached?: WellModule) {
  const url = new URL(
    `${import.meta.env.BASE_URL}wasm/${ENGINE_VERSION}/flow_core.js`,
    self.location.origin,
  ).href;
  // Request both pinned resources together on the first local analysis.
  // Library browsing and server-only sessions still need neither resource.
  const shared = review && cached?.version === ENGINE_VERSION ? cached.compiled : undefined;
  const [module, binary] = await Promise.all([
    import(/* @vite-ignore */ url),
    shared ?? fetch(new URL("flow_core_bg.wasm", url)),
  ]);
  // Private hosted assets are no-store. Keep just the compiled code in
  // this tab, with a fresh WASM instance and event memory in every worker.
  const compile = review && binary instanceof Response && binary.ok &&
    binary.headers.get("Content-Type") === "application/wasm" &&
    typeof WebAssembly.compileStreaming === "function";
  const input = compile ? await WebAssembly.compileStreaming(binary) : binary;
  memory = (await module.default({module_or_path:input})).memory;
  if (compile) {
    try { self.postMessage({wellModule:{version:ENGINE_VERSION,compiled:input}}); }
    catch { /* Module cloning is optional. Continue with this worker. */ }
  }
  createEngine = () => new module.Analyzer();
  analyzer = createEngine();
}
// Preserve command ordering even while the network is awaiting a response.
let pending = Promise.resolve();
self.onmessage = (event: MessageEvent) => {
  pending = pending.then(() => analyze(event));
};
async function analyze(event: MessageEvent) {
  const { id, command, payload } = event.data;
  let takePlots: (() => Float64Array<ArrayBuffer>) | undefined;
  try {
    // A later write, owner change or second import invalidates staged files.
    if (!["matrix_commit","matrix_discard","preview_gate","view","sample_details","export_project","export_draft","export_revision"].includes(command))
      matrixImport.discard();
    if ((remote || sourceWell) && command.startsWith("matrix_"))
      throw Error("Unsupported event source.");
    if (command === "import_ncf_review" && payload.compute) {
      remote = new Compute();
      const result = await remote.open(payload.compute);
      self.postMessage({ id, result, action: command, sid: remote.session });
      return;
    }
    if ((remote || sourceWell) && command.startsWith("removal_"))
      throw Error("Unsupported event source.");
    if (remote) {
      const result = await remote.run(command, payload);
      if (result instanceof Uint8Array)
        self.postMessage({ id, result }, [result.buffer]);
      else self.postMessage({ id, result, action: command });
      return;
    }
    if (!analyzer) await initialize(command === "import_ncf_review", event.data.wellModule);
    const start = performance.now();
    // Keep transactions which may stage or switch analyzers on the ordinary
    // self-contained JSON protocol. Only one command can own this buffer.
    if (event.data.transferPlots && analyzer.begin_plot_transfer && analyzer.take_plot_transfer &&
        !command.startsWith("removal_") && !command.startsWith("matrix_") &&
        !command.startsWith("export_") && !command.startsWith("stage_") &&
        !payload?.placement?.planned && command !== "paste_sample_events") {
      analyzer.begin_plot_transfer();
      takePlots = analyzer.take_plot_transfer.bind(analyzer);
    }
    let result: unknown;
    // Hash the same bytes supplied to the engine, once, before the File can
    // change on disk. Only successful FCS imports publish these receipts.
    const receipts: {sha256:string;bytes:number}[] = [];
    async function acquisition(bytes: Uint8Array<ArrayBuffer>) {
      if (payload.fingerprint) receipts.push({sha256: await fcsSha256(bytes), bytes: bytes.length});
      return bytes;
    }
    if (command === "matrix_preview") {
      const reader = new FileReaderSync();
      result = matrixImport.prepare(analyzer,createEngine,payload.token,payload.input,
        file => new Uint8Array(reader.readAsArrayBuffer(file)));
    } else if (command === "matrix_commit") {
      result = matrixImport.commit(analyzer,payload.token,payload.ids);
    } else if (command === "matrix_discard") {
      matrixImport.discard(payload.token);
      result = true;
    } else if (command === "removal_prepare_sample_transfer") {
      result = prepareSampleTransfer(removals, analyzer, createEngine, payload);
    } else if (command === "removal_prepare") {
      result = removals.prepare(analyzer, createEngine, payload);
    } else if (command === "removal_discard") {
      removals.discard(payload.token);
      result = true;
    } else if (command === "removal_switch") {
      const next = removals.switch(analyzer, payload.token, payload.direction);
      analyzer = next.engine;
      result = next.view;
    } else if (command === "import_ncf_review") {
      const { tube, file, packed } = payload;
      const bytes = payload.bytes
        ? new Uint8Array(payload.bytes)
        : await reviewBytes(tube, file, packed);
      const decoded = performance.now();
      result = JSON.parse(
        analyzer.import_ncf_review(
          tube.name + " · " + tube.well + " · SD " + tube.id,
          bytes,
          JSON.stringify(tube.spec),
        ),
      );
      sourceWell = true;
      (result as Record<string, unknown>).decode_ms = decoded - start;
    } else if (command === "stage_ncf") {
      analyzer.stage_ncf(payload.name, new Uint8Array(payload.bytes), JSON.stringify(payload.record));
      result = true;
    } else if (command === "finish_ncf") {
      result = JSON.parse(analyzer.finish_ncf(JSON.stringify({paths:payload.paths}), payload.start));
    } else if (command === "append_raw_ncf") {
      result = JSON.parse(analyzer.append_raw_ncf(payload.name, new Uint8Array(payload.bytes), JSON.stringify(payload.record)));
    } else if (command === "import_fcs_batch") {
      // Read one file at a time. The pending queue serializes commands even
      // while the worker awaits each receipt, before staging that file.
      const reader = new FileReaderSync();
      try {
        for (const file of payload.files as File[]) {
          try {
            analyzer.stage_fcs(
              file.name,
              await acquisition(new Uint8Array(reader.readAsArrayBuffer(file))),
            );
          } catch (error) {
            throw Error(file.name + " · " + String(error));
          }
        }
        result = payload.placement?.planned
          ? withPlannedNotes(analyzer, payload.placement.planned, planned =>
              JSON.parse(analyzer.finish_organized(JSON.stringify({...payload.placement, planned}))))
          : JSON.parse(payload.placement
              ? analyzer.finish_organized(JSON.stringify(payload.placement))
              : payload.controls === true ? analyzer.finish_control_fcs() : analyzer.finish_fcs());
      } finally {
        analyzer.clear_staged();
      }
    } else if (command === "import_fcs")
      result = JSON.parse(
        analyzer.import_fcs(payload.name, await acquisition(new Uint8Array(payload.bytes))),
      );
    else if (command === "paste_sample_events" && payload.slot?.note)
      result = withPlannedNotes(analyzer, [payload.slot], ([slot]) =>
        JSON.parse(analyzer.dispatch("paste_sample_events", JSON.stringify({...payload, slot}))));
    else if (command === "export_event_selection")
      result = analyzer.export_event_selection(JSON.stringify(payload));
    else if (command === "export_post_gain_events")
      result = analyzer.export_post_gain_events(JSON.stringify(payload));
    else if (command === "export_raw_events")
      result = analyzer.export_raw_events(payload.format, payload.gated);
    else if (command === "export_events")
      result = analyzer.export_events(payload.format, payload.gated);
    else if (command === "export_draft" || (command === "export_revision" && analyzer.large_ncf_revision())) {
      const bytes=analyzer.export_draft();
      const end=bytes.byteLength-4;
      const offset=end-new DataView(bytes.buffer,bytes.byteOffset).getUint32(end,true);
      if(offset<0 || offset%4)throw Error("Invalid autosave frame");
      const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(offset,end));
      const data=bytes.subarray(0,offset);
      if(command==="export_revision"){
        self.postMessage({id,result:{text,events:data}},[bytes.buffer]);
        return;
      }
      const digest=await fcsSha256(data);
      // Only transfer event data across the worker boundary when it changed.
      const events=digest===payload.previous?undefined:data;
      self.postMessage({id,result:{text,events,digest}},events?[bytes.buffer]:[]);
      return;
    }
    else if (command === "import_draft") {
      result=JSON.parse(analyzer.import_draft(payload.text,new Uint8Array(payload.bytes)));
      sourceWell=false;
    }
    else if (command === "export_project" || command === "export_revision") result = analyzer.export_project();
    else if (command === "import_project") {
      result = JSON.parse(analyzer.import_project(payload.text));
      sourceWell = false;
    }
    else {
      const json = JSON.stringify(payload ?? {});
      const dispatch =
        analyzer.dispatch_delta ??
        analyzer.dispatch_interactive ??
        analyzer.dispatch;
      result = JSON.parse(dispatch.call(analyzer, command, json));
    }
    if (result && typeof result === "object" && "plot_views" in result &&
        !["removal_switch", "preview_gate", "view", "select_gate", "activate_plot", "select_sample"].includes(command))
      removals.changed();
    if (result && typeof result === "object" && "samples" in result)
      (result as Record<string, unknown>).elapsed_ms =
        performance.now() - start;
    if (result instanceof Uint8Array) {
      const bytes = result.slice();
      self.postMessage({ id, result: bytes }, [bytes.buffer]);
    } else {
      const plots = takePlots?.();
      takePlots = undefined;
      const message = { id, result, action: command, receipts, removalToken:removals.token,
        heapBytes: sourceWell ? memory?.buffer.byteLength : undefined };
      if (plots?.length) self.postMessage({ ...message, plots }, [plots.buffer]);
      else self.postMessage(message);
    }
  } catch (e) {
    self.postMessage({
      id,
      error: e instanceof Error ? e.message : String(e),
      capacity: e instanceof ComputeCapacity,
      sid: remote?.session,
    });
  } finally {
    takePlots?.();
  }
}
