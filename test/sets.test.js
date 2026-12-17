'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { QuestionSets, setNameError } = require('../server/sets');
const { isLocalRequest, uploadNameError, countMediaRefs } = require('../server/editor');
const { makeFixture, startServer, connectClient, emitCmd, nextState, SVG } = require('./helpers');

const QUIET = { log() {}, warn() {}, error() {}, info() {} };
const mine = (ids) => ({ version: 1, questions: ids.map((id) => ({ id, type: 'text', prompt: `Q ${id}`, answer: 'A' })) });
const writeSet = (fx, name, doc) => fs.writeFileSync(path.join(fx.dataDir, `${name}.json`), JSON.stringify(doc));

function fixture(t) {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  return fx;
}

async function server(t, fx, extra) {
  const srv = await startServer(fx, extra);
  t.after(() => srv.close());
  return srv;
}

/** HTTP request helper that can set any header (fetch can't override Host). */
function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method,
      headers: {
        ...(data && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}),
        ...(data ? { 'Content-Length': data.length } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
const EDIT = { 'X-Trivia-Editor': '1' };

// ------------------------------------------------------------------ set files

test('set names are checked for every OS', () => {
  for (const ok of ['movie-night', 'Round 1', 'quiz_2026.v2', 'a']) assert.strictEqual(setNameError(ok), null, ok);
  for (const bad of ['', ' x', 'x ', '../x', 'a/b', 'a\\b', 'x.json', 'con', 'NUL.old', 'x.', '.hidden', 'a:b', 'x'.repeat(61)]) {
    assert.notStrictEqual(setNameError(bad), null, bad);
  }
});

test('sets are listed, created, copied, renamed and deleted; samples are protected', (t) => {
  const fx = fixture(t);
  const sets = new QuestionSets({ dataDir: fx.dataDir });
  writeSet(fx, 'zeta', mine(['a', 'b']));
  fs.writeFileSync(path.join(fx.dataDir, 'broken.json'), '{ nope');
  fs.writeFileSync(path.join(fx.dataDir, 'notes.txt'), 'ignored');

  const list = sets.list();
  assert.deepStrictEqual(list.map((x) => x.name), ['questions', 'broken', 'zeta'], 'samples first');
  assert.strictEqual(list[0].sample, true);
  assert.strictEqual(list[0].questions, 4);
  assert.strictEqual(list[1].error, 'Not valid JSON');
  assert.strictEqual(list[2].questions, 2);

  sets.create('alpha');
  assert.deepStrictEqual(sets.read('alpha').doc.questions, []);
  sets.create('copy', 'questions');
  assert.strictEqual(sets.read('copy').doc.questions.length, 4);
  assert.throws(() => sets.create('ALPHA'), /already exists/, 'case-insensitive clash');
  assert.throws(() => sets.create('../evil'), /letters/);

  sets.rename('alpha', 'beta');
  assert.ok(!sets.exists('alpha') && sets.exists('beta'));
  sets.rename('beta', 'Beta'); // case-only rename works on Windows too
  assert.ok(sets.exists('Beta'));
  sets.remove('Beta');
  assert.ok(!sets.exists('Beta'));

  assert.throws(() => sets.write('questions', mine(['x'])), /read-only/);
  assert.throws(() => sets.rename('questions', 'x'), /renamed/);
  assert.throws(() => sets.remove('questions'), /deleted/);
  assert.throws(() => sets.read('nope'), /No question set/);
});

test('saving refuses to overwrite a set changed elsewhere', (t) => {
  const fx = fixture(t);
  const sets = new QuestionSets({ dataDir: fx.dataDir });
  writeSet(fx, 'mine', mine(['a']));
  const { modified } = sets.read('mine');
  const next = sets.write('mine', mine(['a', 'b']), { baseModified: modified });
  assert.throws(() => sets.write('mine', mine(['c']), { baseModified: modified - 5000 }), /changed somewhere else/);
  sets.write('mine', mine(['c']), { baseModified: next });
  assert.deepStrictEqual(sets.read('mine').doc.questions.map((q) => q.id), ['c']);
  assert.throws(() => sets.write('mine', { nope: 1 }), /questions/);
});

// ------------------------------------------------------------------ switching sets

test('the samples are used until another set is chosen; the choice survives a restart', async (t) => {
  const fx = fixture(t);
  writeSet(fx, 'movie-night', mine(['m1', 'm2']));
  let srv = await startServer(fx);
  let closed = false;
  t.after(() => { if (!closed) return srv.close(); });
  const { socket, received } = await connectClient(srv.url, 'control');
  t.after(() => socket.close());
  assert.strictEqual(received.state.activeSet, 'questions');
  assert.strictEqual(received.questions.questions.length, 4);

  await emitCmd(socket, { type: 'addTeam', name: 'Red' });
  await emitCmd(socket, { type: 'adjustScore', id: 'team1', delta: 3 });
  await emitCmd(socket, { type: 'select', id: 't1' });
  const gotQuestions = new Promise((r) => socket.once('questions', r));
  const ack = await emitCmd(socket, { type: 'useSet', name: 'movie-night' });
  assert.deepStrictEqual(ack, { ok: true, changed: true });
  const q = await gotQuestions;
  assert.deepStrictEqual(q.questions.map((x) => x.id), ['m1', 'm2']);
  const s = srv.state.get();
  assert.strictEqual(s.activeSet, 'movie-night');
  assert.strictEqual(s.questionId, null);
  assert.strictEqual(s.stage, 'standby');
  assert.strictEqual(s.teams[0].score, 3, 'teams and scores are kept');

  const bad = await emitCmd(socket, { type: 'useSet', name: 'nope' });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /No question set/);
  assert.strictEqual(srv.state.get().activeSet, 'movie-night');

  socket.close();
  await srv.close();
  closed = true;
  srv = await startServer(fx);
  t.after(() => srv.close());
  assert.strictEqual(srv.state.get().activeSet, 'movie-night');
  assert.deepStrictEqual(srv.questions.list().map((x) => x.id), ['m1', 'm2']);
});

