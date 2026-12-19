'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Grid = require('../public/shared/grid.js');
const { applyCommand, defaultState, sanitizeState } = require('../server/state');
const { normalizeQuestion } = require('../server/questions');
const { makeFixture } = require('./helpers');

const GQ = { id: 'g', type: 'grid', grid: [3, 3], points: 9, minPoints: 1, pointsPerTile: 1, imageFile: 'x.svg' };
const IQ = { id: 'i', type: 'image', points: 5, imageFile: 'y.svg' };
const QS = [{ id: 't', type: 'text', points: 1 }, GQ, IQ];
const questions = { get: (id) => QS.find((q) => q.id === id) || null, list: () => QS };
const run = (state, ...cmds) => cmds.reduce((s, c) => applyCommand(s, c, questions), state);
const withTeam = () => run(defaultState(), { type: 'addTeam', name: 'Red' }, { type: 'select', id: 'g' });

// ------------------------------------------------------------------ shared module

test('grid sizes are parsed and clamped', () => {
  assert.deepStrictEqual(Grid.parseSize(4), [4, 4]);
  assert.deepStrictEqual(Grid.parseSize([5, 3]), [5, 3]);
  assert.deepStrictEqual(Grid.parseSize('4x2'), [4, 2]);
  assert.deepStrictEqual(Grid.parseSize('4 × 2'), [4, 2]);
  assert.deepStrictEqual(Grid.parseSize([50, 0]), [10, 1]);
  assert.deepStrictEqual(Grid.parseSize(1), [2, 2], '1x1 would show everything at once');
  assert.strictEqual(Grid.parseSize('big'), null);
  assert.strictEqual(Grid.parseSize([3]), null);
});

test('tile rectangles cover the image row by row', () => {
  assert.deepStrictEqual(Grid.cellRect(3, 3, 0), { x: 0, y: 0, w: 1 / 3, h: 1 / 3 });
  assert.deepStrictEqual(Grid.cellRect(3, 3, 5), { x: 2 / 3, y: 1 / 3, w: 1 / 3, h: 1 / 3 });
  assert.deepStrictEqual(Grid.cellRect(4, 2, 7), { x: 0.75, y: 0.5, w: 0.25, h: 0.5 });
});

test('a tile counts as open only when reveals cover all of it, even across grid sizes', () => {
  const left = Grid.cellRect(2, 2, 0); // top-left quarter
  assert.strictEqual(Grid.covered(left, [left]), true);
  assert.strictEqual(Grid.covered(left, []), false);
  // The 4x4 tiles inside that quarter are open; their neighbours are not.
  assert.strictEqual(Grid.covered(Grid.cellRect(4, 4, 0), [left]), true);
  assert.strictEqual(Grid.covered(Grid.cellRect(4, 4, 5), [left]), true);
  assert.strictEqual(Grid.covered(Grid.cellRect(4, 4, 2), [left]), false);
  // A 3x3 tile straddling the quarter is only partly open.
  assert.strictEqual(Grid.covered(Grid.cellRect(3, 3, 4), [left]), false);
  // Two 4x4 halves together cover a 2x2 tile.
  const halves = [0, 1, 4, 5].map((i) => Grid.cellRect(4, 4, i));
  assert.strictEqual(Grid.covered(left, halves), true);
  assert.strictEqual(Grid.covered(left, halves.slice(1)), false);
  assert.deepStrictEqual(Grid.openCells({ cols: 2, rows: 2, reveals: halves }), [0]);
});

test('points drop by pointsPerTile after the first tile, down to minPoints', () => {
  assert.strictEqual(Grid.value(GQ, 0), 9);
  assert.strictEqual(Grid.value(GQ, 1), 9, 'the first tile is free');
  assert.strictEqual(Grid.value(GQ, 2), 8);
  assert.strictEqual(Grid.value(GQ, 9), 1);
  assert.strictEqual(Grid.value(GQ, 30), 1);
  assert.strictEqual(Grid.value({ ...GQ, points: 10, pointsPerTile: 2, minPoints: 3 }, 4), 4);
  assert.strictEqual(Grid.value({ ...GQ, points: 10, pointsPerTile: 2, minPoints: 3 }, 9), 3);
  assert.strictEqual(Grid.value({ ...GQ, points: 5, pointsPerTile: 0.5 }, 4), 3.5);
});

test('hit testing maps a point in the drawn image to a tile', () => {
  const box = { x: 10, y: 20, w: 300, h: 150 };
  assert.strictEqual(Grid.hitTest(box, 3, 3, 11, 21), 0);
  assert.strictEqual(Grid.hitTest(box, 3, 3, 309, 169), 8);
  assert.strictEqual(Grid.hitTest(box, 3, 3, 160, 95), 4);
  assert.strictEqual(Grid.hitTest(box, 3, 3, 5, 21), -1, 'left of the image');
  assert.strictEqual(Grid.hitTest(null, 3, 3, 50, 50), -1);
});

// ------------------------------------------------------------------ loader

