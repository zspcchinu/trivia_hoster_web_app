'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { applyCommand, defaultState, sanitizeState } = require('../server/state');

const QS = [
  { id: 't', type: 'text', points: 3 },
  { id: 'v', type: 'video', points: null },
];
const questions = { get: (id) => QS.find((q) => q.id === id) || null, list: () => QS };
const run = (state, ...cmds) => cmds.reduce((s, c) => applyCommand(s, c, questions), state);

function withTeams(...names) {
  return run(defaultState(), ...names.map((name) => ({ type: 'addTeam', name })));
}
const ids = (s) => s.teams.map((t) => t.id);
const score = (s, id) => s.teams.find((t) => t.id === id).score;

test('teams can be added, renamed and removed (any number)', () => {
  let s = withTeams('Red', '', '  Blue   Team  ');
  assert.deepStrictEqual(s.teams.map((t) => t.name), ['Red', 'Team 2', 'Blue Team']);
  assert.deepStrictEqual(ids(s), ['team1', 'team2', 'team3']);
  assert.strictEqual(new Set(s.teams.map((t) => t.color)).size, 3, 'distinct colours');
  s = run(s, { type: 'renameTeam', id: 'team2', name: 'Green' });
  assert.strictEqual(s.teams[1].name, 'Green');
  assert.strictEqual(run(s, { type: 'renameTeam', id: 'team2', name: '   ' }), s, 'empty names are ignored');
  s = run(s, { type: 'removeTeam', id: 'team1' }, { type: 'addTeam', name: 'New' });
  assert.deepStrictEqual(ids(s), ['team2', 'team3', 'team4'], 'ids are never reused');
  s = run(defaultState(), ...Array.from({ length: 12 }, (_, i) => ({ type: 'addTeam', name: 'T' + i })));
  assert.strictEqual(s.teams.length, 12);
});

test('scores can be adjusted and reset', () => {
  let s = withTeams('A', 'B');
  s = run(s, { type: 'adjustScore', id: 'team1', delta: 2 }, { type: 'adjustScore', id: 'team1', delta: -0.5 });
  assert.strictEqual(score(s, 'team1'), 1.5);
  assert.strictEqual(run(s, { type: 'adjustScore', id: 'team1', delta: 'x' }), s);
  s = run(s, { type: 'resetScores' });
  assert.strictEqual(score(s, 'team1'), 0);
});

test('showing a question opens the buzzers; revealing the answer closes them', () => {
  let s = run(withTeams('A', 'B'), { type: 'select', id: 't' });
  assert.strictEqual(s.buzzer.open, false);
  s = run(s, { type: 'nextStage' });
  assert.strictEqual(s.buzzer.open, true);
  s = run(s, { type: 'nextStage' });
  assert.strictEqual(s.buzzer.open, false);
});

test('auto-open can be switched off, and buzzers need teams', () => {
  let s = run(withTeams('A'), { type: 'setAutoOpenBuzzers', on: false }, { type: 'select', id: 't' }, { type: 'nextStage' });
  assert.strictEqual(s.buzzer.open, false);
  s = run(s, { type: 'buzzerToggle' });
  assert.strictEqual(s.buzzer.open, true);
  const none = run(defaultState(), { type: 'select', id: 't' }, { type: 'nextStage' });
  assert.strictEqual(none.buzzer.open, false);
  assert.strictEqual(run(none, { type: 'buzzerOpen' }), none);
});

test('first buzz wins; later buzzes are recorded in order; closed buzzers ignore presses', () => {
  let s = run(withTeams('A', 'B', 'C'), { type: 'select', id: 't' });
  assert.strictEqual(run(s, { type: 'buzz', teamId: 'team1' }), s, 'closed before the question is shown');
  s = run(s, { type: 'nextStage' },
    { type: 'buzz', teamId: 'team2', at: 100 },
    { type: 'buzz', teamId: 'team1', at: 120 },
    { type: 'buzz', teamId: 'team2', at: 130 }, // duplicate press is ignored
    { type: 'buzz', teamId: 'nope' });
  assert.strictEqual(s.buzzer.winner, 'team2');
  assert.deepStrictEqual(s.buzzer.order.map((o) => o.teamId), ['team2', 'team1']);
});

