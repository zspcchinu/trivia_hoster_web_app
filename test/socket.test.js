'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { makeFixture, startServer, connectClient, nextState, emitCmd } = require('./helpers');

test('socket protocol', async (t) => {
  const fx = makeFixture();
  const srv = await startServer(fx);
  t.after(async () => { await srv.close(); fx.cleanup(); });

  await t.test('a new client immediately gets questions and state', async () => {
    const { socket, received } = await connectClient(srv.url, 'control');
    assert.strictEqual(received.questions.questions.length, 4);
    assert.strictEqual(received.state.stage, 'standby');
    socket.close();
  });

  await t.test('control commands are broadcast to every client', async () => {
    const control = await connectClient(srv.url, 'control');
    const display = await connectClient(srv.url, 'display');
    const other = await connectClient(srv.url, 'control');
    try {
      const seen = Promise.all([
        nextState(display.socket, (s) => s.questionId === 't1'),
        nextState(other.socket, (s) => s.questionId === 't1'),
      ]);
      const ack = await emitCmd(control.socket, { type: 'select', id: 't1' });
      assert.deepStrictEqual(ack, { ok: true, changed: true });
      await seen;
      const shown = nextState(display.socket, (s) => s.stage === 'question');
      await emitCmd(control.socket, { type: 'nextStage' });
      await shown;
    } finally {
      control.socket.close(); display.socket.close(); other.socket.close();
    }
  });

  await t.test('displays cannot send commands', async () => {
    const display = await connectClient(srv.url, 'display');
    const ack = await emitCmd(display.socket, { type: 'standby' });
    assert.strictEqual(ack.ok, false);
    display.socket.close();
  });

  await t.test('display playback reports reach /control', async () => {
    const control = await connectClient(srv.url, 'control');
    const display = await connectClient(srv.url, 'display');
    try {
      await emitCmd(control.socket, { type: 'select', id: 'v1' });
      await emitCmd(control.socket, { type: 'stage', stage: 'question' });
      const s = srv.state.get();
      const got = nextState(control.socket, (st) => st.playback.status === 'playing');
      display.socket.emit('playback', {
        questionId: 'v1', cmdSeq: s.video.cmdSeq, mode: 'question', status: 'playing', time: 2, duration: 30,
      });
      const st = await got;
      assert.strictEqual(st.playback.time, 2);
      assert.strictEqual(st.playback.duration, 30);
      // controls can't fake playback reports
      control.socket.emit('playback', { questionId: 'v1', status: 'error' });
      await new Promise((r) => setTimeout(r, 100));
      assert.strictEqual(srv.state.get().playback.status, 'playing');
    } finally {
      control.socket.close(); display.socket.close();
    }
  });

  await t.test('display count tracks connects and disconnects', async () => {
    const control = await connectClient(srv.url, 'control');
    try {
      const up = nextState(control.socket, (s) => s.displays === 1);
      const d = await connectClient(srv.url, 'display');
      await up;
      const down = nextState(control.socket, (s) => s.displays === 0);
      d.socket.close();
      await down;
    } finally {
      control.socket.close();
    }
  });

  await t.test('a reconnecting display gets the current snapshot', async () => {
    const control = await connectClient(srv.url, 'control');
    try {
      await emitCmd(control.socket, { type: 'select', id: 'i1' });
      await emitCmd(control.socket, { type: 'showImage' });
      const d1 = await connectClient(srv.url, 'display');
      d1.socket.close();
      await emitCmd(control.socket, { type: 'nextStage' }); // changes while the display is away
      const d2 = await connectClient(srv.url, 'display');
      assert.strictEqual(d2.received.state.questionId, 'i1');
      assert.strictEqual(d2.received.state.imageShown, true);
      assert.strictEqual(d2.received.state.stage, 'answer');
      d2.socket.close();
    } finally {
      control.socket.close();
    }
  });
});