test('grid questions load with defaults and warnings', () => {
  const fx = makeFixture();
  try {
    const q = normalizeQuestion({ id: 'a', type: 'grid', prompt: 'p', answer: 'a', imageFile: 'pics/red.svg' }, 0, fx.mediaDir);
    assert.strictEqual(q.type, 'grid');
    assert.deepStrictEqual(q.grid, [3, 3]);
    assert.strictEqual(q.points, 9, 'defaults to one point per tile');
    assert.strictEqual(q.minPoints, 1);
    assert.strictEqual(q.pointsPerTile, 1);
    assert.ok(q.media.ok && q.media.thumbUrl);
    assert.deepStrictEqual(q.warnings, []);

    const b = normalizeQuestion({ id: 'b', type: 'grid', prompt: 'p', answer: 'a', imageFile: 'pics/red.svg',
      grid: '4x2', points: 5, minPoints: 9, pointsPerTile: -1 }, 0, fx.mediaDir);
    assert.deepStrictEqual(b.grid, [4, 2]);
    assert.strictEqual(b.minPoints, 5, 'minPoints cannot exceed points');
    assert.strictEqual(b.pointsPerTile, 1);
    assert.ok(b.warnings.some((w) => w.includes('pointsPerTile')));

    const c = normalizeQuestion({ id: 'c', type: 'grid', prompt: 'p', answer: 'a', imageFile: 'pics/nope.png', grid: 'huge' }, 0, fx.mediaDir);
    assert.deepStrictEqual(c.grid, [3, 3]);
    assert.ok(c.warnings.some((w) => w.includes('grid')));
    assert.ok(c.warnings.some((w) => w.includes('not found')));
  } finally {
    fx.cleanup();
  }
});

// ------------------------------------------------------------------ state

test('selecting a grid question starts it fully covered at its own size', () => {
  const s = run(defaultState(), { type: 'select', id: 'g' });
  assert.deepStrictEqual(s.grid, { cols: 3, rows: 3, reveals: [] });
  assert.strictEqual(run(s, { type: 'select', id: 't' }).grid, null);
});

test('revealing tiles adds areas; repeats and bad indexes are ignored', () => {
  let s = run(defaultState(), { type: 'select', id: 'g' }, { type: 'stage', stage: 'question' });
  s = run(s, { type: 'gridReveal', index: 4 });
  assert.deepStrictEqual(s.grid.reveals, [Grid.cellRect(3, 3, 4)]);
  assert.strictEqual(run(s, { type: 'gridReveal', index: 4 }), s);
  assert.strictEqual(run(s, { type: 'gridReveal', index: 9 }), s);
  assert.strictEqual(run(s, { type: 'gridReveal', index: -1 }), s);
  assert.strictEqual(run(s, { type: 'gridReveal', index: '2' }), s);
  s = run(s, { type: 'gridReveal', index: 0 });
  assert.strictEqual(s.grid.reveals.length, 2);
});

test('revealing on standby brings the question up and opens the buzzers', () => {
  let s = withTeam();
  assert.strictEqual(s.stage, 'standby');
  s = run(s, { type: 'gridReveal', index: 0 });
  assert.strictEqual(s.stage, 'question');
  assert.strictEqual(s.buzzer.open, true);
  assert.strictEqual(s.grid.reveals.length, 1);
});

test('resizing keeps what is uncovered; undo and cover all work', () => {
  let s = run(defaultState(), { type: 'select', id: 'g' }, { type: 'stage', stage: 'question' },
    { type: 'gridSize', cols: 2, rows: 2 }, { type: 'gridReveal', index: 0 });
  s = run(s, { type: 'gridSize', cols: 4, rows: 4 });
  assert.deepStrictEqual([s.grid.cols, s.grid.rows], [4, 4]);
  assert.deepStrictEqual(Grid.openCells(s.grid), [0, 1, 4, 5]);
  // Opening an already-open 4x4 tile does nothing.
  assert.strictEqual(run(s, { type: 'gridReveal', index: 5 }), s);
  s = run(s, { type: 'gridReveal', index: 15 });
  assert.strictEqual(s.grid.reveals.length, 2);
  s = run(s, { type: 'gridUndo' });
  assert.strictEqual(s.grid.reveals.length, 1);
  s = run(s, { type: 'gridCoverAll' });
  assert.deepStrictEqual(s.grid.reveals, []);
  assert.strictEqual(run(s, { type: 'gridUndo' }), s);
  assert.strictEqual(run(s, { type: 'gridSize', cols: 4, rows: 4 }), s, 'same size: no change');
  assert.deepStrictEqual([run(s, { type: 'gridSize', cols: 99, rows: 0 }).grid.cols], [10]);
  assert.strictEqual(run(s, { type: 'gridSize', cols: 'a', rows: 2 }), s);
});

test('grid commands do nothing for other question types', () => {
  const s = run(defaultState(), { type: 'select', id: 't' }, { type: 'stage', stage: 'question' });
  for (const cmd of [{ type: 'gridReveal', index: 0 }, { type: 'gridSize', cols: 4, rows: 4 }, { type: 'gridUndo' }, { type: 'gridCoverAll' }]) {
    assert.strictEqual(run(s, cmd), s, cmd.type);
  }
});