test('every team is listed however late it buzzes, once per round', () => {
  let s = run(withTeams('A', 'B', 'C'), { type: 'select', id: 't' }, { type: 'nextStage' },
    { type: 'buzz', teamId: 'team1', at: 1000 },
    { type: 'buzz', teamId: 'team3', at: 4500 },   // 3.5 s later
    { type: 'buzz', teamId: 'team2', at: 61000 },  // a minute later
    { type: 'buzz', teamId: 'team3', at: 70000 }); // repeat press
  assert.deepStrictEqual(s.buzzer.order, [
    { teamId: 'team1', at: 1000 }, { teamId: 'team3', at: 4500 }, { teamId: 'team2', at: 61000 },
  ]);
});

test('buzzes are ignored while the TV is on standby', () => {
  let s = run(withTeams('A'), { type: 'select', id: 't' }, { type: 'nextStage' }, { type: 'standby' });
  assert.strictEqual(s.buzzer.open, true, 'round stays open for when the question comes back');
  assert.strictEqual(run(s, { type: 'buzz', teamId: 'team1' }), s);
  s = run(s, { type: 'stage', stage: 'question' }, { type: 'buzz', teamId: 'team1' });
  assert.strictEqual(s.buzzer.winner, 'team1');
});

test('correct awards the question points (default 5) and closes the round', () => {
  let s = run(withTeams('A', 'B'), { type: 'select', id: 't' }, { type: 'nextStage' }, { type: 'buzz', teamId: 'team2' });
  s = run(s, { type: 'judge', result: 'correct' });
  assert.strictEqual(score(s, 'team2'), 3);
  assert.strictEqual(s.buzzer.open, false);
  assert.deepStrictEqual([s.buzzer.result.kind, s.buzzer.result.teamId, s.buzzer.result.points], ['correct', 'team2', 3]);
  assert.strictEqual(run(s, { type: 'judge', result: 'correct' }), s, 'cannot be scored twice');
  let v = run(withTeams('A'), { type: 'select', id: 'v' }, { type: 'nextStage' }, { type: 'buzz', teamId: 'team1' },
    { type: 'judge', result: 'correct' });
  assert.strictEqual(score(v, 'team1'), 5, 'no points on the question -> 5');
});

test('wrong locks that team out and reopens for the others; all wrong closes', () => {
  let s = run(withTeams('A', 'B'), { type: 'select', id: 't' }, { type: 'nextStage' }, { type: 'buzz', teamId: 'team1' });
  s = run(s, { type: 'judge', result: 'wrong' });
  assert.deepStrictEqual([s.buzzer.open, s.buzzer.winner, s.buzzer.lockedOut], [true, null, ['team1']]);
  assert.strictEqual(s.buzzer.result.kind, 'wrong');
  assert.strictEqual(score(s, 'team1'), 0);
  assert.strictEqual(run(s, { type: 'buzz', teamId: 'team1' }), s, 'locked-out team cannot buzz');
  s = run(s, { type: 'buzz', teamId: 'team2' }, { type: 'judge', result: 'wrong' });
  assert.strictEqual(s.buzzer.open, false, 'nobody left');
  assert.strictEqual(run(s, { type: 'judge', result: 'correct' }), s, 'no winner -> nothing to judge');
});

test('a buzz pauses a playing video', () => {
  let s = run(withTeams('A'), { type: 'select', id: 'v' }, { type: 'nextStage' });
  assert.strictEqual(s.video.playing, true);
  const seq = s.video.cmdSeq;
  s = run(s, { type: 'buzz', teamId: 'team1' });
  assert.strictEqual(s.video.playing, false);
  assert.strictEqual(s.video.cmdSeq, seq + 1);
});

test('selecting another question resets the round but keeps teams and scores', () => {
  let s = run(withTeams('A'), { type: 'select', id: 't' }, { type: 'nextStage' }, { type: 'buzz', teamId: 'team1' },
    { type: 'judge', result: 'correct' }, { type: 'select', id: 'v' });
  assert.strictEqual(score(s, 'team1'), 3);
  assert.deepStrictEqual([s.buzzer.open, s.buzzer.winner, s.buzzer.result], [false, null, null]);
});

