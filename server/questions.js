'use strict';

// Loads, validates and watches data/questions.json.
//
// The file on disk is the single source of question data (a future /editor page will
// write it via save()). Every record is normalized into a runtime shape that also carries
// `warnings` and resolved `media` info, so a bad record or a missing file shows up as a
// warning in /control instead of crashing the server.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const Grid = require('../public/shared/grid.js');
const Clues = require('../public/shared/clues.js');

const MAX_SEGMENTS = 8; // question segments of a video/audio question, the questionClip included
const TYPES = ['text', 'image', 'video', 'grid', 'audio', 'clues'];
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg|bmp|tiff?)$/i;
const VIDEO_EXT = /\.(mp4|m4v|webm|ogv|mov|mkv)$/i;
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)$/i;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * YouTube video id from a link or a bare id: youtu.be/ID, youtube.com/watch?v=ID,
 * /shorts/ID, /embed/ID, /live/ID, music.youtube.com. Returns { id } or { error }.
 */
/** Tags from a list or a comma-separated string: trimmed, without empties or repeats (letter case
 *  ignored; the first spelling wins). null when the value is neither. */
function parseTags(input) {
  let list;
  if (typeof input === 'string') list = input.split(',');
  else if (Array.isArray(input)) list = input.filter((t) => typeof t === 'string' || typeof t === 'number').map(String);
  else return null;
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const t = raw.trim().replace(/\s+/g, ' ');
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

function parseYouTube(input) {
  if (typeof input !== 'string' || !input.trim()) return { error: 'YouTube link is empty' };
  const text = input.trim();
  if (YOUTUBE_ID.test(text)) return { id: text };
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : 'https://' + text);
  } catch {
    return { error: `"${text}" is not a YouTube link` };
  }
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let id = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else {
      const m = /^\/(shorts|embed|live|v)\/([^/?#]+)/.exec(url.pathname);
      if (m) id = m[2];
    }
  } else {
    return { error: `"${text}" is not a YouTube link` };
  }
  if (!id || !YOUTUBE_ID.test(id)) return { error: `Could not find the video id in "${text}"` };
  return { id };
}

/**
 * Normalizes a media path from questions.json: forward slashes, relative to the media
 * folder, no "..", no absolute or drive paths. Returns { rel } or { error }.
 */
function normalizeMediaPath(input) {
  if (typeof input !== 'string' || !input.trim()) return { error: 'path is empty' };
  const p = input.trim().replace(/\\/g, '/');
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p) || path.isAbsolute(p)) {
    return { error: `"${input}" must be relative to the media folder, not an absolute path` };
  }
  const segments = p.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.includes('..')) return { error: `"${input}" must not contain ".."` };
  if (!segments.length) return { error: 'path is empty' };
  return { rel: segments.join('/') };
}

/**
 * Checks that a relative media path exists with EXACTLY this letter case.
 * Windows and macOS ignore case, Linux does not, so a case mismatch would work on the
 * host's laptop but break elsewhere. Matching is done segment by segment against
 * readdir() so results are identical on every OS.
 * Returns { status: 'ok' | 'missing' | 'case-mismatch', actual }.
 */
function checkMediaFile(mediaDir, rel) {
  let dir = mediaDir;
  const actual = [];
  let mismatch = false;
  const segments = rel.split('/');
  for (let i = 0; i < segments.length; i++) {
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return { status: 'missing' };
    }
    let name = segments[i];
    if (!entries.includes(name)) {
      const lower = name.toLowerCase();
      const found = entries.find((e) => e.toLowerCase() === lower);
      if (!found) return { status: 'missing' };
      name = found;
      mismatch = true;
    }
    actual.push(name);
    dir = path.join(dir, name);
  }
  try {
    if (!fs.statSync(dir).isFile()) return { status: 'missing' };
  } catch {
    return { status: 'missing' };
  }
  return { status: mismatch ? 'case-mismatch' : 'ok', actual: actual.join('/') };
}

/** Parses a clip time: number of seconds, or "ss", "m:ss", "h:mm:ss" (decimals allowed). */
function parseTime(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : NaN;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const parts = value.trim().split(':');
  if (parts.length > 3) return NaN;
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    // Only the last part may have decimals; earlier parts must be whole numbers.
    const ok = i === parts.length - 1 ? /^\d+(\.\d+)?$/.test(part) : /^\d+$/.test(part);
    if (!ok) return NaN;
    const n = Number(part);
    if (i > 0 && n >= 60) return NaN;
    total = total * 60 + n;
  }
  return total;
}

