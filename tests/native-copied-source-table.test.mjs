import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server = await createServer({server: {middlewareMode: true, hmr: false, watch: null}, appType: 'custom'});
after(() => server.close());
const {default: Table, nativeCopiedCurves, nativeCopiedSelectionAvailable, selectNativeCopiedSource, nativeCopiedCurveGeometry, nativeCopiedSimilarityDisplay, nativeCopiedRowKey, nativeCopiedFocusedRow, removeNativeCopiedSource} = await server.ssrLoadModule('/src/NativeCopiedSourceTable.tsx');
const {translate} = await server.ssrLoadModule('/src/i18n-core.ts');
const label = key => translate(`copiedTable.${key}`, {}, 'en-US');

function fixture() {
  const reference = {
    calibration: {channel_gains: {status: 'decoded', value: {'FL1-H': 123, 'FL2-H': 87}}},
    height: {channels: ['FL1', 'FL2'], channel_parameters: ['FL1-H', 'FL2-H'], spectra: [{dye: 'X', parameter: 'X-H', unstained_owner: null, auto_fluorescence: false, values: [-3, 6]}], backgrounds: []},
    area: {channels: ['FL1', 'FL2'], channel_parameters: ['FL1-A', 'FL2-A'], spectra: [{dye: 'X', parameter: 'X-A', unstained_owner: null, auto_fluorescence: false, values: [2, -4]}], backgrounds: []},
  };
  const row = (id, selected, dye = 'X') => ({identity: {kind: 'control', sample_id: id}, dye, source_name: `Control ${id}`, selected, is_unstained: false,
    similarity: selected ? null : .98765, similarity_status: selected ? 'selected' : 'available', similarity_unavailable_reason: null,
    emission_display: 'UV100', emission_unavailable_reason: null, reference: structuredClone(reference), reference_unavailable_reason: null,
    selection: {available: true, reason: null, bindings: [{source_name: `${dye}-H`, option_id: `${id}-H`}, {source_name: `${dye}-A`, option_id: `${id}-A`}]}});
  const background = row('background', false, 'Background cells');
  background.is_unstained = true;
  background.selection = {available: false, reason: null, bindings: []};
  background.reference.height.spectra = [];
  background.reference.area = null;
  background.reference.height.backgrounds = [{name: 'Cells baseline', parameter: 'Background-H', unstained_owner: 'Cells', values: [-11, 23]}];
  return {rows: [row('b', false), row('a', true), row('only-y', true, 'Y'), background], order: 'native_editor', unavailable_reason: null};
}
const render = (table, busy = false) => renderToStaticMarkup(createElement(Table, {table, busy, onSelect() {}}));

test('native table preserves projection order and only multiple-candidate dyes expose source checkboxes', () => {
  const table = fixture(), before = structuredClone(table), html = render(table);
  assert.ok(html.indexOf('data-native-source-row="control:b"') < html.indexOf('data-native-source-row="control:a"'));
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 2);
  assert.match(html, /data-native-source-row="control:only-y"/);
  assert.equal((html.match(/role="tab"/g) ?? []).length, 2);
  assert.equal((html.match(/role="tabpanel"/g) ?? []).length, 2);
  assert.match(html, /role="tabpanel"[^>]*hidden=""/);
  assert.deepEqual(table, before);
});

test('source choice dispatches one atomic H/A binding list and cannot uncheck the selected donor', () => {
  const table = fixture(), before = structuredClone(table), choices = [];
  selectNativeCopiedSource(table, table.rows[0], false, bindings => choices.push(bindings));
  assert.deepEqual(choices, [[{source_name: 'X-H', option_id: 'b-H'}, {source_name: 'X-A', option_id: 'b-A'}]]);
  choices[0][0].option_id = 'consumer mutation';
  selectNativeCopiedSource(table, table.rows[1], false, bindings => choices.push(bindings));
  selectNativeCopiedSource(table, table.rows[2], false, bindings => choices.push(bindings));
  selectNativeCopiedSource(table, table.rows[3], false, bindings => choices.push(bindings));
  assert.equal(choices.length, 1);
  assert.deepEqual(table, before);
});

