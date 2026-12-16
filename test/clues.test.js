'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Clues = require('../public/shared/clues.js');
const { normalizeQuestion } = require('../server/questions');
const { applyCommand, defaultState, sanitizeState } = require('../server/state');
const { makeFixture } = require('./helpers');

test('picture clues load with captions, urls and warnings', () => {
  const fx = makeFixture();
  const q = normalizeQuestion({
    id: 'jp', type: 'clues', prompt: 'Which film?', answer: 'Jurassic Park',
    clues: ['pics/red.svg', { imageFile: 'pics\\red.svg', caption: ' Ra ' }, { imageFile: 'pics/nope.png', caption: 'sick' }, 42],
  }, 0, fx.mediaDir);
  assert.strictEqual(q.type, 'clues');
  assert.strictEqual(q.clues.length, 4);
  assert.deepStrictEqual(q.clues[0], { imageFile: 'pics/red.svg', caption: '', url: '/media/pics/red.svg', thumbUrl: '/thumbs/pics/red.svg', ok: true, status: 'ok' });
  assert.strictEqual(q.clues[1].imageFile, 'pics/red.svg', 'backslashes normalized');
  assert.strictEqual(q.clues[1].caption, 'Ra');
  assert.deepStrictEqual([q.clues[2].ok, q.clues[2].status, q.clues[2].url], [false, 'missing', null]);
  assert.strictEqual(q.clues[3].status, 'invalid');
  assert.ok(q.warnings.some((w) => w.startsWith('Picture 3') && w.includes('not found')));
  assert.ok(q.warnings.some((w) => w.startsWith('Picture 4')));
  assert.strictEqual(q.pointsPerClue, 0);

  const empty = normalizeQuestion({ id: 'e', type: 'clues', prompt: 'p', answer: 'a' }, 0, fx.mediaDir);
  assert.deepStrictEqual(empty.clues, []);
  assert.ok(empty.warnings.some((w) => w.includes('No pictures')));
  const many = normalizeQuestion({ id: 'm', type: 'clues', prompt: 'p', answer: 'a', clues: Array(15).fill('pics/red.svg') }, 0, fx.mediaDir);
  assert.strictEqual(many.clues.length, Clues.MAX);
});

test('clue scoring: fixed by default, or dropping per extra picture', () => {
  const four = [{}, {}, {}, {}];
  assert.strictEqual(Clues.value({ clues: four }, 4, 5), 5, 'default points, fixed');
  assert.strictEqual(Clues.value({ clues: four, points: 8 }, 3), 8);
  const drop = { clues: four, points: 8, pointsPerClue: 2, minPoints: 3 };
  assert.deepStrictEqual([0, 1, 2, 3, 4].map((n) => Clues.value(drop, n)), [8, 8, 6, 4, 3]);
  assert.deepStrictEqual([-1, 2.7, 9, 'x'].map((n) => Clues.clampShown({ clues: four }, n)), [0, 2, 4, 0]);
});

const QS = [
  { id: 'c', type: 'clues', points: 6, pointsPerClue: 1, minPoints: 2, clues: [{}, {}, {}] },
  { id: 't', type: 'text' },
];
const questions = { get: (id) => QS.find((q) => q.id === id) || null, list: () => QS };
const run = (s, ...cmds) => cmds.reduce((st, c) => applyCommand(st, c, questions), s);

test('showing and hiding pictures', () => {
  let s = run(defaultState(), { type: 'addTeam' }, { type: 'select', id: 'c' });
  assert.strictEqual(s.cluesShown, 0);
  // Showing a picture from standby brings the question up.
  s = run(s, { type: 'cluesNext' });
  assert.deepStrictEqual([s.stage, s.cluesShown], ['question', 1]);
  s = run(s, { type: 'cluesNext' }, { type: 'cluesNext' });
  assert.strictEqual(s.cluesShown, 3);
  assert.strictEqual(run(s, { type: 'cluesNext' }), s, 'no more pictures');
  s = run(s, { type: 'cluesHide' });
  assert.strictEqual(s.cluesShown, 2);
  s = run(s, { type: 'cluesShow', count: 1 });
  assert.strictEqual(s.cluesShown, 1);
  s = run(s, { type: 'cluesAll' });
  assert.strictEqual(s.cluesShown, 3);
  // Frozen while a team answers; reset when another question is selected.
  // (The buzzers opened by themselves when the first picture brought the question up.)
  s = run(s, { type: 'cluesShow', count: 1 });
  assert.ok(s.buzzer.open);
  s = run(s, { type: 'buzz', teamId: s.teams[0].id });
  assert.ok(s.buzzer.winner);
  assert.strictEqual(run(s, { type: 'cluesNext' }), s);
  // Correct with the clue value: 6 - 1 * (1 - 1) = 6.
  s = run(s, { type: 'judge', result: 'correct' });
  assert.strictEqual(s.teams[0].score, 6);
  s = run(s, { type: 'cluesAll' }, { type: 'select', id: 't' });
  assert.strictEqual(s.cluesShown, 0);
  assert.strictEqual(run(s, { type: 'cluesNext' }), s, 'not a clue question');
});

test('clue progress survives sanitizing, clamped to the pictures', () => {
  const s = sanitizeState({ questionId: 'c', stage: 'question', cluesShown: 9 }, questions);
  assert.strictEqual(s.cluesShown, 3);
  assert.strictEqual(sanitizeState({ questionId: 't', cluesShown: 2 }, questions).cluesShown, 0);
});
