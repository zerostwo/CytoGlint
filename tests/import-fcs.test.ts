import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  inspectFcs,
  inspectDroppedFolder,
  initialDestination,
  sourceFolders,
  compactSourcePaths,
  matchesSourceFolder,
  fcsSearch,
  planFcs,
  ordinaryFcsPlan,
  type FcsEntry,
} from '../src/import-fcs.ts';
import type { ExperimentNode, Workspace } from '../src/types.ts';

const example = readFileSync(new URL('../fixtures/mock-paired.fcs', import.meta.url));
function local(path: string, body: BlobPart = example) {
  const file = new File([body], path.split('/').at(-1)!);
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}
const entry = (...folders: string[]): FcsEntry => ({
  folders,
  file: local('tube.fcs'),
  path: [...folders, 'tube.fcs'].join('/'),
});
const node = (
  name: string,
  parent_id: string | null = null,
  kind: ExperimentNode['kind'] = 'group',
): ExperimentNode => ({
  id: name,
  name,
  parent_id,
  kind,
  control: null,
  sample_ids: [],
});
const root = initialDestination(null, { kind: 'root', id: null });
const workspace = (...nodes: ExperimentNode[]) =>
  ({ experiment_hierarchy: { nodes, name: 'Experiment' }, samples: [] }) as unknown as Workspace;
const all = (entries: FcsEntry[]) => new Set(entries.keys());

