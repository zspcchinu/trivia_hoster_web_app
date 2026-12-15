'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parseTags, normalizeQuestion } = require('../server/questions');

test('parseTags: lists and comma strings, trimmed, without empties or repeats', () => {
  assert.deepStrictEqual(parseTags(['round 1', ' Easy ', '', 'easy', 'Round  1']), ['round 1', 'Easy']);
  assert.deepStrictEqual(parseTags('movies, easy,, Movies '), ['movies', 'easy']);
  assert.deepStrictEqual(parseTags([3, 'x', null]), ['3', 'x']);
  assert.deepStrictEqual(parseTags(''), []);
  assert.strictEqual(parseTags(5), null);
  assert.strictEqual(parseTags({ a: 1 }), null);
});

test('questions carry their tags; bad tags warn and are ignored', () => {
  const base = { id: 'a', type: 'text', prompt: 'P', answer: 'A' };
  const n = (r) => normalizeQuestion(r, 0, '/nonexistent-media');
  assert.deepStrictEqual(n({ ...base, tags: ['round 1', 'easy'] }).tags, ['round 1', 'easy']);
  assert.deepStrictEqual(n({ ...base, tags: 'a, b' }).tags, ['a', 'b']);
  assert.deepStrictEqual(n(base).tags, []);
  const bad = n({ ...base, tags: 7 });
  assert.deepStrictEqual(bad.tags, []);
  assert.ok(bad.warnings.some((w) => /tags/.test(w)));
  assert.ok(!n({ ...base, tags: ['x'] }).warnings.length);
});