test('busy, unavailable preparation, unavailable binding and background rows never dispatch source changes', () => {
  const choices = [];
  for (const change of [table => table.order = 'stored_inventory', table => table.order = 'unavailable', table => table.rows[0].selection.available = false, table => table.rows[0].selection.bindings = []]) {
    const table = fixture(); change(table);
    assert.equal(nativeCopiedSelectionAvailable(table, table.rows[0], false), false);
    selectNativeCopiedSource(table, table.rows[0], false, bindings => choices.push(bindings));
  }
  const table = fixture();
  assert.equal(nativeCopiedSelectionAvailable(table, table.rows[0], true), false);
  selectNativeCopiedSource(table, table.rows[0], true, bindings => choices.push(bindings));
  assert.deepEqual(choices, []);
  table.order = 'stored_inventory'; table.unavailable_reason = 'Cannot recover exact native order';
  const html = render(table);
  assert.match(html, /Cannot recover exact native order/);
  assert.equal((html.match(/type="checkbox" disabled=""/g) ?? []).length, 2);
  assert.match(html, />-3<\/td>/);
});

test('inspectors preserve every signed pulse and independently stored background value without percentages', () => {
  const table = fixture(), before = structuredClone(table), curves = nativeCopiedCurves(table.rows[0].reference);
  assert.deepEqual(curves.map(curve => [curve.family, curve.kind, curve.channels, curve.values]), [
    ['height', 'spectrum', ['FL1-H', 'FL2-H'], [-3, 6]], ['area', 'spectrum', ['FL1-A', 'FL2-A'], [2, -4]],
  ]);
  const background = nativeCopiedCurves(table.rows[3].reference);
  assert.equal(background.length, 1); assert.equal(background[0].kind, 'background');
  assert.deepEqual(background[0].values, [-11, 23]);
  const html = render(table);
  for (const value of [-3, 6, -4, -11, 23, 123, 87]) assert.ok(html.includes(`>${value}</td>`), String(value));
  assert.match(html, /FL1-A/); assert.match(html, /Cells baseline/); assert.match(html, /Background-H/);
  assert.doesNotMatch(html, /[\d.]%/);
  assert.deepEqual(table, before);
});

test('signed curve geometry keeps negative and zero values distinct and handles single and empty curves', () => {
  const geometry = nativeCopiedCurveGeometry([-3, 0, 6]);
  const points = geometry.points.split(' ').map(point => point.split(',').map(Number));
  assert.ok(points[0][1] > geometry.zero); assert.equal(points[1][1], geometry.zero); assert.ok(points[2][1] < geometry.zero);
  assert.equal(nativeCopiedCurveGeometry(null), null); assert.equal(nativeCopiedCurveGeometry([]), null);
  assert.equal(nativeCopiedCurveGeometry([Infinity]), null);
  assert.ok(nativeCopiedCurveGeometry([-2]).points.startsWith('10,'));
  assert.ok(Number.isFinite(nativeCopiedCurveGeometry([0, 0]).zero));
  const extreme = nativeCopiedCurveGeometry([-Number.MAX_VALUE, 0, Number.MAX_VALUE]);
  assert.doesNotMatch(extreme.points, /NaN|Infinity/);
  assert.ok(Number.isFinite(extreme.zero));
});

test('unavailable reference/calibration/metadata stays distinct from empty stored values and safe text', () => {
  const table = fixture();
  table.rows[0].reference = null; table.rows[0].reference_unavailable_reason = '<Reference unavailable>';
  table.rows[0].source_name = '<img src=x onerror=alert(1)>';
  table.rows[1].reference.calibration.channel_gains = {status: 'decoded', value: {}};
  table.rows[1].reference.height.spectra[0].values = null;
  table.rows[2].reference.calibration.channel_gains = {status: 'invalid', error: '<Bad gains>'};
  table.rows[2].emission_display = null;
  const html = render(table);
  assert.doesNotMatch(html, /<img/); assert.match(html, /&lt;img/); assert.match(html, /&lt;Reference unavailable&gt;/); assert.match(html, /&lt;Bad gains&gt;/);
  assert.ok(html.includes(label('emptyGains'))); assert.ok(html.includes(label('noValues'))); assert.ok(html.includes(label('metadataUnavailable')));
  assert.deepEqual(nativeCopiedCurves(null), []);
});