test('a saved set that no longer exists falls back to the samples', async (t) => {
  const fx = fixture(t);
  fs.mkdirSync(path.dirname(fx.stateFile), { recursive: true });
  fs.writeFileSync(fx.stateFile, JSON.stringify({ activeSet: 'gone', questionId: 'm1' }));
  const srv = await server(t, fx);
  assert.strictEqual(srv.state.get().activeSet, 'questions');
  assert.strictEqual(srv.state.get().questionId, null);
});

test('removing the live question from the file keeps teams and scores', async (t) => {
  const fx = fixture(t);
  writeSet(fx, 'mine', mine(['a', 'b']));
  const srv = await server(t, fx);
  srv.switchSet('mine');
  srv.state.dispatch({ type: 'addTeam', name: 'Red' });
  srv.state.dispatch({ type: 'adjustScore', id: 'team1', delta: 2 });
  srv.state.dispatch({ type: 'select', id: 'a' });
  srv.state.dispatch({ type: 'stage', stage: 'question' });
  writeSet(fx, 'mine', mine(['b']));
  srv.questions.load();
  const s = srv.state.get();
  assert.strictEqual(s.questionId, null);
  assert.strictEqual(s.stage, 'standby');
  assert.strictEqual(s.teams.length, 1);
  assert.strictEqual(s.teams[0].score, 2);
  assert.strictEqual(s.activeSet, 'mine');
});

// ------------------------------------------------------------------ editor API

