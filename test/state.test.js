'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { applyCommand, applyPlayback, defaultState, stagesFor, sanitizeState } = require('../server/state');

const QS = [
  { id: 't', type: 'text' },
  { id: 'i', type: 'image' },
  { id: 'v', type: 'video' },
];
const questions = {
  get: (id) => QS.find((q) => q.id === id) || null,
  list: () => QS,
};

const run = (state, ...cmds) => cmds.reduce((s, c) => applyCommand(s, c, questions), state);
const at = (id, stage) => run(defaultState(), { type: 'select', id }, ...(stage ? [{ type: 'stage', stage }] : []));

test('stage list depends on question type', () => {
  assert.deepStrictEqual(stagesFor(QS[0]), ['standby', 'question', 'answer']);
  assert.deepStrictEqual(stagesFor(QS[2]), ['standby', 'question', 'answer', 'full']);
  assert.deepStrictEqual(stagesFor(null), ['standby']);
});

test('nextStage / prevStage walk the stage order and stop at the ends', () => {
  let s = at('t');
  assert.strictEqual(s.stage, 'standby');
  s = run(s, { type: 'prevStage' });
  assert.strictEqual(s.stage, 'standby');
  s = run(s, { type: 'nextStage' });
  assert.strictEqual(s.stage, 'question');
  s = run(s, { type: 'nextStage' });
  assert.strictEqual(s.stage, 'answer');
  const end = run(s, { type: 'nextStage' });
  assert.strictEqual(end, s, 'text questions have no full stage; unchanged object returned');
  s = run(s, { type: 'prevStage' }, { type: 'prevStage' });
  assert.strictEqual(s.stage, 'standby');
});

test('"full" is only allowed for video questions', () => {
  const t = at('t', 'answer');
  assert.strictEqual(run(t, { type: 'stage', stage: 'full' }), t);
  const v = at('v', 'answer');
  assert.strictEqual(run(v, { type: 'stage', stage: 'full' }).stage, 'full');
});

test('selecting a question resets to standby and clears flags', () => {
  let s = at('i', 'answer');
  s = run(s, { type: 'toggleHighlights' }, { type: 'showImage' });
  assert.strictEqual(s.highlights, true);
  assert.strictEqual(s.imageShown, true);
  const seq = s.video.cmdSeq;
  s = run(s, { type: 'select', id: 'v' });
  assert.strictEqual(s.questionId, 'v');
  assert.strictEqual(s.stage, 'standby');
  assert.strictEqual(s.highlights, false);
  assert.strictEqual(s.imageShown, false);
  assert.strictEqual(s.video.playing, false);
  assert.ok(s.video.cmdSeq > seq);
});

test('next/prev question moves through the list and stops at the ends', () => {
  let s = run(defaultState(), { type: 'nextQuestion' });
  assert.strictEqual(s.questionId, 't', 'nothing selected -> first');
  s = run(s, { type: 'nextQuestion' }, { type: 'nextQuestion' });
  assert.strictEqual(s.questionId, 'v');
  assert.strictEqual(run(s, { type: 'nextQuestion' }), s);
  s = run(s, { type: 'prevQuestion' });
  assert.strictEqual(s.questionId, 'i');
  assert.strictEqual(run(defaultState(), { type: 'prevQuestion' }).questionId, 'v', 'nothing selected -> last');
});

