'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Clip = require('../public/shared/clip.js');
const { parseYouTube, normalizeQuestion } = require('../server/questions');
const { applyCommand, applyPlayback, defaultState, stagesFor, sanitizeState } = require('../server/state');
const { makeFixture, startServer, connectClient, emitCmd, nextState } = require('./helpers');

const ID = 'dQw4w9WgXcQ';

test('YouTube links of every common shape give the video id', () => {
  for (const link of [
    ID,
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}&t=42s&list=PL123`,
    `youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}&feature=share`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?t=10`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/embed/${ID}?start=5`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `  ${ID}  `,
  ]) {
    assert.deepStrictEqual(parseYouTube(link), { id: ID }, link);
  }
  for (const bad of ['', 'hello', 'https://vimeo.com/12345', 'https://www.youtube.com/watch?v=short', 'https://youtube.com/channel/UC123', 42]) {
    assert.ok(parseYouTube(bad).error, String(bad));
  }
});

test('video questions can use YouTube instead of a file', (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const q = normalizeQuestion({ id: 'v', type: 'video', prompt: 'p', answer: 'a', youtube: `https://youtu.be/${ID}`,
    questionClip: { start: 1, end: 5 } }, 0, fx.mediaDir);
  assert.strictEqual(q.source, 'youtube');
  assert.strictEqual(q.youtube, ID);
  assert.strictEqual(q.media.ok, true);
  assert.deepStrictEqual(q.warnings, []);
  assert.deepStrictEqual(Clip.sourceOf(q), { kind: 'youtube', id: ID });

  const both = normalizeQuestion({ id: 'b', type: 'video', prompt: 'p', answer: 'a', youtube: ID, videoFile: 'clips/clip.mp4',
    questionClip: { start: 0, end: 1 } }, 0, fx.mediaDir);
  assert.strictEqual(both.source, 'youtube');
  assert.ok(both.warnings.some((w) => w.includes('Both')));

  const bad = normalizeQuestion({ id: 'x', type: 'video', prompt: 'p', answer: 'a', youtube: 'not a link',
    questionClip: { start: 0, end: 1 } }, 0, fx.mediaDir);
  assert.strictEqual(bad.media.ok, false);
  assert.ok(bad.warnings.some((w) => w.startsWith('youtube:')));
  assert.strictEqual(Clip.sourceOf(bad), null);

  const file = normalizeQuestion({ id: 'f', type: 'video', prompt: 'p', answer: 'a', videoFile: 'clips/clip.mp4',
    questionClip: { start: 0, end: 1 } }, 0, fx.mediaDir);
  assert.strictEqual(file.source, 'file');
  assert.deepStrictEqual(Clip.sourceOf(file), { kind: 'file', url: '/media/clips/clip.mp4' });
});

test('audio questions accept audio files, video files or YouTube', (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  fs.mkdirSync(path.join(fx.mediaDir, 'music'), { recursive: true });
  fs.writeFileSync(path.join(fx.mediaDir, 'music', 'song.mp3'), Buffer.alloc(256, 1));
  const base = { type: 'audio', prompt: 'Name this song', answer: 'X', questionClip: { start: 0, end: 10 } };

  const mp3 = normalizeQuestion({ ...base, id: 'a', audioFile: 'music/song.mp3' }, 0, fx.mediaDir);
  assert.strictEqual(mp3.source, 'file');
  assert.strictEqual(mp3.audioFile, 'music/song.mp3');
  assert.deepStrictEqual(mp3.warnings, []);
  assert.strictEqual(mp3.revealOnTv, true); // default: the reveal plays on the TV

  const mp4 = normalizeQuestion({ ...base, id: 'b', audioFile: 'clips/clip.mp4', revealOnTv: true }, 0, fx.mediaDir);
  assert.deepStrictEqual(mp4.warnings, [], 'a video file works for audio');
  assert.strictEqual(mp4.revealOnTv, true);

  const yt = normalizeQuestion({ ...base, id: 'c', youtube: ID }, 0, fx.mediaDir);
  assert.strictEqual(yt.source, 'youtube');

  const pic = normalizeQuestion({ ...base, id: 'd', audioFile: 'pics/red.svg', revealOnTv: 'yes' }, 0, fx.mediaDir);
  assert.ok(pic.warnings.some((w) => w.includes('audio or video')));
  assert.ok(pic.warnings.some((w) => w.includes('revealOnTv')));
  assert.strictEqual(pic.revealOnTv, true);

  const noClip = normalizeQuestion({ id: 'e', type: 'audio', prompt: 'p', answer: 'a', youtube: ID }, 0, fx.mediaDir);
  assert.ok(noClip.warnings.some((w) => w.includes('whole audio')));
});