test('Preview reads only the 58-byte header and bounded TEXT, does not estimate a missing event count', async () => {
  const file = local('Panel/one.FCS'),
    reads: (number | undefined)[][] = [];
  const slice = file.slice.bind(file);
  file.slice = (first, last) => {
    reads.push([first, last]);
    return slice(first, last);
  };
  const result = await inspectFcs([file, local('Panel/other.ncf')], true);
  assert.equal(result.root, 'Panel');
  assert.equal(result.skipped, 1);
  assert.equal(result.entries[0].version, '3.1');
  assert.equal(result.entries[0].events, 512);
  assert.deepEqual(reads, [
    [0, 58],
    [58, 357],
  ]);
  const missing = Uint8Array.from(example);
  missing[example.indexOf('$TOT') + 2] = 88;
  assert.equal((await inspectFcs([local('one.fcs', missing)], false)).entries[0].events, undefined);
});
test('Invalid files, unreadable blobs and unsafe or missing relative paths remain visible and unselectable', async () => {
  const short = local('Panel/small.fcs', 'short'),
    broken = local('Panel/broken.fcs'),
    missing = local('lost.fcs');
  broken.slice = () => {
    throw new Error('access denied');
  };
  const list = [
    short,
    broken,
    missing,
    local('Panel/../bad.fcs'),
    local('Panel/type.fcs', '0'.repeat(99)),
    local('Panel/off.fcs', 'FCS3.0'.padEnd(99, ' ')),
  ];
  const { entries } = await inspectFcs(list, true);
  assert.deepEqual(
    list.map((file) => entries.find((e) => e.file === file)?.issue),
    ['header', 'read', 'path', 'path', 'version', 'offset'],
  );
  assert.equal(planFcs(undefined, entries, all(entries), root).input.files.length, 0);
});
test('Scan may be cancelled mid-selection and reports progress across batches', async () => {
  const list = Array.from({ length: 68 }, (_, i) => local(i + '.fcs'));
  const controller = new AbortController(),
    calls: number[] = [];
  await assert.rejects(
    inspectFcs(list, false, controller.signal, (done) => {
      calls.push(done);
      if (done === 32) controller.abort();
    }),
    { name: 'AbortError' },
  );
  assert.deepEqual(calls, [0, 32]);
});
test('Mixed folder levels map terminal folders to specimens and never reuse pre-existing same-named groups', () => {
  const source = workspace(node('a'), node('Testing', null, 'specimen'));
  const entries = [entry('A'), entry('A', 'B'), entry('A', 'B'), entry()];
  const plan = planFcs(source, entries, all(entries), { ...root, name: 'Testing' });
  assert.equal(plan.issue, undefined);
  assert.deepEqual(plan.input.paths, [['A'], ['A', 'B'], ['A', 'B'], []]);
  assert.deepEqual(
    Array.from(plan.preview.values(), (r) => r.destination),
    [['A 1', 'A'], ['A 1', 'B'], ['A 1', 'B'], ['Testing 1']],
  );
  assert.equal(plan.duplicates, 2);
  assert.equal(plan.renamed, 2);
  assert.equal(plan.groups, 1);
  assert.equal(plan.specimens, 3);
  assert.deepEqual(
    source.experiment_hierarchy?.nodes.map((n) => n.name),
    ['a', 'Testing'],
  );
  const subset = planFcs(source, entries, new Set([0]), root);
  assert.deepEqual(subset.preview.get(0)?.destination, ['A']);
  assert.equal(subset.groups, 0);
});
test('The 10 subfolder limit excludes the chosen folder. A nested parent reduces remaining hierarchy capacity', async () => {
  const dirs = Array.from({ length: 10 }, (_, i) => 'd' + i);
  const f = (extra: string) => local(['Panel', ...dirs, extra + 'x.fcs'].join('/'));
  const { entries } = await inspectFcs([f(''), f('deeper/')], true);
  const valid = entries.find((r) => !r.issue)!;
  assert.deepEqual(valid.folders, dirs);
  assert.equal(entries.find((r) => r.issue)?.issue, 'depth');
  const w = workspace(node('Outer'));
  assert.equal(planFcs(w, entries, all(entries), root).issue, undefined);
  const where = { ...root, parent: 'Outer' };
  assert.equal(planFcs(w, entries, all(entries), where).issue, 'depth');
  const flat = planFcs(w, entries, all(entries), { ...where, organize: false });
  assert.equal(flat.issue, undefined);
  assert.deepEqual(flat.input.paths, [[]]);
  assert.equal(flat.input.parent_id, 'Outer');
});
test('Fixed ordinary specimens flatten, protect controls and reject stale or mismatched targets', () => {
  const specimen = node('S', 'G', 'specimen'),
    control = node('C', 'G', 'specimen');
  control.control = { kind: 'ordinary', source_id: 'src' };
  const w = workspace(node('G'), specimen, control);
  const entries = [entry('A', 'B'), entry('C')],
    selected = all(entries);
  const dest = initialDestination(w, { kind: 'specimen', id: 'S' });
  const plan = planFcs(w, entries, selected, dest);
  assert.deepEqual(plan.input, {
    parent_id: null,
    specimen_id: 'S',
    paths: [[], []],
    files: entries.map((e) => e.file),
  });
  assert.equal(plan.groups + plan.specimens, 0);
  assert.equal(plan.duplicates, 2);
  assert.deepEqual(plan.preview.get(0)?.destination, ['G', 'S']);
  assert.equal(planFcs(w, entries, selected, { ...dest, specimen: 'C' }).issue, 'control');
  assert.equal(planFcs(w, entries, selected, { ...dest, specimen: 'removed' }).issue, 'target');
  assert.equal(planFcs(w, entries, selected, { ...dest, parent: null }).issue, 'target');
});
test('Sibling uniqueness uses Unicode characters, including collisions introduced by truncation', () => {
  const name = '🧪'.repeat(32),
    entries = [entry(name + 'a'), entry(name + 'b'), entry(name + 'c')];
  const plan = planFcs(null, entries, all(entries), root);
  assert.deepEqual(
    Array.from(plan.preview.values(), (r) => r.destination[0]),
    [name, '🧪'.repeat(30) + ' 1', '🧪'.repeat(30) + ' 2'],
  );
  assert.equal(plan.renamed, 3);
  assert.equal(plan.specimens, 3);
  assert.equal(planFcs(null, [entry()], new Set([0]), { ...root, name: ' ' }).issue, 'name');
});

