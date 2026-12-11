'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  QuestionStore, normalizeMediaPath, checkMediaFile, parseTime,
} = require('../server/questions');
const { makeFixture, sampleQuestions, SVG } = require('./helpers');

const quiet = { warn() {}, log() {}, error() {} };

function loadFixture(fx) {
  const store = new QuestionStore({
    file: path.join(fx.dataDir, 'questions.json'), mediaDir: fx.mediaDir, log: quiet,
  });
  store.load();
  return store;
}

test('normalizeMediaPath', async (t) => {
  await t.test('keeps clean relative paths', () => {
    assert.deepStrictEqual(normalizeMediaPath('pics/a.png'), { rel: 'pics/a.png' });
  });
  await t.test('converts Windows backslashes and strips ./ and duplicate slashes', () => {
    assert.deepStrictEqual(normalizeMediaPath('.\\pics\\\\sub\\a.png'), { rel: 'pics/sub/a.png' });
  });
  await t.test('rejects .. segments', () => {
    assert.ok(normalizeMediaPath('../secret.txt').error);
    assert.ok(normalizeMediaPath('pics/../../x.png').error);
  });
  await t.test('rejects absolute and drive paths', () => {
    for (const p of ['/etc/passwd', 'C:\\media\\a.png', 'c:/media/a.png', '\\\\server\\share\\a.png']) {
      assert.ok(normalizeMediaPath(p).error, p);
    }
  });
  await t.test('rejects empty / non-string', () => {
    assert.ok(normalizeMediaPath('').error);
    assert.ok(normalizeMediaPath(undefined).error);
    assert.ok(normalizeMediaPath(42).error);
  });
});

test('parseTime', () => {
  assert.strictEqual(parseTime(12.5), 12.5);
  assert.strictEqual(parseTime('12.5'), 12.5);
  assert.strictEqual(parseTime('1:23.5'), 83.5);
  assert.strictEqual(parseTime('1:02:03'), 3723);
  assert.ok(Number.isNaN(parseTime('1:75')));
  assert.ok(Number.isNaN(parseTime('abc')));
  assert.ok(Number.isNaN(parseTime(-1)));
  assert.ok(Number.isNaN(parseTime('1.5:00')));
});

test('checkMediaFile detects exact case on every OS', (t) => {
  const fx = makeFixture({ questions: null, files: { 'Pics/Photo.svg': SVG('#00f') } });
  t.after(() => fx.cleanup());
  assert.deepStrictEqual(checkMediaFile(fx.mediaDir, 'Pics/Photo.svg'), { status: 'ok', actual: 'Pics/Photo.svg' });
  assert.deepStrictEqual(checkMediaFile(fx.mediaDir, 'pics/photo.svg'), { status: 'case-mismatch', actual: 'Pics/Photo.svg' });
  assert.deepStrictEqual(checkMediaFile(fx.mediaDir, 'Pics/nope.svg'), { status: 'missing' });
  assert.deepStrictEqual(checkMediaFile(fx.mediaDir, 'Pics'), { status: 'missing' }); // a folder, not a file
});

test('QuestionStore loads a valid file', (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const store = loadFixture(fx);
  assert.strictEqual(store.loadError, null);
  assert.strictEqual(store.list().length, 4);

  const t1 = store.get('t1');
  assert.deepStrictEqual(t1.warnings, []);
  assert.deepStrictEqual(t1.highlights, ['capital', 'Paris']);

  const i1 = store.get('i1');
  assert.deepStrictEqual(i1.warnings, []);
  assert.strictEqual(i1.media.url, '/media/pics/red.svg');
  assert.strictEqual(i1.media.thumbUrl, '/thumbs/pics/red.svg');

  const v1 = store.get('v1');
  assert.deepStrictEqual(v1.questionClip, { start: 1.5, end: 4.25 });
  assert.strictEqual(v1.revealClip, null, 'no revealClip means full video');
  assert.strictEqual(v1.media.ok, true);
});

test('missing media becomes a warning, not a crash', (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const v2 = loadFixture(fx).get('v2');
  assert.strictEqual(v2.media.ok, false);
  assert.strictEqual(v2.media.status, 'missing');
  assert.match(v2.warnings.join('\n'), /not found: media\/clips\/does-not-exist\.mp4/);
});

