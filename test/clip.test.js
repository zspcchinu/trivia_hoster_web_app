'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Clip = require('../public/shared/clip.js');

const q = {
  questionClip: { start: 1.5, end: 4.25 },
  revealClip: { start: 0.5, end: 12 },
};

test('question mode uses questionClip (decimals kept)', () => {
  assert.deepStrictEqual(Clip.rangeFor(q, 'question', 30), { start: 1.5, end: 4.25 });
});

test('full mode uses revealClip', () => {
  assert.deepStrictEqual(Clip.rangeFor(q, 'full', 30), { start: 0.5, end: 12 });
});

test('missing revealClip plays the whole video 0..duration', () => {
  assert.deepStrictEqual(Clip.rangeFor({ questionClip: q.questionClip }, 'full', 30), { start: 0, end: 30 });
  assert.deepStrictEqual(Clip.rangeFor({}, 'full', NaN), { start: 0, end: Infinity }, 'duration unknown yet');
});

test('missing questionClip plays the whole video', () => {
  assert.deepStrictEqual(Clip.rangeFor({ questionClip: null }, 'question', 20), { start: 0, end: 20 });
});

test('clip times are clamped to the real duration', () => {
  assert.deepStrictEqual(Clip.rangeFor({ questionClip: { start: 2, end: 99 } }, 'question', 10), { start: 2, end: 10 });
  const r = Clip.rangeFor({ questionClip: { start: 50, end: 60 } }, 'question', 10);
  assert.ok(r.start < 10 && r.end === 10, JSON.stringify(r));
});

test('shouldStop fires just before the end, never for open-ended ranges', () => {
  const r = { start: 1.5, end: 4.25 };
  assert.strictEqual(Clip.shouldStop(4.0, r), false);
  assert.strictEqual(Clip.shouldStop(4.23, r), true);
  assert.strictEqual(Clip.shouldStop(5, r), true);
  assert.strictEqual(Clip.shouldStop(1e6, { start: 0, end: Infinity }), false);
  assert.strictEqual(Clip.shouldStop(1, null), false);
});

test('resumeTime restores a saved position inside the range', () => {
  const r = { start: 1.5, end: 4.25 };
  assert.strictEqual(Clip.resumeTime(null, r), 1.5);
  assert.strictEqual(Clip.resumeTime(3, r), 3);
  assert.strictEqual(Clip.resumeTime(0.2, r), 1.5);
  assert.strictEqual(Clip.resumeTime(9, r), 4.25, 'after the end -> hold the last frame');
  assert.strictEqual(Clip.isAtEnd(4.2, r), true);
  assert.strictEqual(Clip.isAtEnd(3, r), false);
});