test('removing a team clears it from the buzzer', () => {
  let s = run(withTeams('A', 'B'), { type: 'select', id: 't' }, { type: 'nextStage' }, { type: 'buzz', teamId: 'team1' },
    { type: 'removeTeam', id: 'team1' });
  assert.strictEqual(s.buzzer.winner, null);
  assert.deepStrictEqual(s.buzzer.order, []);
});

test('going to standby and back does not wipe lockouts', () => {
  let s = run(withTeams('A', 'B'), { type: 'select', id: 't' }, { type: 'nextStage' }, { type: 'buzz', teamId: 'team1' },
    { type: 'judge', result: 'wrong' }, { type: 'standby' }, { type: 'stage', stage: 'question' });
  assert.deepStrictEqual(s.buzzer.lockedOut, ['team1']);
});

test('teams and settings survive sanitizing; junk is repaired', () => {
  const saved = run(withTeams('A', 'B'), { type: 'adjustScore', id: 'team2', delta: 5 }, { type: 'setAutoOpenBuzzers', on: false });
  const s = sanitizeState(JSON.parse(JSON.stringify(saved)), questions);
  assert.deepStrictEqual(s.teams, saved.teams);
  assert.strictEqual(s.teamSeq, 2);
  assert.strictEqual(s.settings.autoOpenBuzzers, false);
  const junk = sanitizeState({ teams: [{ id: 'x', name: 5, color: 'red', score: 'NaN' }, null, { id: 'x' }],
    buzzer: { winner: 'ghost', open: true, order: 'no' } }, questions);
  assert.strictEqual(junk.teams.length, 1);
  assert.strictEqual(junk.teams[0].score, 0);
  assert.match(junk.teams[0].color, /^#[0-9a-f]{6}$/i);
  assert.strictEqual(junk.buzzer.winner, null);
});

test('judging with points typed on /control, and the question penalty for wrong answers', () => {
  const qs = [
    { id: 'p', type: 'text', points: 3, penalty: 2 },
    { id: 'n', type: 'text' },
  ];
  const questions = { get: (id) => qs.find((q) => q.id === id) || null, list: () => qs };
  const run = (s, ...cmds) => cmds.reduce((st, c) => applyCommand(st, c, questions), s);
  const scoreOf = (s, id) => s.teams.find((t) => t.id === id).score;
  let s = run(defaultState(), { type: 'addTeam' }, { type: 'addTeam' }, { type: 'addTeam' });
  const [a, b, c] = s.teams.map((t) => t.id);
  s = run(s, { type: 'select', id: 'p' }, { type: 'stage', stage: 'question' });
  // Wrong with the question's penalty.
  s = run(s, { type: 'buzz', teamId: a }, { type: 'judge', result: 'wrong' });
  assert.strictEqual(scoreOf(s, a), -2);
  assert.strictEqual(s.buzzer.result.points, -2);
  // Wrong with a typed penalty, then correct with typed points.
  s = run(s, { type: 'buzz', teamId: b }, { type: 'judge', result: 'wrong', points: 0.5 });
  assert.strictEqual(scoreOf(s, b), -0.5);
  s = run(s, { type: 'buzz', teamId: c }, { type: 'judge', result: 'correct', points: 10 });
  assert.strictEqual(scoreOf(s, c), 10);
  assert.strictEqual(s.buzzer.result.points, 10);
  // Junk points fall back to the question's; no penalty by default.
  s = run(s, { type: 'select', id: 'n' }, { type: 'stage', stage: 'question' });
  s = run(s, { type: 'buzz', teamId: a }, { type: 'judge', result: 'wrong', points: 'lots' });
  assert.deepStrictEqual([scoreOf(s, a), s.buzzer.result.points], [-2, 0]);
  s = run(s, { type: 'buzz', teamId: b }, { type: 'judge', result: 'correct', points: Infinity });
  assert.strictEqual(scoreOf(s, b), 4.5);
});

test('the answer timer starts at the first buzz (default 5 s) and stops when judged', () => {
  let s = run(withTeams('Red', 'Blue'), { type: 'select', id: 't' }, { type: 'stage', stage: 'question' });
  assert.strictEqual(s.settings.answerSeconds, 5);
  assert.strictEqual(s.buzzer.timer, null);
  s = run(s, { type: 'buzz', teamId: 'team1', at: 1, now: 1000 });
  assert.deepStrictEqual(s.buzzer.timer, { seconds: 5, startedAt: 1000 });
  s = run(s, { type: 'buzz', teamId: 'team2', at: 2, now: 1500 });
  assert.deepStrictEqual(s.buzzer.timer, { seconds: 5, startedAt: 1000 }, 'later buzzes do not restart it');
  // Wrong: the next team's first buzz gets a fresh timer.
  s = run(s, { type: 'judge', result: 'wrong' });
  assert.strictEqual(s.buzzer.timer, null);
  s = run(s, { type: 'buzz', teamId: 'team2', at: 3, now: 9000 });
  assert.deepStrictEqual(s.buzzer.timer, { seconds: 5, startedAt: 9000 });
  assert.strictEqual(run(s, { type: 'judge', result: 'correct' }).buzzer.timer, null);
  assert.strictEqual(run(s, { type: 'buzzerReset' }).buzzer.timer, null);
  assert.strictEqual(run(s, { type: 'removeTeam', id: 'team2' }).buzzer.timer, null);
});

test('the answer time can be changed or switched off', () => {
  let s = withTeams('Red');
  s = run(s, { type: 'setAnswerSeconds', seconds: 10 });
  assert.strictEqual(s.settings.answerSeconds, 10);
  for (const bad of [-1, 'x', null, NaN]) assert.strictEqual(run(s, { type: 'setAnswerSeconds', seconds: bad }), s, String(bad));
  assert.strictEqual(run(s, { type: 'setAnswerSeconds', seconds: 9999 }).settings.answerSeconds, 600);
  s = run(s, { type: 'setAnswerSeconds', seconds: 0 }, { type: 'select', id: 't' }, { type: 'stage', stage: 'question' },
    { type: 'buzz', teamId: 'team1', at: 1, now: 5 });
  assert.strictEqual(s.buzzer.winner, 'team1');
  assert.strictEqual(s.buzzer.timer, null, '0 = no timer');
});

test('the answer timer and its setting survive a restart', () => {
  let s = run(withTeams('Red'), { type: 'setAnswerSeconds', seconds: 8 }, { type: 'select', id: 't' },
    { type: 'stage', stage: 'question' }, { type: 'buzz', teamId: 'team1', at: 1, now: 42 });
  const back = sanitizeState(JSON.parse(JSON.stringify(s)), questions);
  assert.strictEqual(back.settings.answerSeconds, 8);
  assert.deepStrictEqual(back.buzzer.timer, { seconds: 8, startedAt: 42 });
  assert.strictEqual(sanitizeState({}, questions).settings.answerSeconds, 5);
  assert.strictEqual(sanitizeState({ buzzer: { timer: { seconds: 5, startedAt: 1 } } }, questions).buzzer.timer, null, 'no winner, no timer');
});

test('answer timer countdown maths', () => {
  const AnswerTimer = require('../public/shared/answer-timer.js');
  const t = { seconds: 5, startedAt: 1000 };
  assert.strictEqual(AnswerTimer.remainingAt(t, 1000), 5000);
  assert.strictEqual(AnswerTimer.label(AnswerTimer.remainingAt(t, 1001)), '5');
  assert.strictEqual(AnswerTimer.label(AnswerTimer.remainingAt(t, 5000)), '1');
  assert.strictEqual(AnswerTimer.label(AnswerTimer.remainingAt(t, 7000)), '0');
  assert.strictEqual(AnswerTimer.fraction(t, 2500), 0.5);
  assert.strictEqual(AnswerTimer.fraction(t, -10), 0);
  assert.strictEqual(AnswerTimer.remainingAt(null, 0), null);
});