test('wrong filename case is a warning but still served by the real name', (t) => {
  const q = sampleQuestions();
  q.questions[1].imageFile = 'PICS/Red.SVG';
  const fx = makeFixture({ questions: q });
  t.after(() => fx.cleanup());
  const i1 = loadFixture(fx).get('i1');
  assert.match(i1.warnings.join('\n'), /case differs/);
  assert.strictEqual(i1.media.url, '/media/pics/red.svg');
  assert.strictEqual(i1.media.status, 'case-mismatch');
});

test('bad records produce warnings instead of throwing', (t) => {
  const fx = makeFixture({
    questions: {
      questions: [
        null,
        { id: 'a', type: 'weird', prompt: 'P', answer: 'A', points: 'lots', highlights: 'nope' },
        { id: 'a', type: 'text', prompt: 'dup', answer: 'x', highlights: ['missing phrase'] },
        { id: 'img', type: 'image', prompt: 'p', answer: 'a', imageFile: '../outside.png' },
        { id: 'vid', type: 'video', prompt: 'p', answer: 'a', videoFile: 'clips/clip.mp4',
          questionClip: { start: 5, end: 2 }, revealClip: { start: 'x', end: 3 } },
        { id: 'abs', type: 'image', prompt: 'p', answer: 'a', imageFile: 'C:\\pics\\a.png' },
      ],
    },
  });
  t.after(() => fx.cleanup());
  const store = loadFixture(fx);
  const qs = store.list();
  assert.strictEqual(qs.length, 6);
  assert.match(qs[0].warnings.join(), /not an object/);
  assert.match(qs[1].warnings.join(), /Unknown type/);
  assert.strictEqual(qs[1].type, 'text');
  assert.match(qs[1].warnings.join(), /points/);
  assert.match(qs[1].warnings.join(), /highlights must be an array/);
  assert.match(qs[2].warnings.join(), /Duplicate id/);
  assert.notStrictEqual(qs[2].id, 'a');
  assert.match(qs[2].warnings.join(), /does not appear/);
  assert.match(qs[3].warnings.join(), /must not contain/);
  assert.strictEqual(qs[3].media.ok, false);
  assert.match(qs[4].warnings.join(), /questionClip\.end .* must be after start/);
  assert.strictEqual(qs[4].questionClip, null);
  assert.match(qs[4].warnings.join(), /revealClip\.start/);
  assert.match(qs[5].warnings.join(), /absolute/);
});

test('malformed JSON keeps the last good question set', (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const store = loadFixture(fx);
  assert.strictEqual(store.list().length, 4);
  fs.writeFileSync(store.file, '{ "questions": [ oops');
  assert.strictEqual(store.load(), false);
  assert.match(store.loadError, /not valid JSON/);
  assert.strictEqual(store.list().length, 4);
});

test('missing questions.json reports an error with no questions', (t) => {
  const fx = makeFixture({ questions: null });
  t.after(() => fx.cleanup());
  const store = loadFixture(fx);
  assert.match(store.loadError, /not found/);
  assert.strictEqual(store.list().length, 0);
});

test('UTF-8 BOM (common from Windows editors) is tolerated', (t) => {
  const fx = makeFixture({ questions: '\uFEFF' + JSON.stringify(sampleQuestions()) });
  t.after(() => fx.cleanup());
  assert.strictEqual(loadFixture(fx).loadError, null);
});

test('save() writes and reloads (editor extension point)', (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const store = loadFixture(fx);
  const doc = sampleQuestions();
  doc.questions.push({ id: 'new', type: 'text', prompt: 'New?', answer: 'Yes' });
  let changed = 0;
  store.on('change', () => changed++);
  store.save(doc);
  assert.strictEqual(changed, 1);
  assert.ok(store.get('new'));
});

test('the real data/questions.json loads with warnings only for the intentionally missing videos', () => {
  const root = path.join(__dirname, '..');
  const store = new QuestionStore({
    file: path.join(root, 'data', 'questions.json'), mediaDir: path.join(root, 'media'), log: quiet,
  });
  store.load();
  assert.strictEqual(store.loadError, null);
  const counts = { text: 0, image: 0, video: 0 };
  for (const q of store.list()) {
    counts[q.type]++;
    if (q.type !== 'video') assert.deepStrictEqual(q.warnings, [], q.id);
    else for (const w of q.warnings) assert.match(w, /Media file not found/, q.id);
  }
  assert.ok(counts.text >= 3 && counts.image >= 3 && counts.video >= 2, JSON.stringify(counts));
});