test('audio plays on the laptop; only an on-TV reveal plays on the TV', () => {
  const audio = { type: 'audio', revealOnTv: false };
  const audioTv = { type: 'audio', revealOnTv: true };
  assert.strictEqual(Clip.playsOn(audio, 'question'), 'control');
  assert.strictEqual(Clip.playsOn(audio, 'full'), 'control');
  assert.strictEqual(Clip.playsOn(audioTv, 'question'), 'control');
  assert.strictEqual(Clip.playsOn(audioTv, 'full'), 'display');
  assert.strictEqual(Clip.playsOn({ type: 'video' }, 'question'), 'display');
  assert.strictEqual(Clip.playsOn({ type: 'text' }, 'question'), null);
  assert.strictEqual(Clip.playsOn(null, 'question'), null);
});

// ------------------------------------------------------------------ state

const QS = [
  { id: 'a', type: 'audio', revealOnTv: false },
  { id: 'atv', type: 'audio', revealOnTv: true },
  { id: 'v', type: 'video' },
];
const questions = { get: (id) => QS.find((q) => q.id === id) || null, list: () => QS };
const run = (s, ...cmds) => cmds.reduce((x, c) => applyCommand(x, c, questions), s);

test('audio questions have the same stages and clip commands as video', () => {
  assert.deepStrictEqual(stagesFor(QS[0]), ['standby', 'question', 'answer', 'full']);
  let s = run(defaultState(), { type: 'select', id: 'a' }, { type: 'stage', stage: 'question' });
  assert.strictEqual(s.video.playing, true, 'showing the question starts the clip');
  s = run(s, { type: 'playPause' });
  assert.strictEqual(s.video.playing, false);
  s = run(s, { type: 'replayClip' });
  assert.strictEqual(s.video.playing, true);
  s = run(s, { type: 'stage', stage: 'answer' }, { type: 'playFull' });
  assert.strictEqual(s.stage, 'full');
  assert.strictEqual(s.video.mode, 'full');
});

test('a buzz pauses the audio', () => {
  let s = run(defaultState(), { type: 'addTeam', name: 'Red' }, { type: 'select', id: 'a' }, { type: 'stage', stage: 'question' });
  assert.strictEqual(s.video.playing, true);
  s = run(s, { type: 'buzz', teamId: s.teams[0].id, at: 1 });
  assert.strictEqual(s.video.playing, false);
});

test('only the page that plays the clip may report on it', () => {
  const report = (s, mode, from) => applyPlayback(s, { questionId: s.questionId, cmdSeq: s.video.cmdSeq, mode, status: 'playing', time: 3 }, from, questions);
  let s = run(defaultState(), { type: 'select', id: 'a' }, { type: 'stage', stage: 'question' });
  assert.strictEqual(report(s, 'question', 'display'), s, 'the TV does not play audio questions');
  assert.strictEqual(report(s, 'question', 'control').playback.status, 'playing');

  s = run(defaultState(), { type: 'select', id: 'atv' }, { type: 'stage', stage: 'answer' }, { type: 'playFull' });
  assert.strictEqual(report(s, 'full', 'control'), s);
  assert.strictEqual(report(s, 'full', 'display').playback.status, 'playing');

  s = run(defaultState(), { type: 'select', id: 'v' }, { type: 'stage', stage: 'question' });
  assert.strictEqual(report(s, 'question', 'control'), s, 'video plays on the TV');
  assert.strictEqual(report(s, 'question', 'display').playback.time, 3);
});

test('/control can send playback reports for audio questions', async (t) => {
  const fx = makeFixture({
    questions: { questions: [{ id: 'a', type: 'audio', prompt: 'p', answer: 'a', youtube: ID, questionClip: { start: 0, end: 5 } }] },
  });
  t.after(() => fx.cleanup());
  const srv = await startServer(fx);
  t.after(() => srv.close());
  const { socket } = await connectClient(srv.url, 'control');
  t.after(() => socket.close());
  await emitCmd(socket, { type: 'select', id: 'a' });
  await emitCmd(socket, { type: 'stage', stage: 'question' });
  const s = srv.state.get();
  const got = nextState(socket, (x) => x.playback.status === 'playing');
  socket.emit('playback', { questionId: 'a', cmdSeq: s.video.cmdSeq, mode: 'question', status: 'playing', time: 1.5, duration: 200 });
  const st = await got;
  assert.strictEqual(st.playback.time, 1.5);
});

