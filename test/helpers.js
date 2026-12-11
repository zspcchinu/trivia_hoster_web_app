'use strict';

// Shared test helpers: temp fixture directories, a server on a random port,
// and socket clients. Tests never touch the real data/, media/ or state/.

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { createServer } = require('../server/index.js');

const SVG = (fill) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">` +
  `<rect width="800" height="600" fill="${fill}"/></svg>`;

/** Default fixture questions; media files referenced here are created by makeFixture. */
function sampleQuestions() {
  return {
    version: 1,
    questions: [
      { id: 't1', type: 'text', category: 'General', points: 1,
        prompt: 'What is the capital of France?', answer: 'Paris',
        hostNotes: 'Easy one', highlights: ['capital', 'Paris'] },
      { id: 'i1', type: 'image', prompt: 'What colour is this?', answer: 'Red',
        imageFile: 'pics/red.svg', highlights: [] },
      { id: 'v1', type: 'video', prompt: 'What happens next?', answer: 'Nothing',
        videoFile: 'clips/clip.mp4', questionClip: { start: 1.5, end: 4.25 }, highlights: [] },
      { id: 'v2', type: 'video', prompt: 'Missing video', answer: 'N/A',
        videoFile: 'clips/does-not-exist.mp4', questionClip: { start: 0, end: 2 },
        revealClip: { start: 0, end: 10 } },
    ],
  };
}

/**
 * Creates a temp directory tree:
 *   <root>/data/questions.json, <root>/media/..., <root>/state/state.json, <root>/cache
 */
function makeFixture({ questions = sampleQuestions(), files } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trivia-test-'));
  const dataDir = path.join(root, 'data');
  const mediaDir = path.join(root, 'media');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  const defaultFiles = {
    'pics/red.svg': SVG('#ff0000'),
    'clips/clip.mp4': Buffer.alloc(4096, 7), // not a real video; fine for HTTP range tests
  };
  for (const [rel, content] of Object.entries(files || defaultFiles)) {
    const full = path.join(mediaDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  if (questions !== null) {
    const text = typeof questions === 'string' ? questions : JSON.stringify(questions, null, 2);
    fs.writeFileSync(path.join(dataDir, 'questions.json'), text);
  }
  return {
    root,
    dataDir,
    mediaDir,
    stateFile: path.join(root, 'state', 'state.json'),
    // Same shape as the real default (.cache/thumbs): a dot folder in the path must work.
    cacheDir: path.join(root, '.cache', 'thumbs'),
    cleanup() {
      // Windows can briefly hold files open after a close; retry instead of failing.
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

async function startServer(fixture, extra = {}) {
  return createServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: fixture.dataDir,
    mediaDir: fixture.mediaDir,
    stateFile: fixture.stateFile,
    cacheDir: fixture.cacheDir,
    watch: false,
    log: { log() {}, warn() {}, error() {}, info() {} },
    ...extra,
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** Connects a socket.io client and resolves once it has received both questions and state. */
function connectClient(url, role) {
  const { io } = require('socket.io-client');
  const socket = io(url, { auth: { role }, transports: ['websocket'], reconnection: false });
  const received = { questions: null, state: null };
  socket.on('questions', (q) => { received.questions = q; });
  socket.on('state', (s) => { received.state = s; });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket did not receive snapshot')), 3000);
    const check = () => {
      if (received.questions && received.state) {
        clearTimeout(timer);
        resolve({ socket, received });
      }
    };
    socket.on('questions', check);
    socket.on('state', check);
    socket.on('connect_error', (e) => { clearTimeout(timer); reject(e); });
  });
  return ready;
}

/** Resolves with the next 'state' event that satisfies predicate. */
function nextState(socket, predicate = () => true, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('state', handler);
      reject(new Error('timed out waiting for state'));
    }, timeoutMs);
    function handler(s) {
      if (predicate(s)) {
        clearTimeout(timer);
        socket.off('state', handler);
        resolve(s);
      }
    }
    socket.on('state', handler);
  });
}

function emitCmd(socket, cmd) {
  return new Promise((resolve) => socket.emit('cmd', cmd, resolve));
}

module.exports = { makeFixture, startServer, sampleQuestions, freePort, connectClient, nextState, emitCmd, SVG };
