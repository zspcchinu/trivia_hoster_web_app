'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Groups = require('../public/shared/groups.js');

const qs = [
  { id: 'v1', type: 'video' },
  { id: 't1', type: 'text' },
  { id: 'a1', type: 'audio' },
  { id: 't2', type: 'text' },
  { id: 'x1', type: 'weird' },
  { id: 'v2', type: 'video' }
];

test('groups follow the fixed type order and keep file order inside a group', () => {
  const g = Groups.group(qs);
  assert.deepStrictEqual(g.map((x) => x.type), ['text', 'audio', 'video', 'weird']);
  assert.deepStrictEqual(g[0].items.map((it) => [it.q.id, it.index]), [['t1', 1], ['t2', 3]]);
  assert.deepStrictEqual(g[2].items.map((it) => it.q.id), ['v1', 'v2']);
  assert.strictEqual(g[0].name, 'Text');
  assert.strictEqual(g[3].name, 'weird');
});

test('ordered lists the questions as the grouped list shows them', () => {
  assert.deepStrictEqual(Groups.ordered(qs).map((q) => q.id), ['t1', 't2', 'a1', 'v1', 'v2', 'x1']);
  assert.deepStrictEqual(Groups.ordered([]), []);
});

test('insertIndex puts a new question after the last one of its type', () => {
  assert.strictEqual(Groups.insertIndex(qs, 'text'), 4);
  assert.strictEqual(Groups.insertIndex(qs, 'video'), 6);
  assert.strictEqual(Groups.insertIndex(qs, 'grid'), 6);
  assert.strictEqual(Groups.insertIndex([], 'text'), 0);
});
