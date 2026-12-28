import type { PlotScene } from "./plot-paint";
import { plotFont, type PlotFormat } from "./plot-format";
import { fitTitleLines } from "./fit-caption";
import { gridRows, type GridSummary } from "./bivariate-statistics";

// Freeze the table and the layers from the same accepted matrix frame.
// Replay them as one scene for clipboard PNG and both PowerPoint pictures.
export function gridStatisticsImage(scene: PlotScene, s: GridSummary, f: PlotFormat, zh: boolean): PlotScene {
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) throw Error("Canvas");
  const normal = plotFont(f),
    bold = plotFont({ ...f, bold: true });
  const line = Math.ceil(1.95 * f.size) + 2;
  const pad = Math.ceil(line * 0.55);
  const rows = gridRows(s, zh);
  const widthOf = (text: string) => measure.measureText(text).width;
  measure.font = bold;
  const panel = Math.ceil(
    Math.max(
      10 * line,
      scene.width * 0.74,
      Math.max(...rows.map((r) => widthOf(r[0]))) + Math.max(...rows.map((r) => widthOf(r[1]))) + 2 * pad,
    ),
  );
  const wrap = (s: string) => fitTitleLines(s.replace(/[\r\n\t]+/g, " "), panel - 2, widthOf);
  const head = wrap(s.sample);
  measure.font = normal;
  const notes = [
    ...wrap(s.gate),
    ...wrap(s.plot),
    ...wrap((s.plot.endsWith(" · " + s.type) ? "" : s.type + " · ") + s.mode),
  ];
  const overlay = s.overlay ? wrap(zh ? "橙色未补偿层仅供对照" : "Orange overlay excluded from counts") : [];
  const block =
    line * (head.length + notes.length + rows.length + overlay.length) + pad * (overlay.length ? 2 : 1);
  const height = Math.max(scene.height, block + 2 * pad);
  const width = scene.width + panel + 3 * pad;
  return {
    width,
    height,
    axisDescription: [scene.axisDescription, s.sample, s.gate, s.plot, s.mode].filter(Boolean).join(" · "),
    list: [
      {
        paint(ctx, printing, report) {
          ctx.fillStyle = f.background;
          ctx.fillRect(0, 0, width, height);
          for (const layer of scene.list) {
            ctx.save();
            ctx.translate(0, Math.floor((height - scene.height) / 2));
            layer.paint(ctx, printing, report);
            ctx.restore();
          }
          const start = scene.width + 2 * pad,
            top = Math.floor((height - block) / 2);
          ctx.fillStyle = f.text;
          ctx.textBaseline = "middle";
          ctx.save();
          ctx.globalAlpha = 0.22;
          ctx.fillRect(scene.width + pad, top, 1, block);
          ctx.restore();
          let y = top;
          function print(lines: string[], font: string) {
            ctx.font = font;
            ctx.textAlign = "left";
            for (const text of lines) {
              ctx.fillText(text, start, y + line / 2, panel);
              y += line;
            }
          }
          print(head, bold);
          print(notes, normal);
          y += pad;
          for (const [i, [key, value]] of rows.entries()) {
            if (!(i % 2)) {
              ctx.save();
              ctx.globalAlpha = 0.055;
              ctx.fillRect(start - 3, y, panel + 6, line);
              ctx.restore();
            }
            ctx.font = normal;
            ctx.textAlign = "left";
            ctx.fillText(key, start, y + line / 2);
            ctx.font = bold;
            ctx.textAlign = "right";
            ctx.fillText(value, start + panel, y + line / 2);
            y += line;
          }
          y += pad;
          print(overlay, normal);
        },
      },
    ],
  };
}
