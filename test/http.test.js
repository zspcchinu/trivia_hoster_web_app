'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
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

  await t.test('page assets and the socket.io client are served', async () => {
    for (const p of ['/socket.io/socket.io.js', '/shared/common.css', '/shared/socket-client.js',
      '/shared/highlight.js', '/display/display.js', '/display/display.css']) {
      const res = await fetch(srv.url + p);
      assert.strictEqual(res.status, 200, p);
    }
    // every local script/stylesheet referenced by the pages exists
    for (const pg of ['/display', '/control']) {
      const html = await (await fetch(srv.url + pg)).text();
      for (const [, ref] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
        if (ref === '/display') continue; // the control page's link to the display page
        assert.strictEqual((await fetch(srv.url + ref)).status, 200, `${pg} -> ${ref}`);
      }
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

  await t.test('/api/questions returns questions with warnings', async () => {
    const body = await (await fetch(srv.url + '/api/questions')).json();
    assert.strictEqual(body.loadError, null);
    assert.strictEqual(body.questions.length, 4);
    const v2 = body.questions.find((q) => q.id === 'v2');
    assert.ok(v2.warnings.length > 0);
  });

  await t.test('/media supports range requests (206)', async () => {
    const res = await fetch(srv.url + '/media/clips/clip.mp4', { headers: { Range: 'bytes=0-99' } });
    assert.strictEqual(res.status, 206);
    assert.strictEqual(res.headers.get('content-range'), 'bytes 0-99/4096');
    assert.strictEqual((await res.arrayBuffer()).byteLength, 100);
    assert.match(res.headers.get('accept-ranges'), /bytes/);
  });

  await t.test('missing media is a 404 and the server stays up', async () => {
    const res = await fetch(srv.url + '/media/clips/does-not-exist.mp4');
    assert.strictEqual(res.status, 404);
    assert.strictEqual((await fetch(srv.url + '/api/health')).status, 200);
  });

  await t.test('path traversal out of media/ is blocked', async () => {
    for (const p of ['/media/../data/questions.json', '/media/%2e%2e/data/questions.json',
      '/media/..%2fdata%2fquestions.json', '/thumbs/..%2fdata%2fquestions.json']) {
      const res = await fetch(srv.url + p);
      const text = await res.text();
      assert.ok(res.status >= 400 || !text.includes('"questions"'), `${p} -> ${res.status}`);
      assert.ok(!text.includes('capital of France'), `${p} leaked data`);
    }
  });

  await t.test('/thumbs generates a cached WebP thumbnail', async () => {
    const res = await fetch(srv.url + '/thumbs/pics/red.svg');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('content-type'), 'image/webp');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.strictEqual(buf.subarray(8, 12).toString(), 'WEBP');
    const cached = fs.readdirSync(fx.cacheDir).filter((f) => f.endsWith('.webp'));
    assert.strictEqual(cached.length, 1);
    // second request is served from cache
    assert.strictEqual((await fetch(srv.url + '/thumbs/pics/red.svg')).status, 200);
    assert.strictEqual(fs.readdirSync(fx.cacheDir).filter((f) => f.endsWith('.webp')).length, 1);
  });

  await t.test('/thumbs for a missing or non-image file is a 404', async () => {
    assert.strictEqual((await fetch(srv.url + '/thumbs/pics/none.png')).status, 404);
    assert.strictEqual((await fetch(srv.url + '/thumbs/clips/clip.mp4')).status, 404);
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
  t.after(async () => {
    const exited = new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    child.kill();
    await exited;
    fx.cleanup();
  });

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
