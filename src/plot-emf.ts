import { copyBorderPadding, drawCopyBorder, type PlotFormat } from "./plot-format.ts";
import { plotLayers, type PlotSource } from "./plot-paint.ts";
import { spectrumScene } from "./spectrum-scene.ts";
import type { SpectrumData } from "./types.ts";
import { emfCanvas } from "./vector-emf-canvas.ts";

export function plotEMF(
  tile: PlotSource,
  spectrum?: SpectrumData | null,
  border?: Pick<PlotFormat, "text" | "background">,
): Blob {
  const scene = spectrum && "matches" in tile ? spectrumScene(tile, spectrum) : plotLayers(tile);
  if (!scene) throw Error("Unavailable EMF plot");
  const margin = border ? copyBorderPadding : 0;
  const width = scene.width + 2 * margin, height = scene.height + 2 * margin;
  const { writer, finish } = emfCanvas(width, height);
  if (border) {
    drawCopyBorder(writer, width, height, border);
    writer.translate(margin, margin);
  }
  for (const layer of scene.list) {
    writer.save();
    layer!.paint(writer, true);
    writer.restore();
  }
  return finish();
}