test('video commands bump cmdSeq and set mode/playing', () => {
  let s = at('v');
  const seq0 = s.video.cmdSeq;
  s = run(s, { type: 'stage', stage: 'question' });
  assert.deepStrictEqual([s.video.mode, s.video.playing, s.video.cmdSeq], ['question', true, seq0 + 1]);
  s = run(s, { type: 'playPause' });
  assert.deepStrictEqual([s.video.playing, s.video.cmdSeq], [false, seq0 + 2]);
  s = run(s, { type: 'replayClip' });
  assert.deepStrictEqual([s.video.mode, s.video.playing, s.video.position], ['question', true, null]);

  // The reveal clip can play straight from the question, without the answer text.
  s = run(s, { type: 'playFull' });
  assert.deepStrictEqual([s.stage, s.video.mode, s.video.playing, s.answerText], ['full', 'full', true, false]);
  s = run(s, { type: 'prevStage' });
  assert.deepStrictEqual([s.stage, s.video.playing], ['question', false]);
  // After the text answer, the reveal clip keeps the text up.
  s = run(s, { type: 'stage', stage: 'answer' }, { type: 'playFull' });
  assert.deepStrictEqual([s.stage, s.video.mode, s.video.playing, s.answerText], ['full', 'full', true, true]);
  s = run(s, { type: 'standby' });
  assert.deepStrictEqual([s.stage, s.answerText], ['standby', false]);
  assert.strictEqual(run(s, { type: 'playFull' }), s, 'no reveal clip from standby');
});

test('answer text is separate from the reveal clip for video and audio questions', () => {
  let s = run(at('v'), { type: 'stage', stage: 'question' });
  // Space: question → reveal clip (no text) → reveal clip + text → stays.
  s = run(s, { type: 'nextStage' });
  assert.deepStrictEqual([s.stage, s.video.mode, s.answerText], ['full', 'full', false]);
  s = run(s, { type: 'nextStage' });
  assert.deepStrictEqual([s.stage, s.answerText], ['full', true]);
  assert.strictEqual(run(s, { type: 'nextStage' }), s);
  // Toggling the text during the clip leaves the clip alone.
  const seq = s.video.cmdSeq;
  s = run(s, { type: 'answerText' });
  assert.deepStrictEqual([s.stage, s.answerText, s.video.cmdSeq], ['full', false, seq]);
  s = run(s, { type: 'answerText', on: true });
  assert.strictEqual(s.answerText, true);
  // Back: hide the text first, then leave the clip.
  s = run(s, { type: 'prevStage' });
  assert.deepStrictEqual([s.stage, s.answerText], ['full', false]);
  s = run(s, { type: 'prevStage' });
  assert.strictEqual(s.stage, 'question');
  // From the question, the text alone: the answer stage, with no reveal clip.
  s = run(s, { type: 'answerText' });
  assert.deepStrictEqual([s.stage, s.video.mode], ['answer', 'question']);
  s = run(s, { type: 'answerText' });
  assert.strictEqual(s.stage, 'question');
  // Replay from the reveal clip goes back to the question while the text is hidden.
  s = run(s, { type: 'playFull' }, { type: 'replayClip' });
  assert.deepStrictEqual([s.stage, s.video.mode, s.answerText], ['question', 'question', false]);
  // Text questions keep the old order.
  let t = run(at('t'), { type: 'nextStage' }, { type: 'nextStage' });
  assert.strictEqual(t.stage, 'answer');
  assert.strictEqual(run(t, { type: 'nextStage' }), t);
});

test('replayClip from standby shows the question', () => {
  const s = run(at('v'), { type: 'replayClip' });
  assert.strictEqual(s.stage, 'question');
  assert.strictEqual(s.video.playing, true);
});

test('image show/hide only for image questions; showing from standby brings up the question', () => {
  const t = at('t', 'question');
  assert.strictEqual(run(t, { type: 'showImage' }), t);
  let s = at('i');
  s = run(s, { type: 'showImage' });
  assert.deepStrictEqual([s.imageShown, s.stage], [true, 'question']);
  s = run(s, { type: 'toggleImage' });
  assert.strictEqual(s.imageShown, false);
});

test('highlight toggle and set', () => {
  let s = at('t', 'question');
  s = run(s, { type: 'toggleHighlights' });
  assert.strictEqual(s.highlights, true);
  assert.strictEqual(run(s, { type: 'setHighlights', on: true }), s);
  assert.strictEqual(run(s, { type: 'setHighlights', on: false }).highlights, false);
});