test('Trim at the 32-character boundary without losing a raw source directory or merging files', () => {
  const base = 'A'.repeat(31);
  const paths = [[base + ' Tube A'], [base + ' Tube B']];
  const entries = paths.map((parts) => entry(...parts));
  const plan = planFcs(null, entries, all(entries), root);
  assert.deepEqual(plan.input.paths, paths);
  assert.deepEqual(
    Array.from(plan.preview.values(), (r) => r.destination[0]),
    [base, 'A'.repeat(30) + ' 1'],
  );
  assert.equal(plan.specimens, 2);
});

test('A partial TEXT preview never fabricates a count from a split escaped field', async () => {
  const field = '|$NOTE|' + 'x'.repeat(4080) + '|$TOT|12||00|';
  assert.equal(field.indexOf('||'), 4095);
  const make = (version: string) =>
    local(
      'tube.fcs',
      ('FCS' + version).padEnd(10) +
        '58'.padStart(8) +
        String(57 + field.length).padStart(8) +
        ' '.repeat(32) +
        field,
    );
  const { entries } = await inspectFcs([make('2.0'), make('3.0'), make('3.1')], false);
  assert.deepEqual(
    entries.map((r) => r.version),
    ['2.0', '3.0', '3.1'],
  );
  assert.ok(entries.every((r) => r.events === undefined));
});

test('Ordinary preview appends to the active specimen, excluding controls and keeping file order', () => {
  const ordinary = node('Tubes', 'Group', 'specimen');
  ordinary.sample_ids = ['s1'];
  const fallback = node('Imported samples', null, 'specimen');
  const w = workspace(node('Group'), ordinary, fallback);
  w.active_id = 's1';
  const entries = [
    entry(),
    { ...entry(), file: local('second.fcs') },
    { ...entry(), file: local('third.fcs') },
  ];
  const plan = ordinaryFcsPlan(w, entries, new Set([2, 0]), 'Experiment');
  assert.deepEqual(
    plan.input.files.map((f) => f.name),
    ['tube.fcs', 'third.fcs'],
  );
  assert.deepEqual(plan.preview.get(0)?.destination, ['Group', 'Tubes']);
  assert.equal(plan.specimens, 0);
  ordinary.control = { kind: 'ordinary', source_id: 'src' };
  const controlPlan = ordinaryFcsPlan(w, entries, all(entries), 'Experiment');
  assert.deepEqual(controlPlan.preview.get(0)?.destination, ['Imported samples']);
  assert.equal(controlPlan.input.specimen_id, fallback.id);
  const fresh = ordinaryFcsPlan(null, entries, all(entries), 'New experiment');
  assert.deepEqual(fresh.preview.get(0)?.destination, ['New experiment']);
  assert.equal(fresh.specimens, 0);
});

function directory(name: string, ...pages: (FileSystemEntry[] | Error)[]) {
  return {
    name, isDirectory: true,
    createReader() {
      let index = 0;
      return {
        readEntries(ok: (items: FileSystemEntry[]) => void, reject: (err: Error) => void) {
          const page = pages[index++] ?? [];
          if (page instanceof Error) reject(page);
          else ok(page);
        },
      };
    },
  } as unknown as FileSystemDirectoryEntry;
}
function leaf(file: File, name = file.name) {
  return { name, isFile: true, file: (resolve: (f: File) => void) => resolve(file) } as unknown as FileSystemFileEntry;
}
const inspectDrop = (folder: FileSystemDirectoryEntry, signal = new AbortController().signal) =>
  inspectDroppedFolder(folder, signal, () => {});

