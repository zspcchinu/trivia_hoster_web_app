'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawn } = require('child_process');
const { makeFixture, startServer, freePort } = require('./helpers');

test('HTTP routes', async (t) => {
  const fx = makeFixture();
  const srv = await startServer(fx);
  t.after(async () => { await srv.close(); fx.cleanup(); });

  await t.test('/display and /control serve HTML', async () => {
    for (const p of ['/display', '/control']) {
      const res = await fetch(srv.url + p);
      assert.strictEqual(res.status, 200, p);
      assert.match(res.headers.get('content-type'), /text\/html/);
    }
  });

  await t.test('/ redirects to /control', async () => {
    const res = await fetch(srv.url + '/', { redirect: 'manual' });
    assert.strictEqual(res.status, 302);
    assert.strictEqual(res.headers.get('location'), '/control');
  });

  await t.test('/api/health', async () => {
    const res = await fetch(srv.url + '/api/health');
    assert.deepStrictEqual(await res.json(), { ok: true });
  });
});

test('PORT env var is respected by the CLI entry point', async (t) => {
  const fx = makeFixture();
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      TRIVIA_DATA_DIR: fx.dataDir,
      TRIVIA_MEDIA_DIR: fx.mediaDir,
      TRIVIA_STATE_FILE: fx.stateFile,
      TRIVIA_CACHE_DIR: fx.cacheDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill(); fx.cleanup(); });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 10000);
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('listening')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('exited ' + code)); });
  });
  const res = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.strictEqual(res.status, 200);
});
