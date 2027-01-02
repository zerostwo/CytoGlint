import {spaceFetch} from "./space-context.ts";
// Only activation identifiers and commands cross the server boundary. Sequence
// numbers are per well. A retry reuses the exact same request, never a new edit.
import { libraryLabel } from "./library-labels";
import { decodeDrawings } from "./drawing-blocks";
export type ComputeSource = {
  key: string;
  sd: string;
  sha: string;
  revision?: string;
};
export const computeHeaders = {
  "Content-Type": "application/json",
  "X-FlowForge": "1",
};

// Only a rejected open can switch engines. A command on an existing
// server session must never be repeated against a fresh browser engine.
export class ComputeCapacity extends Error {}

async function problem(res: Response) {
  if (res.status === 507) return new Error(libraryLabel("服务器剩余空间不足。"));
  const text = (await res.json().catch(() => null))?.error;
  return new Error(
    text ||
      (
        {
          401: "Your sign-in has expired. Sign in and reopen the well.",
          409: "The source or analysis has changed. Reopen the well.",
          410: "Session closed. Reopen the well from the library or your last saved version.",
          413: "This request exceeds the analysis size limit.",
          422: "Could not verify this acquisition for server analysis.",
          429: "Server capacity reached. Close an unused analysis tab and retry.",
        } as Record<number, string>
      )[res.status] ||
      "Server analysis failed (" + res.status + ").",
  );
}

export class Compute {
  session = "";
  private sequence = 0;
  private decode = decodeDrawings();
  private interrupted = false;
  async open(source: ComputeSource) {
    const res = await spaceFetch("/api/compute/open", {
      method: "POST",
      headers: { ...computeHeaders, "X-Flow-Drawings": "v2" },
      body: JSON.stringify(source),
    });
    if (res.status === 429) throw new ComputeCapacity((await problem(res)).message);
    if (!res.ok) throw await problem(res);
    this.session = res.headers.get("X-Flow-Session") || "";
    if (!/^[a-f0-9]{32}$/.test(this.session))
      throw Error("Missing analysis session");
    return this.decode(await res.json());
  }
  async run(command: string, payload: unknown) {
    if (this.interrupted)
      throw Error(
        "The previous command could not be confirmed. Reopen the well before continuing.",
      );
    const seq = this.sequence + 1;
    const body = JSON.stringify({ sid: this.session, seq, command, payload });
    const large = [
      "export_events",
      "export_raw_events",
      "export_event_selection",
      "export_post_gain_events",
      "export_project",
      "export_draft",
    ].includes(command);
    for (let attempt = 0; ; attempt++) {
      let res: Response | undefined;
      try {
        res = await spaceFetch("/api/compute/run", {
          method: "POST",
          headers: computeHeaders,
          body,
        });
        const ack = res.headers.get("X-Flow-Sequence");
        if (ack === String(seq)) this.sequence = seq;
        if (!res.ok) {
          if ([401, 409, 410, 502, 503, 504].includes(res.status) && !ack)
            this.interrupted = true;
          throw await problem(res);
        }
        if (ack !== String(seq)) {
          this.interrupted = true;
          throw Error("Invalid response sequence. Reopen the well.");
        }
        if (command === "export_project" || command === "export_draft") return await res.blob();
        if (large) return new Uint8Array(await res.arrayBuffer());
        return this.decode(await res.json());
      } catch (e) {
        if ((res && !res.ok) || this.interrupted) throw e;
        if (attempt === 0 && !large && command !== "save_well" && command !== "stage_draft") continue;
        // A truncated reply must never advance the plot delta decoder.
        if (!large || !res) this.interrupted = true;
        throw Error(
          command === "save_well"
            ? "Save status unknown. Check Saved versions before retrying."
            : "Connection interrupted. Reopen the well if the session has closed.",
        );
      }
    }
  }
}