test('tiles are frozen while a team answers and after the answer is revealed', () => {
  let s = run(withTeam(), { type: 'stage', stage: 'question' }, { type: 'gridReveal', index: 0 });
  const teamId = s.teams[0].id;
  s = run(s, { type: 'buzz', teamId, at: 1 });
  assert.strictEqual(s.buzzer.winner, teamId);
  assert.strictEqual(run(s, { type: 'gridReveal', index: 1 }), s);
  s = run(s, { type: 'judge', result: 'wrong' });
  assert.strictEqual(run(s, { type: 'gridReveal', index: 1 }).grid.reveals.length, 2, 'unfrozen after judging');
  s = run(s, { type: 'stage', stage: 'answer' });
  assert.strictEqual(run(s, { type: 'gridReveal', index: 1 }), s);
});

test('a correct answer scores the current grid value', () => {
  let s = run(withTeam(), { type: 'stage', stage: 'question' });
  for (const i of [0, 1, 2]) s = run(s, { type: 'gridReveal', index: i });
  const teamId = s.teams[0].id;
  s = run(s, { type: 'buzz', teamId, at: 1 }, { type: 'judge', result: 'correct' });
  assert.strictEqual(s.teams[0].score, 7);
  assert.strictEqual(s.buzzer.result.points, 7);
});

test('saved grid state is repaired on load', () => {
  const raw = {
    questionId: 'g', stage: 'question',
    grid: { cols: 40, rows: 2, reveals: [{ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 2, y: 0, w: 1, h: 1 }, 'junk', null] },
  };
  const s = sanitizeState(raw, questions);
  assert.deepStrictEqual(s.grid, { cols: 10, rows: 2, reveals: [{ x: 0, y: 0, w: 0.5, h: 0.5 }] });
  assert.deepStrictEqual(sanitizeState({ questionId: 'g' }, questions).grid, { cols: 3, rows: 3, reveals: [] });
  assert.strictEqual(sanitizeState({ questionId: 't', grid: { cols: 3, rows: 3, reveals: [] } }, questions).grid, null);
});

// ------------------------------------------------------------------ image questions as a grid

test('an image question can be switched to a grid reveal before the picture is on the TV', () => {
  let s = run(defaultState(), { type: 'select', id: 'i' });
  assert.strictEqual(s.grid, null);
  assert.strictEqual(Grid.on(IQ, s), false);
  s = run(s, { type: 'gridMode', on: true });
  assert.deepStrictEqual(s.grid, { cols: 3, rows: 3, reveals: [] });
  assert.ok(Grid.on(IQ, s));
  assert.strictEqual(run(s, { type: 'toggleImage' }), s, 'no full image while the grid is on');
  s = run(s, { type: 'gridReveal', index: 4 });
  assert.strictEqual(s.stage, 'question');
  assert.strictEqual(run(s, { type: 'gridMode', on: false }), s, 'tiles open: stays on');
  s = run(s, { type: 'gridCoverAll' }, { type: 'gridMode', on: false });
  assert.strictEqual(s.grid, null);
  assert.strictEqual(run(s, { type: 'gridReveal', index: 0 }), s, 'no grid commands with the grid off');
  // A size can come with the switch; selecting another question turns it off.
  assert.deepStrictEqual(run(s, { type: 'gridMode', on: true, cols: 4, rows: 2 }).grid, { cols: 4, rows: 2, reveals: [] });
  assert.strictEqual(run(s, { type: 'gridMode' }, { type: 'select', id: 't' }, { type: 'select', id: 'i' }).grid, null);
});

test('the grid switch is refused once the picture is showing, and for other types', () => {
  const shown = run(defaultState(), { type: 'select', id: 'i' }, { type: 'showImage' });
  assert.strictEqual(run(shown, { type: 'gridMode', on: true }), shown);
  const answer = run(defaultState(), { type: 'select', id: 'i' }, { type: 'stage', stage: 'answer' });
  assert.strictEqual(run(answer, { type: 'gridMode', on: true }), answer);
  for (const id of ['t', 'g']) {
    const s = run(defaultState(), { type: 'select', id });
    assert.strictEqual(run(s, { type: 'gridMode', on: true }), s, id);
  }
});

test('an image question played as a grid keeps its normal points', () => {
  let s = run(defaultState(), { type: 'addTeam', name: 'Red' }, { type: 'select', id: 'i' }, { type: 'gridMode', on: true });
  for (const i of [0, 1, 2, 3]) s = run(s, { type: 'gridReveal', index: i });
  s = run(s, { type: 'buzz', teamId: s.teams[0].id, at: 1 }, { type: 'judge', result: 'correct' });
  assert.strictEqual(s.teams[0].score, 5);
});

test('a saved image grid survives a restart; without one the image is normal', () => {
  const g = { cols: 4, rows: 4, reveals: [{ x: 0, y: 0, w: 0.25, h: 0.25 }] };
  const s = sanitizeState({ questionId: 'i', stage: 'question', grid: g, imageShown: true }, questions);
  assert.deepStrictEqual(s.grid, g);
  assert.strictEqual(s.imageShown, false);
  assert.strictEqual(sanitizeState({ questionId: 'i' }, questions).grid, null);
});