test('Drop enumerates successive directory pages and preserves picker placement and file identity', async () => {
  const inputs = Array.from({ length: 101 }, (_, i) => new File([example], 't' + i + '.FCS'));
  const pages = inputs.map(f => leaf(f));
  const skip = { name: 'other.txt', isFile: true } as FileSystemFileEntry;
  const folder = directory('Panel', [directory('A', pages.slice(0, 100), pages.slice(100))], [skip]);
  const drop = await inspectDrop(folder);
  const picked = await inspectFcs(inputs.map(f => local('Panel/A/' + f.name)), true);
  const paths = (entries: FcsEntry[]) => entries.map(({ path, events, folders, issue }) => ({ path, events, folders, issue }));
  assert.equal(drop.root, picked.root);
  assert.equal(drop.skipped, 1);
  assert.equal(drop.entries.length, 101);
  assert.deepEqual(paths(drop.entries), paths(picked.entries));
  assert.equal(drop.entries[0].file, inputs[0]);
  assert.equal(Object.hasOwn(inputs[0], 'webkitRelativePath'), false);
  const placement = (rows: FcsEntry[]) => planFcs(undefined, rows, all(rows), root).preview;
  assert.deepEqual(placement(drop.entries), placement(picked.entries));
});

test('Drop rejects partial listings, renamed files and invalid relative paths', async () => {
  const item = leaf(new File([example], 'one.fcs'));
  await assert.rejects(inspectDrop(directory('Panel', [item], new Error('unreadable'))), /unreadable/);
  await assert.rejects(inspectDrop(directory('Panel', [directory('..', [item])])), /path/);
  await assert.rejects(inspectDrop(directory('A/B', [item])), /root/);
  const mismatch = leaf(new File([example], 'one.fcs'), 'two.fcs');
  await assert.rejects(inspectDrop(directory('Panel', [mismatch])), /file/);
});

test('Drop honors abort between pages and applies the picker depth limit', async () => {
  const item = leaf(new File([example], 'one.fcs'));
  const controller = new AbortController();
  await assert.rejects(inspectDroppedFolder(directory('Panel', [item]), controller.signal,
    () => controller.abort()), { name: 'AbortError' });
  let deep = directory('Specimen', [item]);
  for (let i = 0; i < 10; i++) deep = directory('d' + i, [deep]);
  const result = await inspectDrop(directory('Panel', [deep]));
  assert.equal(result.entries[0].issue, 'depth');
  assert.equal(planFcs(undefined, result.entries, all(result.entries), root).input.files.length, 0);
});

test('Folder counts include unavailable rows without changing the selection or merging equal leaves', () => {
  const entries: FcsEntry[] = [
    entry(), entry('Branch', 'A'), { ...entry('Branch', 'B'), issue:'read' },
    entry('Branches', 'A'), { ...entry('..'), issue:'path' },
  ];
  const selection = new Set([0,1,3]);
  assert.deepEqual([...sourceFolders(entries, selection)], [
    ['/', {total:1,selected:1}], ['Branch', {total:2,selected:1}],
    ['Branch/A', {total:1,selected:1}], ['Branch/B', {total:1,selected:0}],
    ['Branches', {total:1,selected:1}], ['Branches/A', {total:1,selected:1}],
  ]);
  const filter = (path:string) => entries.flatMap((e,i)=>matchesSourceFolder(e,path)?[i]:[]);
  assert.deepEqual(filter(''),[0,1,2,3,4]);
  assert.deepEqual(filter('/'),[0]);
  assert.deepEqual(filter('Branch'),[1,2]);
  assert.deepEqual(filter('Branch/A'),[1]);
  assert.deepEqual(filter('..'),[]);
  assert.deepEqual([...selection],[0,1,3]);
});

test('Destination search accepts the visible breadcrumb and a slash path without adding unchecked files', () => {
  const entries=[entry('Arm','Test'), entry('Arm','Control')];
  const catalog=planFcs(null, entries, all(entries), root);
  const picked=planFcs(null, entries, new Set([1]), root);
  for (const q of ['arm/test', 'Arm › Test', 'ARM›test', ' Arm › test ']) {
    const match=fcsSearch(q);
    assert(match(entries[0],catalog.preview.get(0)?.destination));
    assert(!match(entries[1],picked.preview.get(1)?.destination));
  }
  assert(fcsSearch('TUBE.FCS')(entries[0]));
  assert(!fcsSearch('missing')(entries[0]));
  assert.deepEqual(picked.input.files,[entries[1].file]);
  assert.deepEqual(picked.input.paths,[['Arm','Control']]);
  assert(!picked.preview.has(0));
});

