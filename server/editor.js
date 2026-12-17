'use strict';

// /editor page and its API: question sets (list, open, save, create, rename, delete,
// make active) and media (browse, upload).
//
// Access: by default only from the computer running the server, so guests on the same
// Wi-Fi can't change questions or upload files. TRIVIA_EDITOR_REMOTE=1 allows any device.
// Changing requests also need an "X-Trivia-Editor" header and a localhost Host header,
// which stops other websites open in the host's browser from calling the API.

const fs = require('fs');
const path = require('path');
const express = require('express');
const { normalizeDocument, normalizeMediaPath, IMAGE_EXT, VIDEO_EXT, AUDIO_EXT } = require('./questions');
const { setNameError, ConflictError, NotFoundError, InvalidError } = require('./sets');

const MAX_MEDIA_FILES = 5000;
const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function isLocalRequest(req) {
  return LOCAL_ADDRESSES.has(req.socket.remoteAddress);
}

function createAccessGuard({ allowRemote }) {
  return function guard(req, res, next) {
    if (!allowRemote && !isLocalRequest(req)) {
      res.status(403).type('text/plain').send(
        'The question editor only opens on the computer running the server.\n' +
        'Open http://localhost:<port>/editor there, or start the server with TRIVIA_EDITOR_REMOTE=1.'
      );
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.get('X-Trivia-Editor') !== '1') return res.status(403).json({ error: 'Missing editor header' });
      if (!allowRemote && !LOCAL_HOSTS.test(req.get('host') || '')) {
        return res.status(403).json({ error: 'Open the editor via http://localhost' });
      }
    }
    next();
  };
}

/** A file name for an upload: no folders, no characters Windows or Linux can't store. */
function uploadNameError(name) {
  if (typeof name !== 'string' || !name.trim()) return 'Missing file name';
  if (name.length > 120) return 'File name is too long (max 120 characters)';
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) return 'File name contains characters that are not allowed';
  if (/^\.|[. ]$/.test(name)) return 'File name must not start with a dot or end with a dot or space';
  if (!mediaKind(name)) return 'Only picture, video and audio files can be uploaded';
  return null;
}

/** How many string values in a question document equal this media path (backslashes count as slashes). */
function countMediaRefs(doc, rel) {
  let n = 0;
  const walk = (v) => {
    if (typeof v === 'string') { if (v.trim().replace(/\\/g, '/') === rel) n++; } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.keys(v).forEach((k) => walk(v[k]));
  };
  walk(doc);
  return n;
}

function mediaKind(name) {
  if (IMAGE_EXT.test(name)) return 'image';
  if (VIDEO_EXT.test(name)) return 'video';
  if (AUDIO_EXT.test(name)) return 'audio';
  return null;
}

/** All images and videos under media/, as forward-slash paths. */
function listMedia(mediaDir) {
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= MAX_MEDIA_FILES) return;
      if (e.name.startsWith('.')) continue;
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), relPath);
      else if (e.isFile() && mediaKind(e.name)) {
        let st = null;
        try { st = fs.statSync(path.join(dir, e.name)); } catch { continue; }
        out.push({ path: relPath, kind: mediaKind(e.name), size: st.size, modified: st.mtimeMs });
      }
    }
  };
  walk(mediaDir, '');
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

function sendError(res, err) {
  const status = err instanceof NotFoundError ? 404 : err instanceof ConflictError ? 409 : err instanceof InvalidError ? 400 : 500;
  res.status(status).json({ error: err.message });
}

