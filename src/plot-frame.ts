import { textStyle, type PlotFormat } from "./plot-format.ts";

// Keep the data region square. Captions and tick labels need different margins
// above, below and to the left, so the exported image may be rectangular.
export function plotFrame<T extends { width: number; height: number }>(
  box: T,
  appearance: PlotFormat,
  axes: boolean,
  compact: boolean,
) {
  const xCaption = textStyle(appearance, "xLabel"),
    yCaption = textStyle(appearance, "yLabel");
  const xNumbers = textStyle(appearance, "xTicks"),
    yNumbers = textStyle(appearance, "yTicks");
  const extra = Math.max(
    0,
    Math.max(xCaption.size, yCaption.size, xNumbers.size, yNumbers.size) - 9,
  );
  // A 185px child tile has 144px below the title and population. Trim
  // the bottom gutter first so its data square stays as large as its
  // parent's (98px), retaining the full 10px top rail for compensation.
  const trim = axes && compact ? Math.min(6, Math.max(0, 150 - box.height)) : 0;
  const pad = compact
    ? {
        left: 66 + extra * 2,
        right: 19,
        top: 10 + extra,
        bottom: 42 + extra * 3 - trim,
      }
    : { left: 70 + extra * 2, right: 28, top: 24, bottom: 58 + extra * 3 };
  const side = Math.max(
    1,
    Math.floor(
      Math.min(
        box.width - pad.left - pad.right,
        box.height - pad.top - pad.bottom,
      ),
    ),
  );
  const size = axes
    ? {
        ...box,
        width: side + pad.left + pad.right,
        height: side + pad.top + pad.bottom,
      }
    : box;
  return { xCaption, yCaption, xNumbers, yNumbers, extra, pad, size };
}

// The matrix owns a square tile. Keep its canvas size unchanged so that
// scaling the thumbnail does not stretch either events or axis controls.
// The raw overlay and the pointer targets must use the very same crop.
export function thumbnailFrame<T extends { width: number; height: number }>(
  box: T,
  appearance: PlotFormat,
) {
  const frame = plotFrame(box, appearance, false, false);
  const { left, top, bottom } = frame.pad;
  // Keep all of the Y label gutter. Edge tick labels already align inward.
  const side = Math.max(1, Math.min(box.width - left - 12, box.height - top - bottom));
  return {
    ...frame,
    pad: { left, top, right: box.width - left - side, bottom: box.height - top - side },
  };
}