test('invalid commands and unknown ids are ignored without throwing', () => {
  const s = at('t', 'question');
  for (const cmd of [null, undefined, 42, 'x', {}, { type: 'nope' }, { type: 'select', id: 'missing' },
    { type: 'stage', stage: 'bogus' }, { type: 'select', id: 't' }]) {
    assert.strictEqual(applyCommand(s, cmd, questions), s, JSON.stringify(cmd));
  }
  // no question selected: nothing but select/next/prev does anything
  const d = defaultState();
  for (const type of ['nextStage', 'playPause', 'playFull', 'showImage', 'replayClip']) {
    assert.strictEqual(applyCommand(d, { type }, questions), d, type);
  }
});

test('playback reports update status, and ended/paused clear playing for the current command', () => {
  let s = at('v', 'question');
  const seq = s.video.cmdSeq;
  s = applyPlayback(s, { questionId: 'v', cmdSeq: seq, status: 'playing', time: 1.2, duration: 9, mode: 'question' });
  assert.deepStrictEqual([s.playback.status, s.playback.time, s.video.playing, s.video.position], ['playing', 1.2, true, 1.2]);
  s = applyPlayback(s, { questionId: 'v', cmdSeq: seq, status: 'ended', time: 3.5 });
  assert.deepStrictEqual([s.playback.status, s.video.playing, s.video.cmdSeq], ['ended', false, seq]);
  // stale report for an old command doesn't touch video
  const s2 = run(s, { type: 'replayClip' });
  const s3 = applyPlayback(s2, { questionId: 'v', cmdSeq: seq, status: 'paused', time: 0 });
  assert.strictEqual(s3.video.playing, true);
  // report for another question is ignored entirely
  assert.strictEqual(applyPlayback(s2, { questionId: 't', status: 'error' }), s2);
});

test('sanitizeState repairs junk', () => {
  assert.deepStrictEqual(sanitizeState('garbage', questions), defaultState());
  const s = sanitizeState({ questionId: 't', stage: 'full', imageShown: true, video: { cmdSeq: -3, playing: true } }, questions);
  assert.strictEqual(s.questionId, 't');
  assert.strictEqual(s.stage, 'standby', 'full is invalid for text');
  assert.strictEqual(s.imageShown, false);
  assert.strictEqual(s.video.cmdSeq, 0);
  assert.strictEqual(s.video.playing, false);
  assert.strictEqual(sanitizeState({ questionId: 'gone', stage: 'answer' }, questions).questionId, null);
});

test('done questions: marking the selected one goes to standby with nothing selected', () => {
  let s = at('v', 'question');
  s = run(s, { type: 'markDone' });
  assert.deepStrictEqual(s.done, { '': ['v'] });
  assert.strictEqual(s.questionId, null);
  assert.strictEqual(s.stage, 'standby');
  assert.strictEqual(s.video.playing, false);
  // Marking again or an unknown id changes nothing.
  assert.strictEqual(run(s, { type: 'markDone', id: 'v' }), s);
  assert.strictEqual(run(s, { type: 'markDone', id: 'nope' }), s);
  assert.strictEqual(run(s, { type: 'markDone' }), s, 'nothing selected');
  // Another question by id: the selection stays.
  s = run(s, { type: 'select', id: 't' }, { type: 'markDone', id: 'i' });
  assert.deepStrictEqual([s.questionId, s.done['']], ['t', ['v', 'i']]);
  s = run(s, { type: 'undoDone', id: 'v' });
  assert.deepStrictEqual(s.done[''], ['i']);
  s = run(s, { type: 'clearDone' });
  assert.deepStrictEqual(s.done, {});
});

test('done questions are kept per set and survive sanitizing', () => {
  const s = sanitizeState({ done: { a: ['v', 'v', 3, 't'], b: 'junk' }, activeSet: 'a' }, questions);
  assert.deepStrictEqual(s.done, { a: ['v', 't'] });
  assert.deepStrictEqual(sanitizeState({ done: ['v'] }, questions).done, {});
});