test('similarity distinguishes selected blank, absent N/A and signed numeric cosine without percentages', () => {
  const table = fixture(), row = table.rows[0];
  assert.equal(nativeCopiedSimilarityDisplay(row), '0.99');
  assert.equal(nativeCopiedSimilarityDisplay(table.rows[1]), '');
  row.similarity = -1; assert.equal(nativeCopiedSimilarityDisplay(row), '-1');
  row.similarity = 0; assert.equal(nativeCopiedSimilarityDisplay(row), '0');
  row.similarity_status = 'unavailable'; row.similarity_unavailable_reason = 'Height reference is unavailable';
  assert.equal(nativeCopiedSimilarityDisplay(row), 'N/A');
  assert.match(render(table), /title="Height reference is unavailable">N\/A<\/td>/);
  row.similarity_status = 'not_applicable'; assert.equal(nativeCopiedSimilarityDisplay(row), '');
  row.similarity_status = 'available'; row.similarity = null; assert.equal(nativeCopiedSimilarityDisplay(row), 'N/A');
});


test('focused row is independent of source selection and follows identity across reorder', () => {
  const table = fixture(), before = structuredClone(table);
  assert.equal(nativeCopiedFocusedRow(table, 'single', null), table.rows[0]);
  assert.equal(table.rows[0].selected, false);
  const focus = {key: nativeCopiedRowKey(table.rows[1].identity), index: 1};
  assert.equal(nativeCopiedFocusedRow(table, 'single', focus), table.rows[1]);
  const reordered = {...table, rows: [table.rows[2], table.rows[1], table.rows[0], table.rows[3]]};
  assert.equal(nativeCopiedFocusedRow(reordered, 'single', focus), table.rows[1]);
  assert.deepEqual(table, before);
});

test('focus falls to next remaining row after deletion, previous after last deletion, and first on tab switch', () => {
  const table = fixture(), middle = {key: 'control:a', index: 1}, last = {key: 'control:only-y', index: 2};
  assert.equal(nativeCopiedFocusedRow({...table, rows: table.rows.filter(row => row.identity.sample_id !== 'a')}, 'single', middle).identity.sample_id, 'only-y');
  assert.equal(nativeCopiedFocusedRow({...table, rows: table.rows.filter(row => row.identity.sample_id !== 'only-y')}, 'single', last).identity.sample_id, 'a');
  assert.equal(nativeCopiedFocusedRow(table, 'unstained', null).identity.sample_id, 'background');
  assert.equal(nativeCopiedFocusedRow({rows: []}, 'single', middle), undefined);
});

test('remove dispatch follows server permission for control, library, selected and unstained rows without source-choice effects', () => {
  const table = fixture(), calls = [];
  const library = {...structuredClone(table.rows[0]), identity: {kind: 'library', group_id: 'lib-1'}};
  for (const row of [...table.rows, library]) {
    row.remove = {available: true, reason: null};
    const before = structuredClone(row);
    removeNativeCopiedSource(row, false, identity => {calls.push({...identity}); if (identity.kind === 'control') identity.sample_id = 'caller mutation';});
    assert.deepEqual(row, before);
  }
  assert.deepEqual(calls, [...table.rows, library].map(row => row.identity));
});

test('remove cannot run while busy or without a row, callback or affirmative capability', () => {
  const row = fixture().rows[0], calls = [];
  const removed = identity => calls.push(identity);
  removeNativeCopiedSource(row, false, removed);
  row.remove = {available: false, reason: 'OnlyUnmixed'};
  removeNativeCopiedSource(row, false, removed);
  row.remove.available = true;
  removeNativeCopiedSource(row, true, removed);
  removeNativeCopiedSource(row, false);
  removeNativeCopiedSource(undefined, false, removed);
  assert.deepEqual(calls, []);
});

