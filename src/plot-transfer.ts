import type { PlotData, Workspace } from "./types";

// Only the local analysis worker opts in. Keep the same PlotData shape for
// rendering, delta reconstruction, previews, exports and older engines.
// Each block is [view index, point count, also active], followed by
// [x, y, membership, acquisition row] for each drawn event, all lossless f64.
export function restorePlotTransfer(response: Workspace | {workspace: Workspace}, buffer: Float64Array) {
  const view = "workspace" in response ? response.workspace : response;
  const invalid = () => new Error("Invalid plot transfer");
  if (!(buffer instanceof Float64Array) || !Array.isArray(view?.plot_views)) throw invalid();
  let previous = -1;
  for (let offset = 0; offset < buffer.length;) {
    const index = buffer[offset++], count = buffer[offset++], active = buffer[offset++];
    const plot = view.plot_views[index], data = plot?.data;
    if (!Number.isInteger(index) || index <= previous || !Number.isInteger(count) || count < 1 ||
        count > (buffer.length - offset) / 4 || (active !== 0 && active !== 1) ||
        data?.shown !== count || data.points?.length !== 0 || data.indices?.length !== 0 ||
        data.sample_total === undefined || !Number.isSafeInteger(data.sample_total) ||
        plot.id !== data.plot_id || plot.sample_id !== data.sample_id) throw invalid();
    previous = index;
    const points: PlotData["points"] = new Array(count);
    const indices = new Array<number>(count);
    for (let i = 0; i < count; i++) {
      const x = buffer[offset++], y = buffer[offset++], flag = buffer[offset++], row = buffer[offset++];
      if (!Number.isFinite(x) || !Number.isFinite(y) || (flag !== 0 && flag !== 1) ||
          !Number.isSafeInteger(row) || row < 0 || row >= data.sample_total) throw invalid();
      points[i] = [x, y, flag === 1];
      indices[i] = row;
    }
    data.points = points;
    data.indices = indices;
    if (active) {
      if (view.plot !== null || plot.id !== view.active_plot_id || plot.sample_id !== view.active_id) throw invalid();
      view.plot = data;
    }
  }
}
