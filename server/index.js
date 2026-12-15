'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { QuestionStore } = require('./questions');
const { createThumbnailer, mountMedia } = require('./media');
const { StateStore } = require('./state');
const { attachSockets } = require('./sockets');
const { QuestionSets } = require('./sets');
const { mountEditor } = require('./editor');

const ROOT = path.resolve(__dirname, '..');

/** Default locations. Every one can be overridden (tests use temp dirs). */
function defaultConfig(env = process.env) {
  return {
    port: parsePort(env.PORT, 3000),
    // Not plain HOST: some Linux shells export HOST as the machine name.
    host: env.TRIVIA_HOST || undefined,
    dataDir: env.TRIVIA_DATA_DIR || path.join(ROOT, 'data'),
    mediaDir: env.TRIVIA_MEDIA_DIR || path.join(ROOT, 'media'),
    stateFile: env.TRIVIA_STATE_FILE || path.join(ROOT, 'state', 'state.json'),
    cacheDir: env.TRIVIA_CACHE_DIR || path.join(ROOT, '.cache', 'thumbs'),
    publicDir: path.join(ROOT, 'public'),
    // The editor only opens on this computer unless this is set.
    editorRemote: env.TRIVIA_EDITOR_REMOTE === '1',
    watch: true,
    log: console,
  };
}

/** The active set saved by the last run (read before the questions are loaded). */
function readSavedActiveSet(stateFile) {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return raw && typeof raw.activeSet === 'string' ? raw.activeSet : null;
  } catch {
    return null;
  }
}

function parsePort(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`Invalid PORT "${value}": must be an integer 0-65535`);
  }
  return n;
}

async function createServer(options = {}) {
  const cfg = { ...defaultConfig({}), ...options };
  const log = cfg.log;
  const app = express();
  app.disable('x-powered-by');
  const server = http.createServer(app);
  const io = new Server(server);

  // Question sets: data/<name>.json. The active one is remembered in the state file.
  const sets = new QuestionSets({ dataDir: cfg.dataDir });
  let activeSet = readSavedActiveSet(cfg.stateFile);
  if (!activeSet || !sets.exists(activeSet)) activeSet = sets.sample;

  const questions = new QuestionStore({
    file: sets.fileFor(activeSet),
    mediaDir: cfg.mediaDir,
    log,
  });
  questions.load();
  const thumbnailer = createThumbnailer({ mediaDir: cfg.mediaDir, cacheDir: cfg.cacheDir, log });
  questions.on('change', () => thumbnailer.warm(questions.list()));
  thumbnailer.warm(questions.list());
  if (cfg.watch) questions.watch();

  const state = new StateStore({ file: cfg.stateFile, questions, log });
  state.load();
  if (state.get().activeSet !== activeSet) state.useSet(activeSet);

  /** Loads another question set for the game. Teams and scores are kept. */
  function switchSet(name, { keepSelection = false } = {}) {
    if (!sets.exists(name)) {
      const err = new Error(`No question set named "${name}"`);
      err.status = 404;
      throw err;
    }
    if (keepSelection) {
      // Same questions under a new file name (rename): don't disturb the game.
      state._set({ ...state.get(), activeSet: name });
      questions.file = sets.fileFor(name);
      return;
    }
    state.useSet(name);
    questions.setFile(sets.fileFor(name));
    log.info && log.info(`Question set: ${name}`);
  }

  attachSockets(io, { state, questions, log, switchSet });

  const page = (name) => (req, res) =>
    res.sendFile(path.join(cfg.publicDir, name, 'index.html'));

  app.get('/', (req, res) => res.redirect('/control'));
  app.get('/display', page('display'));
  app.get('/control', page('control'));
  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.get('/api/questions', (req, res) => res.json(questions.toJSON()));
  app.get('/api/sets', (req, res) => res.json({ sets: sets.list(), active: state.get().activeSet }));
  app.get('/api/state', (req, res) => res.json(state.get()));
  // Re-checks media files (e.g. after copying videos into media/) without a restart.
  app.post('/api/questions/reload', (req, res) => {
    questions.load();
    res.json(questions.toJSON());
  });
  mountEditor(app, {
    sets, questions, state, switchSet, mediaDir: cfg.mediaDir, publicDir: cfg.publicDir,
    allowRemote: cfg.editorRemote, log,
  });
  mountMedia(app, { mediaDir: cfg.mediaDir, thumbnailer });
  app.use(express.static(cfg.publicDir, { index: false, redirect: false }));

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, resolve);
  });
  const port = server.address().port;
  const url = `http://localhost:${port}`;

  async function close() {
    questions.unwatch();
    state.flush();
    const closed = new Promise((resolve) => io.close(() => resolve())); // also closes the HTTP server
    server.closeAllConnections(); // drop idle keep-alive connections so close() can finish
    await closed;
    await thumbnailer.drain();
  }

  return { app, io, server, port, url, close, questions, state, sets, switchSet };
}

module.exports = { createServer, defaultConfig, parsePort };

if (require.main === module) {
  let cfg;
  try {
    cfg = defaultConfig();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  createServer(cfg)
    .then(({ url }) => {
      console.log(`Trivia server listening on ${url}`);
      console.log(`  TV / display : ${url}/display`);
      console.log(`  Host control : ${url}/control`);
      console.log(`  Editor       : ${url}/editor (this computer only)`);
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`Port ${cfg.port} is already in use. Set PORT to another value.`);
      } else {
        console.error(err);
      }
      process.exit(1);
    });
}
