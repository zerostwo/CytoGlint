import test from 'node:test';
import assert from 'node:assert/strict';
import { plotUpdates } from '../src/plot-updates.ts';
import { paintLayer, plotLayers } from "../src/plot-paint.ts";
import type { Workspace } from '../src/types';

const drawing = () => ({
  sample_id: 's', plot_id: 'p', points: [[0, 0, true], [1, 2, false]], indices: [4, 9],
});
function response(data: unknown, sample = 's') {
  return {
    active_id: sample,
    active_plot_id: 'p',
    plot: { reuse_plot: true },
    plot_views: [{ id: 'p', sample_id: sample, data }],
  } as unknown as Workspace;
}

test('plot reuse preserves coordinates and snapshot immutability across changes', () => {
  const complete = plotUpdates();
  const original = drawing();
  complete(response(original));
  const reuse = response({ reuse_plot: true });
  complete(reuse);
  assert.equal(reuse.plot, original);
  const highlighted = response({ reuse_plot: true, membership: '11' });
  complete(highlighted);
  assert.equal(highlighted.plot, highlighted.plot_views[0].data);
  assert.equal(highlighted.plot?.points[0], original.points[0]);
  assert.deepEqual(highlighted.plot?.points[1], [1, 2, true]);
  assert.equal(highlighted.plot?.indices, original.indices);
  assert.deepEqual(original, drawing());
  const unchanged = response({ reuse_plot: true, membership: '11' });
  complete(unchanged);
  assert.equal(unchanged.plot, highlighted.plot);
});

test('plot deltas fail closed on missing, stale, cross-sample or malformed data', () => {
  const complete = plotUpdates();
  const marker = {reuse_plot: true};
  assert.throws(() => complete(response(marker)));
  complete(response(drawing()));
  assert.throws(() => complete(response(marker, 'other')));
  for (const membership of ['1', '2x', null]) {
    assert.throws(() => complete(response({...marker, membership})));
  }
  complete({plot_views: []} as unknown as Workspace);
  assert.throws(() => complete(response(marker)));
});

test('gate previews share the accepted drawing baseline without consuming it', () => {
  const complete = plotUpdates();
  const original = drawing();
  complete(response(original));
  const preview = response({reuse_plot:true,membership:'01'});
  complete(preview, false);
  assert.deepEqual(preview.plot?.points.map(point=>point[2]),[false,true]);
  complete(response({...drawing(), points:[]}),false);
  const next = response({reuse_plot:true});
  complete(next,false);
  assert.equal(next.plot,original);
  const accepted = response({reuse_plot:true});
  complete(accepted);
  assert.equal(accepted.plot,original);
});


test("fresh previews and plot additions preserve identical pixels but never stale data, styles, geometry or exports", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 1 } });
  try {
    const context = { save() {}, restore() {}, setTransform() {}, clearRect() {} };
    const canvas = () => ({width: 0, height: 0, getContext: () => context}) as unknown as HTMLCanvasElement;
    const base = canvas(), overlay = canvas();
    const tile = { matches: () => false, querySelectorAll: () => [base, overlay] } as unknown as Element;
    const calls: string[] = [];
    const options = {};
    let updates = 0;
    function draw(data: object, color = "blue", width = 220, motion?: object) {
      const n = ++updates;
      paintLayer(base, { width, height: 220 }, (_, print) => calls.push((print ? "export" : "draw") + n),
        "Axis " + n, undefined, { data, inputs: [options, color, motion] });
    }
    draw(drawing());
    draw(drawing());
    paintLayer(overlay, {width: 220, height: 220}, () => {});
    const scene = plotLayers(tile)!;
    assert.equal(scene.axisDescription, "Axis 2");
    scene.list[0].paint(context as unknown as CanvasRenderingContext2D, true);
    assert.deepEqual(calls, ["draw1","export2"]);
    const changed = drawing();
    changed.points[0][2] = false;
    draw(changed);
    draw({...changed, indices: [4, 10]});
    draw({...changed, indices: [4, 10], scale_counts: {outside: 3, total: 11}});
    draw(drawing());
    draw(drawing(), "red");
    draw(drawing(), "red", 221);
    Reflect.set(window, "devicePixelRatio", 2);
    draw(drawing(), "red", 221);
    assert.deepEqual(calls.slice(2), ["draw3", "draw4", "draw5", "draw6", "draw7", "draw8", "draw9"]);

    // A commit can repeat a large preview exactly. Even changes to a single
    // overlapping event near the end or to a separate drag projection matter.
    const cloud = (last = 1, member = true) => ({
      ...drawing(),
      points: [...Array(4096).fill([1, 1, true]), [last, 1, member]],
    });
    calls.length = 0;
    draw(cloud());
    draw(cloud());
    draw(cloud(1 + Number.EPSILON));
    draw(cloud(1 + Number.EPSILON, false));
    const motion = [[1, 2, true]];
    draw(cloud(1 + Number.EPSILON, false), "blue", 220, motion);
    draw(cloud(1 + Number.EPSILON, false), "blue", 220, motion);
    draw(cloud(1 + Number.EPSILON, false), "blue", 220, [[2, 2, true]]);
    draw(cloud(1 + Number.EPSILON, false));
    assert.deepEqual(calls, ["draw10", "draw12", "draw13", "draw14", "draw16", "draw17"]);
  } finally {
    if (old) Object.defineProperty(globalThis,"window",old);
    else Reflect.deleteProperty(globalThis,"window");
  }
});