test('Abbreviated paths never hide distinct same-name sources under the same leaf', () => {
  const sources = [entry('A', 'Plate 1', 'Control'), entry('B', 'Plate 2', 'control'),
    entry('C', 'Plate 3', 'Other'), entry('Other'), entry('…', 'Other')];
  assert.deepEqual(compactSourcePaths(sources), [
    { prefix:'A/Plate 1/Control/', full:true },
    { prefix:'B/Plate 2/control/', full:true },
    { prefix:'C/Plate 3/Other/', full:true },
    { prefix:'Other/', full:false },
    { prefix:'…/Other/', full:true },
  ]);
  assert.deepEqual(compactSourcePaths(sources.slice(0, 1)), [{ prefix:'…/Control/', full:false }]);
});

test('Deselecting too-deep files preserves directories that become leaf specimens', () => {
  const levels = Array.from({ length: 10 }, (_, i) => 'part-' + i);
  const entries = [
    entry(...levels.slice(0, 9)),
    entry(...levels),
    entry(),
    entry(...levels.slice(0, 9), 'sibling'),
    entry(...levels.slice(0, 9), 'unchecked'),
    { ...entry(...levels, 'level-11'), issue: 'depth' as const },
  ];
  const w = workspace(node('Outer'));
  const group = { ...root, parent: 'Outer' };
  const selection = new Set([0, 1, 2, 3, 5]);
  const before = planFcs(w, entries, selection, group);
  assert.equal(before.issue, 'depth');
  assert.equal(before.preview.get(0)?.issue, 'depth'); // temporarily a branch
  assert.deepEqual(before.overDepth, [1, 3]);
  assert.deepEqual([...selection], [0, 1, 2, 3, 5]);
  const updated = new Set([...selection].filter(i => !before.overDepth.includes(i)));
  const after = planFcs(w, entries, updated, group);
  assert.equal(after.issue, undefined);
  assert.deepEqual(after.overDepth, []);
  assert.deepEqual(after.input.files, [entries[0].file, entries[2].file]);
  assert.deepEqual(after.preview.get(0)?.destination, ['Outer', ...levels.slice(0, 9)]);
  const flat = planFcs(w, entries, selection, { ...group, organize: false });
  assert.equal(flat.issue, undefined);
  assert.deepEqual(flat.overDepth, []);
  assert.equal(flat.input.files.length, 4);
});

test('All supported versions at folder levels ten and eleven use the same picker and drop rules', async () => {
  const levels = Array.from({ length: 10 }, (_, i) => 'part-' + i);
  const versions = ['2.0', '3.0', '3.1'];
  const files = versions.flatMap(version => {
    const bytes = Buffer.from(example);
    bytes.write('FCS' + version);
    return ['', 'level11/'].map(more => local('Root/' + levels.join('/') + '/' + more + version + '.FCS', bytes));
  });
  const selected = await inspectFcs(files, true);
  const dropped = await inspectFcs(files, true, undefined, undefined,
    new Map(files.map(file => [file, file.webkitRelativePath])));
  for (const { entries } of [selected, dropped]) {
    const available = entries.filter(r => !r.issue);
    assert.deepEqual(available.map(r => r.version), versions);
    assert.deepEqual(available.map(r => r.folders.length), [10, 10, 10]);
    assert.deepEqual(entries.filter(r => r.issue).map(r => [r.folders.length, r.issue]),
      [[11, 'depth'], [11, 'depth'], [11, 'depth']]);
    assert.deepEqual(planFcs(undefined, entries, all(entries), root).overDepth, []);
    assert.deepEqual(planFcs(undefined, entries, all(entries), root).input.files, available.map(r => r.file));
  }
});
