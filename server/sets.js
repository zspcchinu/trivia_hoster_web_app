'use strict';

// Question sets: every *.json file in the data folder is one quiz ("set"). The set's name
// is the file name without ".json". data/questions.json holds the samples; it is
// read-only in the editor so it always stays as shipped.

const fs = require('fs');
const path = require('path');

const SAMPLE_SET = 'questions';
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Returns an error message for an unusable set name, or null if it's fine. */
function setNameError(name) {
  if (typeof name !== 'string' || !name.trim()) return 'Enter a name';
  if (name !== name.trim()) return 'The name must not start or end with a space';
  if (name.length > 60) return 'Use at most 60 characters';
  if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/.test(name)) {
    return 'Use letters, digits, spaces, dots, dashes and underscores, starting with a letter or digit';
  }
  if (/\.$/.test(name)) return 'The name must not end with a dot';
  if (/\.json$/i.test(name)) return 'Leave out ".json"';
  if (WINDOWS_RESERVED.test(name.split('.')[0])) return `"${name}" is reserved on Windows`;
  return null;
}

class ConflictError extends Error {}
class NotFoundError extends Error {}
class InvalidError extends Error {}

class QuestionSets {
  constructor({ dataDir, sample = SAMPLE_SET }) {
    this.dataDir = dataDir;
    this.sample = sample;
  }

  fileFor(name) {
    return path.join(this.dataDir, name + '.json');
  }

  _names() {
    let entries;
    try {
      entries = fs.readdirSync(this.dataDir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    return entries
      .filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.'))
      .map((e) => e.name.slice(0, -5))
      .filter((n) => !setNameError(n));
  }

  /** Exact (case-sensitive) existence check, the same on Windows and Linux. */
  exists(name) {
    return this._names().includes(name);
  }

  /** [{ name, sample, questions (count or null), error, modified }], samples first. */
  list() {
    return this._names()
      .map((name) => {
        const info = { name, sample: name === this.sample, questions: null, error: null, modified: 0 };
        try {
          const file = this.fileFor(name);
          info.modified = fs.statSync(file).mtimeMs;
          const doc = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
          const list = Array.isArray(doc) ? doc : doc && doc.questions;
          info.questions = Array.isArray(list) ? list.length : null;
          if (info.questions === null) info.error = 'No "questions" list';
        } catch (err) {
          info.error = err instanceof SyntaxError ? 'Not valid JSON' : err.message;
        }
        return info;
      })
      .sort((a, b) => (a.sample !== b.sample ? (a.sample ? -1 : 1) : a.name.localeCompare(b.name)));
  }

  _require(name) {
    if (setNameError(name) || !this.exists(name)) throw new NotFoundError(`No question set named "${name}"`);
  }

  _checkNew(name) {
    const err = setNameError(name);
    if (err) throw new InvalidError(err);
    // Case-insensitive so "Quiz" and "quiz" can't both exist (they'd be one file on Windows).
    if (this._names().some((n) => n.toLowerCase() === name.toLowerCase())) {
      throw new ConflictError(`A set named "${name}" already exists`);
    }
  }

  /** { doc, text, modified } for a set. */
  read(name) {
    this._require(name);
    const file = this.fileFor(name);
    const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
    let doc = null;
    let error = null;
    try {
      doc = JSON.parse(text);
    } catch (err) {
      error = `Not valid JSON: ${err.message}`;
    }
    return { doc, error, text, modified: fs.statSync(file).mtimeMs };
  }

  /**
   * Saves a set. baseModified (from read) guards against overwriting changes made in a
   * text editor since the set was opened.
   */
  write(name, doc, { baseModified, create = false } = {}) {
    if (name === this.sample) throw new InvalidError('The sample set is read-only. Duplicate it to make changes.');
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.questions)) {
      throw new InvalidError('Expected { "questions": [ ... ] }');
    }
    if (create) this._checkNew(name);
    else {
      this._require(name);
      const current = fs.statSync(this.fileFor(name)).mtimeMs;
      if (baseModified !== undefined && baseModified !== null && Math.abs(current - baseModified) > 1) {
        throw new ConflictError('This set was changed somewhere else since you opened it');
      }
    }
    const file = this.fileFor(name);
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, ...doc }, null, 2) + '\n');
    try {
      fs.renameSync(tmp, file);
    } catch (err) {
      fs.writeFileSync(file, fs.readFileSync(tmp));
      fs.rmSync(tmp, { force: true });
    }
    return fs.statSync(file).mtimeMs;
  }

  create(name, copyFrom) {
    let doc = { version: 1, questions: [] };
    if (copyFrom !== undefined && copyFrom !== null) {
      const src = this.read(copyFrom);
      if (!src.doc) throw new InvalidError(`"${copyFrom}" can't be copied: ${src.error}`);
      doc = src.doc;
    }
    return this.write(name, Array.isArray(doc) ? { questions: doc } : doc, { create: true });
  }

  rename(from, to) {
    if (from === this.sample) throw new InvalidError('The sample set can\'t be renamed');
    this._require(from);
    if (from.toLowerCase() !== to.toLowerCase()) this._checkNew(to);
    else if (setNameError(to)) throw new InvalidError(setNameError(to));
    fs.renameSync(this.fileFor(from), this.fileFor(to));
  }

  remove(name) {
    if (name === this.sample) throw new InvalidError('The sample set can\'t be deleted');
    this._require(name);
    fs.rmSync(this.fileFor(name));
  }
}

module.exports = { QuestionSets, setNameError, SAMPLE_SET, ConflictError, NotFoundError, InvalidError };