function mountEditor(app, { sets, questions, state, switchSet, mediaDir, publicDir, allowRemote = false, log = console }) {
  const guard = createAccessGuard({ allowRemote });
  const api = express.Router();
  api.use(guard);
  api.use(express.json({ limit: '5mb' }));

  const openSet = (name) => {
    const { doc, error, modified } = sets.read(name);
    const normalized = doc ? normalizeDocument(doc, mediaDir) : { questions: [], errors: [error] };
    return {
      name,
      readOnly: name === sets.sample,
      active: state.get().activeSet === name,
      doc,
      error,
      modified,
      warnings: normalized.questions.map((q) => q.warnings),
      errors: normalized.errors,
    };
  };

  api.get('/sets', (req, res) => {
    res.json({ sets: sets.list(), active: state.get().activeSet, sample: sets.sample });
  });

  api.get('/sets/:name', (req, res) => {
    try { res.json(openSet(req.params.name)); } catch (err) { sendError(res, err); }
  });

  api.put('/sets/:name', (req, res) => {
    const name = req.params.name;
    try {
      sets.write(name, req.body && req.body.doc, { baseModified: req.body && req.body.baseModified });
      // The live game picks the change up right away (the file watcher may be off or slow).
      if (state.get().activeSet === name) questions.load();
      res.json(openSet(name));
    } catch (err) { sendError(res, err); }
  });

  api.post('/sets', (req, res) => {
    const { name, copyFrom } = req.body || {};
    try {
      sets.create(name, copyFrom);
      res.status(201).json(openSet(name));
    } catch (err) { sendError(res, err); }
  });

  api.post('/sets/:name/rename', (req, res) => {
    const from = req.params.name;
    const to = req.body && req.body.to;
    try {
      sets.rename(from, to);
      if (state.get().activeSet === from) switchSet(to, { keepSelection: true });
      res.json(openSet(to));
    } catch (err) { sendError(res, err); }
  });

  api.delete('/sets/:name', (req, res) => {
    const name = req.params.name;
    try {
      if (state.get().activeSet === name) {
        throw new InvalidError('This set is being used for the game. Switch to another set first.');
      }
      sets.remove(name);
      res.json({ ok: true });
    } catch (err) { sendError(res, err); }
  });

  api.post('/sets/:name/activate', (req, res) => {
    try {
      switchSet(req.params.name);
      res.json(openSet(req.params.name));
    } catch (err) { sendError(res, err); }
  });

  // Warnings for an unsaved document (live feedback while editing).
  api.post('/check', (req, res) => {
    const doc = req.body && req.body.doc;
    if (!doc || !Array.isArray(doc.questions)) return res.status(400).json({ error: 'Expected { doc: { questions } }' });
    const n = normalizeDocument(doc, mediaDir);
    res.json({ warnings: n.questions.map((q) => q.warnings), errors: n.errors });
  });

  api.get('/media', (req, res) => {
    res.json({ files: listMedia(mediaDir), limit: MAX_MEDIA_FILES });
  });

  // Upload: the request body is the raw file. ?folder=round3&name=pic.jpg[&overwrite=1]
  api.post('/media', (req, res) => {
    const name = String(req.query.name || '');
    const nameErr = uploadNameError(name);
    if (nameErr) return res.status(400).json({ error: nameErr });
    let folder = '';
    if (req.query.folder && String(req.query.folder).trim()) {
      const n = normalizeMediaPath(String(req.query.folder));
      if (n.error) return res.status(400).json({ error: `Folder ${n.error}` });
      if (n.rel.split('/').some((seg) => seg.startsWith('.') || /[<>:"\\|?*]/.test(seg))) {
        return res.status(400).json({ error: 'Folder name contains characters that are not allowed' });
      }
      folder = n.rel;
    }
    const rel = folder ? `${folder}/${name}` : name;
    const dest = path.join(mediaDir, ...rel.split('/'));
    // Case-insensitive clash check (one file on Windows, two on Linux).
    const dir = path.dirname(dest);
    let clash = null;
    try {
      clash = fs.readdirSync(dir).find((f) => f.toLowerCase() === name.toLowerCase()) || null;
    } catch { /* folder doesn't exist yet */ }
    const overwrite = req.query.overwrite === '1';
    if (clash && !(overwrite && clash === name)) {
      return res.status(409).json({ error: `"${folder ? folder + '/' : ''}${clash}" already exists`, existing: folder ? `${folder}/${clash}` : clash });
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
    const tmp = `${dest}.${process.pid}.upload`;
    const out = fs.createWriteStream(tmp);
    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      out.destroy();
      fs.rm(tmp, { force: true }, () => {});
      if (!res.headersSent) res.status(500).json({ error: err.message || 'Upload failed' });
    };
    req.on('aborted', () => fail(new Error('Upload cancelled')));
    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      if (failed) return;
      try {
        fs.renameSync(tmp, dest);
      } catch (err) {
        return fail(err);
      }
      log.info && log.info(`Uploaded media/${rel}`);
      questions.load(); // a question waiting for this file stops showing "missing"
      const st = fs.statSync(dest);
      res.status(201).json({ path: rel, kind: mediaKind(name), size: st.size, modified: st.mtimeMs });
    });
    req.pipe(out);
  });

  // Rename a media file, in its folder: { from: "round3/10_caps.jpg", name: "ra.jpg", set, force }.
  // The extension stays. When other saved sets (not `set`, whose open copy the editor updates
  // itself) use the file, it answers 409 { usedIn } unless force is set.
  api.post('/media/rename', (req, res) => {
    const body = req.body || {};
    const from = normalizeMediaPath(String(body.from || ''));
    if (from.error || !from.rel) return res.status(400).json({ error: `File ${from.error || 'is missing'}` });
    const name = String(body.name || '').trim();
    const nameErr = uploadNameError(name);
    if (nameErr) return res.status(400).json({ error: nameErr });
    const oldName = from.rel.slice(from.rel.lastIndexOf('/') + 1);
    if (path.extname(name).toLowerCase() !== path.extname(oldName).toLowerCase()) {
      return res.status(400).json({ error: `Keep the extension "${path.extname(oldName)}"` });
    }
    const folder = from.rel.includes('/') ? from.rel.slice(0, from.rel.lastIndexOf('/')) : '';
    const to = folder ? `${folder}/${name}` : name;
    const src = path.join(mediaDir, ...from.rel.split('/'));
    const dest = path.join(mediaDir, ...to.split('/'));
    let entries;
    try { entries = fs.readdirSync(path.dirname(src)); } catch { entries = []; }
    // Exact case: the file the questions point to must be there as written.
    if (!entries.includes(oldName) || !fs.statSync(src).isFile()) {
      return res.status(404).json({ error: `"${from.rel}" is not in the media folder` });
    }
    if (name === oldName) return res.json({ path: to, from: from.rel });
    // A change of letter case only is fine; any other file with that name is a clash.
    const clash = entries.find((f) => f.toLowerCase() === name.toLowerCase() && f !== oldName);
    if (clash) return res.status(409).json({ error: `"${folder ? folder + '/' : ''}${clash}" already exists` });
    if (!body.force) {
      const usedIn = sets.list()
        .filter((s) => s.name !== body.set)
        .filter((s) => { try { return countMediaRefs(sets.read(s.name).doc, from.rel) > 0; } catch { return false; } })
        .map((s) => s.name);
      if (usedIn.length) {
        return res.status(409).json({ error: `Also used in: ${usedIn.join(', ')}`, usedIn });
      }
    }
    try {
      fs.renameSync(src, dest);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
    log.info && log.info(`Renamed media/${from.rel} to media/${to}`);
    questions.load();
    res.json({ path: to, from: from.rel });
  });

  app.use('/api/editor', api);
  app.get('/editor', guard, (req, res) => res.sendFile(path.join(publicDir, 'editor', 'index.html')));
}

module.exports = { mountEditor, listMedia, countMediaRefs, uploadNameError, isLocalRequest, setNameError };