/** Validates { start, end }. Returns { clip } or { error }. */
function normalizeClip(raw, label) {
  if (raw === undefined || raw === null) return { clip: null };
  if (typeof raw !== 'object') return { error: `${label} must be an object like { "start": 0, "end": 5 }` };
  const start = parseTime(raw.start === undefined ? 0 : raw.start);
  const end = parseTime(raw.end);
  if (Number.isNaN(start)) return { error: `${label}.start "${raw.start}" is not a valid time` };
  if (Number.isNaN(end)) return { error: `${label}.end "${raw.end}" is not a valid time` };
  if (end <= start) return { error: `${label}.end (${end}s) must be after start (${start}s)` };
  return { clip: { start, end } };
}

function mediaUrl(prefix, rel) {
  return prefix + rel.split('/').map(encodeURIComponent).join('/');
}

/** Normalizes one raw record. Never throws. */
function normalizeQuestion(raw, index, mediaDir) {
  const warnings = [];
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (r !== raw) warnings.push('Record is not an object');

  let id = typeof r.id === 'string' || typeof r.id === 'number' ? String(r.id).trim() : '';
  if (!id) {
    id = `#${index + 1}`;
    warnings.push(`Missing id; using "${id}"`);
  }

  let type = r.type;
  if (!TYPES.includes(type)) {
    warnings.push(`Unknown type "${type}"; treating as text`);
    type = 'text';
  }

  const str = (v) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
  const prompt = str(r.prompt);
  const answer = str(r.answer);
  if (!prompt.trim()) warnings.push('Prompt is empty');
  if (!answer.trim()) warnings.push('Answer is empty');

  let points = null;
  if (r.points !== undefined && r.points !== null) {
    if (typeof r.points === 'number' && Number.isFinite(r.points)) points = r.points;
    else warnings.push(`points "${r.points}" is not a number; ignored`);
  }

  // Points taken off a team for a wrong answer (default 0).
  let penalty = null;
  if (r.penalty !== undefined && r.penalty !== null) {
    if (typeof r.penalty === 'number' && Number.isFinite(r.penalty) && r.penalty >= 0) penalty = r.penalty;
    else warnings.push(`penalty "${r.penalty}" must be a number of points (0 or more); ignored`);
  }

  let highlights = [];
  if (r.highlights !== undefined) {
    if (!Array.isArray(r.highlights)) {
      warnings.push('highlights must be an array of phrases');
    } else {
      highlights = r.highlights.filter((h) => typeof h === 'string' && h.trim()).map((h) => h.trim());
      const haystack = (prompt + '\n' + answer).toLowerCase();
      for (const h of highlights) {
        if (!haystack.includes(h.toLowerCase())) {
          warnings.push(`Highlight "${h}" does not appear in the prompt or answer`);
        }
      }
    }
  }

  let tags = [];
  if (r.tags !== undefined && r.tags !== null) {
    const t = parseTags(r.tags);
    if (t === null) warnings.push('tags must be a list of words, like ["round 1", "easy"]');
    else tags = t;
  }

  const q = {
    id,
    type,
    category: str(r.category).trim() || null,
    tags, // private labels for grouping questions on /control and /editor

    points,
    penalty,
    prompt,
    answer,
    hostNotes: str(r.hostNotes),
    highlights,
    imageFile: null,
    videoFile: null,
    audioFile: null,
    // Video and audio questions: where the clip comes from. 'file' (media folder) or 'youtube'.
    source: null,
    youtube: null, // YouTube video id
    revealOnTv: false, // audio questions: the reveal clip plays on the TV with picture (default true for audio; false: on the laptop)
    grid: null, // grid questions: starting [cols, rows]
    minPoints: null,
    pointsPerTile: null,
    // Picture clue questions: [{ imageFile, caption, url, thumbUrl, ok, status }] and the
    // points lost per extra picture shown (0: fixed points).
    clues: null,
    pointsPerClue: null,
    questionClip: null,
    revealClip: null,
    // Video and audio questions: a separate video for the reveal (e.g. the song with lyrics):
    // { kind: 'youtube', id } or { kind: 'file', file, url, ok, status }. null: the reveal uses
    // the question's own clip source.
    reveal: null,
    // Video and audio questions: more question segments after questionClip, played one by one
    // on /control (e.g. a few more seconds of the song). [{ start, end }]
    extraClips: [],
    media: null, // { url, thumbUrl?, ok, status }
    warnings,
  };

  const resolveMedia = (field, extRe, kind) => {
    const n = normalizeMediaPath(r[field]);
    if (n.error) {
      warnings.push(`${field}: ${n.error}`);
      q.media = { url: null, thumbUrl: null, ok: false, status: 'invalid' };
      return;
    }
    q[field] = n.rel;
    if (!extRe.test(n.rel)) warnings.push(`${field} "${n.rel}" does not look like ${kind} file`);
    const check = checkMediaFile(mediaDir, n.rel);
    if (check.status === 'missing') {
      warnings.push(`Media file not found: media/${n.rel}`);
      q.media = { url: null, thumbUrl: null, ok: false, status: 'missing' };
      return;
    }
    if (check.status === 'case-mismatch') {
      warnings.push(
        `Filename case differs: questions.json says "${n.rel}" but the file is "${check.actual}". ` +
          'This works on Windows but will break on Linux; fix the spelling.'
      );
    }
    // Serve the file by its real name so it works on every OS even with a case mismatch.
    q.media = {
      url: mediaUrl('/media/', check.actual),
      thumbUrl: type === 'image' || type === 'grid' ? mediaUrl('/thumbs/', check.actual) : null,
      ok: check.status === 'ok',
      status: check.status,
    };
  };

  if (type === 'image') {
    resolveMedia('imageFile', IMAGE_EXT, 'an image');
  } else if (type === 'grid') {
    resolveMedia('imageFile', IMAGE_EXT, 'an image');
    q.grid = Grid.DEFAULT.slice();
    if (r.grid !== undefined && r.grid !== null) {
      const size = Grid.parseSize(r.grid);
      if (size) q.grid = size;
      else warnings.push(`grid "${JSON.stringify(r.grid)}" should be like [3, 3] or "4x3"; using 3x3`);
    }
    // Scoring: worth `points` with one tile open, `pointsPerTile` less for each extra tile,
    // never below `minPoints`.
    const num = (field, fallback) => {
      const v = r[field];
      if (v === undefined || v === null) return fallback;
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
      warnings.push(`${field} "${v}" is not a number of 0 or more; using ${fallback}`);
      return fallback;
    };
    if (q.points === null) q.points = q.grid[0] * q.grid[1];
    q.pointsPerTile = num('pointsPerTile', 1);
    q.minPoints = Math.min(num('minPoints', 1), q.points);
  } else if (type === 'clues') {
    q.clues = [];
    const list = Array.isArray(r.clues) ? r.clues : [];
    if (r.clues !== undefined && !Array.isArray(r.clues)) warnings.push('clues must be a list of pictures');
    if (!list.length) warnings.push('No pictures yet: add some clues');
    if (list.length > Clues.MAX) warnings.push(`Only the first ${Clues.MAX} pictures are used`);
    list.slice(0, Clues.MAX).forEach((item, i) => {
      const raw = typeof item === 'string' ? { imageFile: item } : item && typeof item === 'object' ? item : {};
      const clue = { imageFile: null, caption: str(raw.caption).trim(), url: null, thumbUrl: null, ok: false, status: 'invalid' };
      const label = `Picture ${i + 1}`;
      const n = normalizeMediaPath(raw.imageFile);
      if (n.error) {
        warnings.push(`${label}: ${n.error}`);
      } else {
        clue.imageFile = n.rel;
        if (!IMAGE_EXT.test(n.rel)) warnings.push(`${label}: "${n.rel}" does not look like an image file`);
        const check = checkMediaFile(mediaDir, n.rel);
        if (check.status === 'missing') {
          warnings.push(`${label}: media file not found: media/${n.rel}`);
          clue.status = 'missing';
        } else {
          if (check.status === 'case-mismatch') {
            warnings.push(`${label}: filename case differs: "${n.rel}" but the file is "${check.actual}". This breaks on Linux; fix the spelling.`);
          }
          clue.url = mediaUrl('/media/', check.actual);
          clue.thumbUrl = mediaUrl('/thumbs/', check.actual);
          clue.ok = check.status === 'ok';
          clue.status = check.status;
        }
      }
      q.clues.push(clue);
    });
    const num = (field, fallback) => {
      const v = r[field];
      if (v === undefined || v === null) return fallback;
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
      warnings.push(`${field} "${v}" is not a number of 0 or more; using ${fallback}`);
      return fallback;
    };
    q.pointsPerClue = num('pointsPerClue', 0);
    if (q.pointsPerClue) q.minPoints = num('minPoints', 1);
  } else if (type === 'video' || type === 'audio') {
    const fileField = type === 'video' ? 'videoFile' : 'audioFile';
    const hasYouTube = r.youtube !== undefined && r.youtube !== null && r.youtube !== '';
    if (hasYouTube) {
      if (r[fileField]) warnings.push(`Both "youtube" and "${fileField}" are set; using YouTube`);
      q.source = 'youtube';
      const yt = parseYouTube(String(r.youtube));
      if (yt.error) {
        warnings.push(`youtube: ${yt.error}`);
        q.media = { url: null, thumbUrl: null, ok: false, status: 'invalid' };
      } else {
        q.youtube = yt.id;
        q.media = { url: null, thumbUrl: null, ok: true, status: 'youtube' };
      }
    } else {
      q.source = 'file';
      if (type === 'video') resolveMedia('videoFile', VIDEO_EXT, 'a video');
      else resolveMedia('audioFile', new RegExp(AUDIO_EXT.source + '|' + VIDEO_EXT.source, 'i'), 'an audio or video');
    }
    const hasRevealYt = r.revealYoutube !== undefined && r.revealYoutube !== null && r.revealYoutube !== '';
    const hasRevealFile = r.revealVideoFile !== undefined && r.revealVideoFile !== null && r.revealVideoFile !== '';
    if (hasRevealYt) {
      if (hasRevealFile) warnings.push('Both "revealYoutube" and "revealVideoFile" are set; using YouTube');
      const yt = parseYouTube(String(r.revealYoutube));
      if (yt.error) warnings.push(`revealYoutube: ${yt.error}; the reveal uses the question's own clip`);
      else q.reveal = { kind: 'youtube', id: yt.id };
    } else if (hasRevealFile) {
      const n = normalizeMediaPath(r.revealVideoFile);
      if (n.error) {
        warnings.push(`revealVideoFile: ${n.error}; the reveal uses the question's own clip`);
      } else {
        if (!VIDEO_EXT.test(n.rel)) warnings.push(`revealVideoFile "${n.rel}" does not look like a video file`);
        const check = checkMediaFile(mediaDir, n.rel);
        if (check.status === 'missing') {
          warnings.push(`Reveal video not found: media/${n.rel}; the reveal uses the question's own clip`);
        } else {
          if (check.status === 'case-mismatch') {
            warnings.push(`Reveal video filename case differs: "${n.rel}" but the file is "${check.actual}". This breaks on Linux; fix the spelling.`);
          }
          q.reveal = { kind: 'file', file: n.rel, url: mediaUrl('/media/', check.actual), ok: check.status === 'ok', status: check.status };
        }
      }
    }
    const what = type === 'video' ? 'video' : 'audio';
    const qc = normalizeClip(r.questionClip, 'questionClip');
    if (qc.error) warnings.push(qc.error);
    else if (!qc.clip) warnings.push(`questionClip is missing; the question stage will play the whole ${what}`);
    q.questionClip = qc.clip || null;
    if (r.extraClips !== undefined && r.extraClips !== null) {
      if (!Array.isArray(r.extraClips)) warnings.push('extraClips must be a list of { "start", "end" }');
      else {
        if (r.extraClips.length > MAX_SEGMENTS - 1) warnings.push(`Only the first ${MAX_SEGMENTS - 1} extra segments are used`);
        r.extraClips.slice(0, MAX_SEGMENTS - 1).forEach((raw, i) => {
          const c = normalizeClip(raw, `Segment ${i + 2}`);
          if (c.error) warnings.push(c.error + '; skipped');
          else if (c.clip) q.extraClips.push(c.clip);
        });
      }
    }
    const rc = normalizeClip(r.revealClip, 'revealClip');
    if (rc.error) warnings.push(rc.error + `; the reveal will play the whole ${q.reveal ? 'reveal video' : what}`);
    q.revealClip = rc.clip || null;
    if (type === 'audio') {
      if (r.revealOnTv !== undefined && typeof r.revealOnTv !== 'boolean') warnings.push('revealOnTv must be true or false');
      q.revealOnTv = r.revealOnTv !== false;
    }
  }

  return q;
}

