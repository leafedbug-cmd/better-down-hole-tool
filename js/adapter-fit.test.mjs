import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compute, isLoadoutReady } from './compatibility.mjs';

// Roadmap 5427: bits 1562 and 1315 require distinct adapters on housing 1251.
// Previously only the first adapter appeared on a loadout marked ready.
const rm = JSON.parse(readFileSync(new URL('../data/roadmaps/5427.json', import.meta.url)));
const build = (bits, acc = {}) => compute(rm, {
  mode: 'Bit', p: 1519, sel: { 22633: [1251], 22634: bits }, acc,
});

test('different adapter requirements keep both picks editable in draft', () => {
  for (const bits of [[1562, 1315], [1315, 1562]]) {
    const rows = build(bits);
    assert.equal(isLoadoutReady(rows), false);
    assert.deepEqual(rows.at(-1).sel, bits);
    assert.equal(rows.at(-1).adapterConflict.length, 1);
  }
});

test('each bit alone can use its own adapter', () => {
  for (const [bit, adapter] of [[1562, 1391], [1315, 1392]]) {
    const rows = build([bit]);
    assert.equal(isLoadoutReady(rows), true);
    assert.equal(rows.at(-2).acc[1251].id, adapter);
  }
});

test('a direct fit cannot bypass a manually fitted adapter', () => {
  assert.equal(isLoadoutReady(build([1074])), true);
  const rows = build([1074], { '22633.1251': 1391 });
  assert.deepEqual(rows.at(-1).adapterConflict, [1074]);
  assert.equal(isLoadoutReady(rows), false);
});
