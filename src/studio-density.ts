// Projected positions and their original density cells are recorded together.
// Binning, clipping, logarithmic normalization and membership stay with Plot.
export function studioDots(capacity: number) {
  const xy = new Float32Array(capacity * 2);
  const cells = new Uint32Array(capacity);
  let count = 0;
  return {
    add(x: number, y: number, cell: number) {
      xy[2 * count] = x;
      xy[2 * count + 1] = y;
      cells[count++] = cell;
    },
    paint(ctx: CanvasRenderingContext2D, bins: Uint32Array, max: number,
          ramp: readonly string[], width: number, dark: boolean) {
      // Batch paths in ascending density to avoid per-event fill calls.
      const colors = new Uint8Array(bins.length);
      const scale = (ramp.length - 1) / Math.log1p(max);
      for (let i = 0; i < bins.length; i++)
        if (bins[i]) colors[i] = Math.round(Math.log1p(bins[i]) * scale);
      const buckets = ramp.map(() => [] as number[]);
      for (let i = 0; i < count; i++) buckets[colors[cells[i]]].push(i);
      const size = Math.max(0.48, Math.min(1.42, width / 243));
      buckets.forEach((bucket, k) => {
        if (!bucket.length) return;
        const ratio = k / (ramp.length - 1);
        const radius = size * (0.79 + ratio * 0.25);
        ctx.fillStyle = ramp[k];
        ctx.globalAlpha = dark ? 0.77 + 0.22 * ratio : 0.81 + 0.18 * ratio;
        for (let i = 0; i < bucket.length; i += 1024) {
          ctx.beginPath();
          const end = Math.min(i + 1024, bucket.length);
          for (let j = i; j < end; j++) {
            const offset = bucket[j] * 2, x = xy[offset], y = xy[offset + 1];
            ctx.moveTo(x + radius, y);
            ctx.arc(x, y, radius, 0, 2 * Math.PI);
          }
          ctx.fill();
        }
      });
    },
  };
}