/** Normalizes a whole parsed questions.json document. */
function normalizeDocument(doc, mediaDir) {
  const errors = [];
  let list;
  if (Array.isArray(doc)) list = doc;
  else if (doc && Array.isArray(doc.questions)) list = doc.questions;
  else {
    errors.push('questions.json must contain { "questions": [ ... ] }');
    list = [];
  }
  const seen = new Map();
  const questions = list.map((raw, i) => {
    const q = normalizeQuestion(raw, i, mediaDir);
    if (seen.has(q.id)) {
      const newId = `${q.id}~${i + 1}`;
      q.warnings.push(`Duplicate id "${q.id}"; renamed to "${newId}" for this session`);
      q.id = newId;
    }
    seen.set(q.id, true);
    return q;
  });
  return { questions, errors };
}

class QuestionStore extends EventEmitter {
  constructor({ file, mediaDir, log = console }) {
    super();
    this.file = file;
    this.mediaDir = mediaDir;
    this.log = log;
    this.questions = [];
    this.byId = new Map();
    this.loadError = null;
    this.errors = [];
    this.loadedAt = 0;
    this._watcher = null;
    this._timer = null;
  }

  /** (Re)loads the file. On a parse error the last good question set is kept. */
  load() {
    let text;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      this.loadError = err.code === 'ENOENT'
        ? `Questions file not found: ${this.file}`
        : `Could not read questions file: ${err.message}`;
      this.log.warn(this.loadError);
      this.emit('change');
      return false;
    }
    let doc;
    try {
      doc = JSON.parse(text.replace(/^﻿/, '')); // tolerate a BOM from Windows editors
    } catch (err) {
      this.loadError = `${path.basename(this.file)} is not valid JSON (${err.message}). ` +
        (this.questions.length ? 'Still using the last good version.' : '');
      this.log.warn(this.loadError);
      this.emit('change');
      return false;
    }
    const { questions, errors } = normalizeDocument(doc, this.mediaDir);
    this.questions = questions;
    this.byId = new Map(questions.map((q) => [q.id, q]));
    this.errors = errors;
    this.loadError = null;
    this.loadedAt = Date.now();
    this.emit('change');
    return true;
  }

  get(id) {
    return this.byId.get(id) || null;
  }

  /** Switches to another questions file (question sets) and loads it. */
  setFile(file) {
    if (file === this.file) return this.load();
    this.file = file;
    this.questions = [];
    this.byId = new Map();
    this.errors = [];
    return this.load();
  }

  list() {
    return this.questions;
  }

  /** Revalidates media without re-reading JSON (e.g. after files are added to media/). */
  recheckMedia() {
    return this.load();
  }

  /**
   * Writes a raw questions document atomically and reloads it.
   * Extension point for the future /editor page.
   */
  save(doc) {
    const tmp = this.file + '.tmp';
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
    fs.renameSync(tmp, this.file);
    return this.load();
  }

  /** Reloads automatically when questions.json changes on disk. */
  watch() {
    if (this._watcher) return;
    const dir = path.dirname(this.file);
    try {
      // Watch the folder, not the file: many editors save by replacing the file.
      // The file name is checked on every event because setFile() can switch sets.
      this._watcher = fs.watch(dir, (event, filename) => {
        if (filename && filename !== path.basename(this.file)) return;
        clearTimeout(this._timer);
        this._timer = setTimeout(() => this.load(), 200);
      });
      this._watcher.on('error', (err) => this.log.warn('questions watcher error:', err.message));
    } catch (err) {
      this.log.warn('Could not watch questions.json for changes:', err.message);
    }
  }

  unwatch() {
    clearTimeout(this._timer);
    if (this._watcher) this._watcher.close();
    this._watcher = null;
  }

  /** Payload sent to clients. */
  toJSON() {
    return {
      questions: this.questions,
      loadError: this.loadError,
      errors: this.errors,
      loadedAt: this.loadedAt,
    };
  }
}

module.exports = {
  QuestionStore,
  normalizeMediaPath,
  checkMediaFile,
  normalizeQuestion,
  normalizeDocument,
  parseTime,
  IMAGE_EXT,
  VIDEO_EXT,
  AUDIO_EXT,
  parseYouTube,
  parseTags,
};
