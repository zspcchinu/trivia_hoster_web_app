'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { makeFixture, startServer, connectClient, nextState, emitCmd } = require('./helpers');

test('state survives a server restart', async (t) => {
  const fx = makeFixture();
  let srv = await startServer(fx);
  let { socket } = await connectClient(srv.url, 'control');
  await emitCmd(socket, { type: 'select', id: 'v1' });
  await emitCmd(socket, { type: 'stage', stage: 'question' });
  await emitCmd(socket, { type: 'stage', stage: 'answer' });
  await emitCmd(socket, { type: 'toggleHighlights' });
  socket.close();
  await srv.close(); // flushes the state file

  const saved = JSON.parse(fs.readFileSync(fx.stateFile, 'utf8'));
  assert.strictEqual(saved.questionId, 'v1');
  assert.strictEqual(saved.stage, 'answer');
  assert.ok(!('displays' in saved), 'connection counts are not persisted');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(fx.stateFile)), ['state.json'], 'no temp files left behind');

  srv = await startServer(fx);
  const client = await connectClient(srv.url, 'display');
  // after-hooks run in registration order: close the client, then the server, then delete files
  t.after(async () => { client.socket.close(); await srv.close(); fx.cleanup(); });
  const s = client.received.state;
  assert.strictEqual(s.questionId, 'v1');
  assert.strictEqual(s.stage, 'answer');
  assert.strictEqual(s.highlights, true);
  assert.strictEqual(s.video.playing, false, 'nothing auto-plays after a restart');
});

test('state is written to disk shortly after a change (no clean shutdown needed)', async (t) => {
  const fx = makeFixture();
  const srv = await startServer(fx);
  t.after(async () => { await srv.close(); fx.cleanup(); });
  const { socket } = await connectClient(srv.url, 'control');
  t.after(() => socket.close());
  await emitCmd(socket, { type: 'select', id: 't1' });
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(JSON.parse(fs.readFileSync(fx.stateFile, 'utf8')).questionId, 't1');
});

test('a corrupt state file falls back to the default state', async (t) => {
  const fx = makeFixture();
  fs.mkdirSync(path.dirname(fx.stateFile), { recursive: true });
  fs.writeFileSync(fx.stateFile, '{ not json');
  const srv = await startServer(fx);
  t.after(async () => { await srv.close(); fx.cleanup(); });
  const { socket, received } = await connectClient(srv.url, 'control');
  t.after(() => socket.close());
  assert.strictEqual(received.state.questionId, null);
  assert.strictEqual(received.state.stage, 'standby');
});

test('a saved question that was deleted from questions.json is dropped', async (t) => {
  const fx = makeFixture();
  fs.mkdirSync(path.dirname(fx.stateFile), { recursive: true });
  fs.writeFileSync(fx.stateFile, JSON.stringify({ questionId: 'gone', stage: 'answer' }));
  const srv = await startServer(fx);
  t.after(async () => { await srv.close(); fx.cleanup(); });
  assert.strictEqual(srv.state.get().questionId, null);
  assert.strictEqual(srv.state.get().stage, 'standby');
});

test('editing questions.json to remove the live question resets the selection', async (t) => {
  const fx = makeFixture();
  const srv = await startServer(fx);
  t.after(async () => { await srv.close(); fx.cleanup(); });
  const { socket } = await connectClient(srv.url, 'control');
  t.after(() => socket.close());
  await emitCmd(socket, { type: 'select', id: 't1' });
  const waiting = nextState(socket, (s) => s.questionId === null);
  const doc = JSON.parse(fs.readFileSync(path.join(fx.dataDir, 'questions.json'), 'utf8'));
  doc.questions = doc.questions.filter((q) => q.id !== 't1');
  srv.questions.save(doc);
  await waiting;
});