test('remove toolbar is absent without callback and disabled without permission, preserving signed inspectors', () => {
  const table = fixture();
  const without = render(table);
  assert.doesNotMatch(without, /copied-source-actions/);
  const withCallback = renderToStaticMarkup(createElement(Table, {table, busy: false, onSelect() {}, onRemove() {}}));
  assert.match(withCallback, /class="copied-source-actions"><button type="button" disabled=""/);
  table.rows[0].remove = {available: true, reason: null};
  const available = renderToStaticMarkup(createElement(Table, {table, busy: false, onSelect() {}, onRemove() {}}));
  assert.match(available, /class="copied-source-actions"><button type="button">/);
  const busy = renderToStaticMarkup(createElement(Table, {table, busy: true, onSelect() {}, onRemove() {}}));
  assert.match(busy, /class="copied-source-actions"><button type="button" disabled=""/);
  assert.match(available, />-3<\/td>/);
  assert.equal((available.match(/data-row-focused="true"/g) ?? []).length, 1);
  assert.match(available, /data-native-source-row="control:b"[^>]*data-row-focused="true"[^>]*tabindex="0"/);
});

test('integrated copied selection routes v4 removal controls through a v1 editor cache and remains usable when empty', async () => {
  const {CopiedSpectralSelection} = await server.ssrLoadModule('/src/Compensation.tsx');
  const frozen = {detectors: ['FL1-H', 'FL2-H'], paired: true, sources: [], backgrounds: [], selected: {}, residual_names: [], residual_matrix: [], calibration: {}};
  const palette = {revision: 1, origin: {kind: 'sample', id: 'origin', name: 'Original source'}, owners: [], dyes: [], active_owner: null, disabled_sources: [], available_sources: [], frozen: {...frozen, native_calibration: {version: 4}}};
  const table = fixture(); table.rows[0].remove = {available: true, reason: null};
  const renderSelection = (sourceTable, onRemove) => renderToStaticMarkup(createElement(CopiedSpectralSelection, {palette, editorFrozen: {...frozen, native_calibration: {version: 1}}, sourceTable, onChange() {}, onRemove}));
  const html = renderSelection(table, () => {});
  assert.match(html, /data-native-copied-sources/);
  assert.match(html, /class="copied-source-actions"><button type="button">Remove<\/button>/);
  assert.doesNotMatch(renderSelection(table, undefined), /copied-source-actions/);
  const empty = renderSelection({...table, rows: []}, () => {});
  assert.match(empty, /class="copied-source-actions"><button type="button" disabled="">Remove<\/button>/);
  assert.match(empty, /No source focused/);
  assert.match(empty, /Single stained \(0\)/);
  assert.match(empty, /Unstained \(0\)/);
  assert.match(empty, /No sources/);
});

test('v4 empty inventory retains explicit vacant dye declarations instead of misleading specimen provenance', async () => {
  const {CopiedSpectralSelection} = await server.ssrLoadModule('/src/Compensation.tsx');
  const names = ['X-H', 'X-A'];
  const frozen = {detectors: ['FL1-H', 'FL1-A'], paired: true,
    sources: names.map(name => ({name, role: 'dye', owner: null, options: [{id: 'native:vacant', origin: {kind: 'owner_baseline'}, title: 'X', source: {name, label: '', range: 100}, values: null, normalization_index: 0, unavailable_reason: null}]})),
    backgrounds: [], selected: Object.fromEntries(names.map(name => [name, 'native:vacant'])), residual_names: [], residual_matrix: [], calibration: {}, native_calibration: {version: 4}};
  const palette = {revision: 1, origin: {kind: 'sample', id: 'origin', name: 'Original source'}, owners: [], dyes: names, active_owner: null, disabled_sources: [], available_sources: [], frozen};
  const html = renderToStaticMarkup(createElement(CopiedSpectralSelection, {palette, sourceTable: {order: 'native_editor', rows: [], unavailable_reason: null}, onChange() {}, onRemove() {}}));
  assert.match(html, /No remaining reference source\. The dye declaration is retained\./);
  assert.doesNotMatch(html, /Frozen specimen reference|A saved empty fit has no output/);
  assert.match(html, /aria-label="Enable X"/);
  assert.equal(translate('copiedTable.vacantSource', {}, 'zh-CN'), '已无参考来源，仍保留染料声明。');
});