test('editor access: local only, changes need the editor header and a localhost Host', async (t) => {
  assert.strictEqual(isLocalRequest({ socket: { remoteAddress: '127.0.0.1' } }), true);
  assert.strictEqual(isLocalRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' } }), true);
  assert.strictEqual(isLocalRequest({ socket: { remoteAddress: '::1' } }), true);
  assert.strictEqual(isLocalRequest({ socket: { remoteAddress: '192.168.1.20' } }), false);

  const fx = fixture(t);
  const srv = await server(t, fx);
  assert.strictEqual((await request(srv.url + '/editor')).status, 200);
  assert.strictEqual((await request(srv.url + '/api/editor/sets')).status, 200);
  const noHeader = await request(srv.url + '/api/editor/sets', { method: 'POST', body: { name: 'x' } });
  assert.strictEqual(noHeader.status, 403);
  const rebind = await request(srv.url + '/api/editor/sets', { method: 'POST', body: { name: 'x' }, headers: { ...EDIT, Host: 'evil.example:80' } });
  assert.strictEqual(rebind.status, 403);
  const ok = await request(srv.url + '/api/editor/sets', { method: 'POST', body: { name: 'x' }, headers: EDIT });
  assert.strictEqual(ok.status, 201);
});

test('editor API: open, save (live set reloads), create, rename, activate, delete', async (t) => {
  const fx = fixture(t);
  const srv = await server(t, fx);
  const api = (p, opts = {}) => request(srv.url + '/api/editor' + p, { ...opts, headers: { ...EDIT, ...(opts.headers || {}) } });

  const list = await api('/sets');
  assert.deepStrictEqual(list.json.sets.map((x) => x.name), ['questions']);
  assert.strictEqual(list.json.active, 'questions');

  const sample = await api('/sets/questions');
  assert.strictEqual(sample.json.readOnly, true);
  assert.strictEqual(sample.json.doc.questions.length, 4);
  assert.ok(sample.json.warnings[3].some((w) => w.includes('not found')), 'warnings per question');
  assert.strictEqual((await api('/sets/questions', { method: 'PUT', body: { doc: mine(['x']) } })).status, 400);

  const created = await api('/sets', { method: 'POST', body: { name: 'quiz', copyFrom: 'questions' } });
  assert.strictEqual(created.status, 201);
  assert.strictEqual((await api('/sets', { method: 'POST', body: { name: 'Quiz' } })).status, 409);
  assert.strictEqual((await api('/sets', { method: 'POST', body: { name: '../x' } })).status, 400);

  const act = await api('/sets/quiz/activate', { method: 'POST' });
  assert.strictEqual(act.json.active, true);
  assert.strictEqual(srv.state.get().activeSet, 'quiz');

  const doc = created.json.doc;
  doc.questions[0].prompt = 'Edited prompt';
  const saved = await api('/sets/quiz', { method: 'PUT', body: { doc, baseModified: created.json.modified } });
  assert.strictEqual(saved.status, 200);
  assert.strictEqual(srv.questions.get('t1').prompt, 'Edited prompt', 'the live game sees the change at once');
  const stale = await api('/sets/quiz', { method: 'PUT', body: { doc, baseModified: created.json.modified - 10000 } });
  assert.strictEqual(stale.status, 409);

  const checked = await api('/check', { method: 'POST', body: { doc: { questions: [{ id: 'z', type: 'image', prompt: 'p', answer: 'a', imageFile: 'nope.png' }] } } });
  assert.ok(checked.json.warnings[0].some((w) => w.includes('not found')));

  assert.strictEqual((await api('/sets/quiz', { method: 'DELETE' })).status, 400, 'the live set cannot be deleted');
  const renamed = await api('/sets/quiz/rename', { method: 'POST', body: { to: 'Quiz Night' } });
  assert.strictEqual(renamed.status, 200);
  assert.strictEqual(srv.state.get().activeSet, 'Quiz Night', 'renaming the live set follows it');
  assert.strictEqual(srv.questions.get('t1').prompt, 'Edited prompt');

  await api('/sets/questions/activate', { method: 'POST' });
  assert.strictEqual((await api('/sets/Quiz%20Night', { method: 'DELETE' })).status, 200);
  assert.strictEqual((await api('/sets/Quiz%20Night')).status, 404);
});

test('editor API: media list and uploads', async (t) => {
  const fx = fixture(t);
  const srv = await server(t, fx);
  const api = (p, opts = {}) => request(srv.url + '/api/editor' + p, { ...opts, headers: { ...EDIT, ...(opts.headers || {}) } });

  const media = await api('/media');
  assert.deepStrictEqual(media.json.files.map((f) => [f.path, f.kind]), [['clips/clip.mp4', 'video'], ['pics/red.svg', 'image']]);

  const svg = Buffer.from(SVG('#00ff00'));
  const up = await api('/media?folder=round%203&name=green.svg', { method: 'POST', body: svg, headers: { 'Content-Type': 'application/octet-stream' } });
  assert.strictEqual(up.status, 201);
  assert.strictEqual(up.json.path, 'round 3/green.svg');
  assert.deepStrictEqual(fs.readFileSync(path.join(fx.mediaDir, 'round 3', 'green.svg')), svg);

  const again = await api('/media?folder=round%203&name=GREEN.svg', { method: 'POST', body: svg });
  assert.strictEqual(again.status, 409, 'case-insensitive clash');
  assert.strictEqual(again.json.existing, 'round 3/green.svg');
  const over = await api('/media?folder=round%203&name=green.svg&overwrite=1', { method: 'POST', body: Buffer.from(SVG('#0000ff')) });
  assert.strictEqual(over.status, 201);

  for (const q of ['name=evil.exe', 'name=..%2Fx.png', 'name=.x.png', 'folder=..&name=x.png', 'folder=C%3A%2Fwin&name=x.png', 'name=']) {
    const r = await api('/media?' + q, { method: 'POST', body: svg });
    assert.strictEqual(r.status, 400, q);
  }
  assert.ok(!fs.existsSync(path.join(fx.root, 'x.png')));
});

test('upload names are checked', () => {
  assert.strictEqual(uploadNameError('photo.JPG'), null);
  assert.strictEqual(uploadNameError('clip.mp4'), null);
  assert.match(uploadNameError('a<b.png'), /not allowed/);
  assert.match(uploadNameError('notes.txt'), /picture, video and audio/);
  assert.strictEqual(uploadNameError('song.mp3'), null);
  assert.match(uploadNameError('x.png '), /dot or space/);
});

test('editor API: renaming a media file', async (t) => {
  const fx = fixture(t);
  fs.writeFileSync(path.join(fx.mediaDir, 'pics', 'blue.svg'), SVG('#0000ff'));
  const srv = await server(t, fx);
  const rename = (body) => request(srv.url + '/api/editor/media/rename', { method: 'POST', headers: EDIT, body });
  const files = () => fs.readdirSync(path.join(fx.mediaDir, 'pics')).sort();

  // The open set ('questions') is updated by the editor itself, so it doesn't count as "used elsewhere".
  const ok = await rename({ from: 'pics/red.svg', name: 'crimson.svg', set: 'questions' });
  assert.strictEqual(ok.status, 200);
  assert.deepStrictEqual(ok.json, { path: 'pics/crimson.svg', from: 'pics/red.svg' });
  assert.deepStrictEqual(files(), ['blue.svg', 'crimson.svg']);

  // Another saved set uses it: ask first, then rename with force.
  writeSet(fx, 'mine', { version: 1, questions: [{ id: 'c', type: 'clues', prompt: 'P', answer: 'A', clues: [{ imageFile: 'pics\\crimson.svg' }] }] });
  const used = await rename({ from: 'pics/crimson.svg', name: 'ra.svg', set: 'questions' });
  assert.strictEqual(used.status, 409);
  assert.deepStrictEqual(used.json.usedIn, ['mine']);
  assert.deepStrictEqual(files(), ['blue.svg', 'crimson.svg']);
  const forced = await rename({ from: 'pics/crimson.svg', name: 'ra.svg', set: 'questions', force: true });
  assert.strictEqual(forced.status, 200);
  assert.deepStrictEqual(files(), ['blue.svg', 'ra.svg']);

  // Letter case only is fine; a clash with another file is not.
  assert.strictEqual((await rename({ from: 'pics/ra.svg', name: 'Ra.svg', set: 'mine' })).status, 200);
  assert.deepStrictEqual(files(), ['Ra.svg', 'blue.svg']);
  assert.strictEqual((await rename({ from: 'pics/Ra.svg', name: 'BLUE.svg', set: 'mine' })).status, 409);

  for (const [body, status] of [
    [{ from: 'pics/Ra.svg', name: 'ra.png' }, 400], // extension stays
    [{ from: 'pics/Ra.svg', name: 'a/b.svg' }, 400],
    [{ from: '../x.svg', name: 'y.svg' }, 400],
    [{ from: 'pics/ra.svg', name: 'z.svg' }, 404], // wrong case: not the file as written
    [{ from: 'pics/none.svg', name: 'z.svg' }, 404],
  ]) {
    const r = await rename({ ...body, set: 'mine' });
    assert.strictEqual(r.status, status, JSON.stringify(body));
  }
  assert.deepStrictEqual(files(), ['Ra.svg', 'blue.svg']);
});

test('media references are counted anywhere in a set', () => {
  const doc = { questions: [{ imageFile: 'a/b.jpg' }, { clues: [{ imageFile: 'a\\b.jpg' }, { imageFile: 'a/c.jpg' }] }] };
  assert.strictEqual(countMediaRefs(doc, 'a/b.jpg'), 2);
  assert.strictEqual(countMediaRefs(doc, 'a/x.jpg'), 0);
});