test('a separate reveal video (YouTube or file) is used for the reveal only', () => {
  const fx = makeFixture();
  const base = { id: 'r', type: 'audio', prompt: 'p', answer: 'a', youtube: ID, questionClip: { start: 1, end: 5 } };
  const yt = normalizeQuestion({ ...base, revealYoutube: 'https://youtu.be/abcdefghijk' }, 0, fx.mediaDir);
  assert.deepStrictEqual(yt.reveal, { kind: 'youtube', id: 'abcdefghijk' });
  assert.deepStrictEqual(Clip.sourceOf(yt, 'question'), { kind: 'youtube', id: ID });
  assert.deepStrictEqual(Clip.sourceOf(yt, 'full'), { kind: 'youtube', id: 'abcdefghijk' });

  const file = normalizeQuestion({ ...base, revealVideoFile: 'clips\\clip.mp4' }, 0, fx.mediaDir);
  assert.strictEqual(file.reveal.kind, 'file');
  assert.strictEqual(file.reveal.file, 'clips/clip.mp4');
  assert.deepStrictEqual(Clip.sourceOf(file, 'full'), { kind: 'file', url: '/media/clips/clip.mp4' });

  // Broken reveal videos warn and fall back to the question's own clip.
  const missing = normalizeQuestion({ ...base, revealVideoFile: 'clips/nope.mp4' }, 0, fx.mediaDir);
  assert.strictEqual(missing.reveal, null);
  assert.ok(missing.warnings.some((w) => w.includes('Reveal video not found')));
  assert.deepStrictEqual(Clip.sourceOf(missing, 'full'), { kind: 'youtube', id: ID });
  const badLink = normalizeQuestion({ ...base, revealYoutube: 'not a link' }, 0, fx.mediaDir);
  assert.strictEqual(badLink.reveal, null);
  assert.ok(badLink.warnings.some((w) => w.startsWith('revealYoutube')));
  const both = normalizeQuestion({ ...base, revealYoutube: 'abcdefghijk', revealVideoFile: 'clips/clip.mp4' }, 0, fx.mediaDir);
  assert.strictEqual(both.reveal.kind, 'youtube');
  assert.ok(both.warnings.some((w) => w.includes('Both')));
  // Empty values mean "no reveal video".
  assert.strictEqual(normalizeQuestion({ ...base, revealYoutube: '', revealVideoFile: '' }, 0, fx.mediaDir).reveal, null);
});

test('question segments: extra clips played one by one', () => {
  const fx = makeFixture();
  const q = normalizeQuestion({ id: 's', type: 'audio', prompt: 'p', answer: 'a', youtube: ID,
    questionClip: { start: 10, end: 12 },
    extraClips: [{ start: 12, end: '0:15' }, { start: 10, end: 20 }, { start: 5, end: 3 }, 'junk'] }, 0, fx.mediaDir);
  assert.deepStrictEqual(q.extraClips, [{ start: 12, end: 15 }, { start: 10, end: 20 }]);
  assert.ok(q.warnings.some((w) => w.startsWith('Segment 4')));
  assert.ok(q.warnings.some((w) => w.startsWith('Segment 5')));
  assert.strictEqual(Clip.segments(q), 3);
  assert.deepStrictEqual(Clip.rangeFor(q, 'question', 100, 0), { start: 10, end: 12 });
  assert.deepStrictEqual(Clip.rangeFor(q, 'question', 100, 2), { start: 10, end: 20 });
  assert.deepStrictEqual(Clip.rangeFor(q, 'question', 100, 9), { start: 10, end: 12 }, 'unknown segment: the question clip');

  const qs = { get: (id) => (id === 's' ? q : null), list: () => [q] };
  const run = (st, ...cmds) => cmds.reduce((x, c) => applyCommand(x, c, qs), st);
  let s = run(defaultState(), { type: 'select', id: 's' });
  // Showing the question plays segment 1; Next segment moves on.
  s = run(s, { type: 'stage', stage: 'question' });
  assert.strictEqual(s.video.segment, 0);
  s = run(s, { type: 'nextSegment' });
  assert.deepStrictEqual([s.stage, s.video.mode, s.video.segment, s.video.playing, s.video.position], ['question', 'question', 1, true, null]);
  s = run(s, { type: 'nextSegment' });
  assert.strictEqual(s.video.segment, 2);
  assert.strictEqual(run(s, { type: 'nextSegment' }), s, 'no more segments');
  // Replay keeps the segment; any segment can be played; the reveal and back keep it.
  s = run(s, { type: 'replayClip' });
  assert.strictEqual(s.video.segment, 2);
  s = run(s, { type: 'playSegment', index: 0 });
  assert.strictEqual(s.video.segment, 0);
  assert.strictEqual(run(s, { type: 'playSegment', index: 3 }), s);
  s = run(s, { type: 'playFull' }, { type: 'playSegment', index: 1 });
  assert.deepStrictEqual([s.stage, s.video.mode, s.video.segment], ['question', 'question', 1]);
  // A new question starts at the first segment; a saved segment is kept within range.
  assert.strictEqual(run(s, { type: 'select', id: 's' }).video.segment, 1, 'same question: nothing changes');
  const saved = sanitizeState({ questionId: 's', video: { segment: 2 } }, qs);
  assert.strictEqual(saved.video.segment, 2);
  assert.strictEqual(sanitizeState({ questionId: 's', video: { segment: 7 } }, qs).video.segment, 0);
});
