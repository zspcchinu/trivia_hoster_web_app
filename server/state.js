'use strict';

// Game state: a pure reducer (applyCommand) plus a store that persists to a small JSON
// file and emits 'change'. The server is the single source of truth; clients only send
// commands and render the snapshots they receive.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { defaultBuzzer, applyTeamCommand, startRound, closeRound, sanitizeTeams, DEFAULT_ANSWER_SECONDS } = require('./teams');
const Grid = require('../public/shared/grid.js');
const Clues = require('../public/shared/clues.js');
const Clip = require('../public/shared/clip.js');

const STAGES = ['standby', 'question', 'answer', 'full'];
const PLAYBACK_STATUSES = ['idle', 'loading', 'ready', 'playing', 'paused', 'ended', 'error'];

function defaultState() {
  return {
    version: 1,
    // Which question set (data/<name>.json) is loaded. Set by the server, not by commands.
    activeSet: null,
    questionId: null,
    stage: 'standby',
    highlights: false,
    imageShown: false,
    // Questions the host marked done, per question set: { [setName]: [questionId, ...] }.
    done: {},
    // Video and audio questions: the answer text is shown during the reveal clip ("full" stage).
    // In the "answer" stage the text is always shown.
    answerText: false,
    // Video command for the display. cmdSeq increases on every new command so a display
    // acts on it exactly once; mode/playing/position let a freshly loaded display restore
    // what should be on screen.
    // segment: which question segment plays in "question" mode (0 = questionClip, see Clip.segments).
    video: { mode: 'question', playing: false, cmdSeq: 0, position: null, segment: 0 },
    // Grid questions: current size and the uncovered areas (see public/shared/grid.js).
    grid: null,
    // Picture clue questions: how many pictures are on the TV (see public/shared/clues.js).
    cluesShown: 0,
    // Last playback report from the display (for /control).
    playback: idlePlayback(),
    displays: 0,
    updatedAt: 0,
    // Teams and scores (see teams.js). Controllers are paired to teams on /control.
    teams: [],
    teamSeq: 0,
    buzzer: defaultBuzzer(),
    settings: { autoOpenBuzzers: true, answerSeconds: DEFAULT_ANSWER_SECONDS },
  };
}

function idlePlayback(questionId = null) {
  return { status: 'idle', time: 0, duration: null, error: null, questionId, mode: null };
}

/** Stages available for a question, in order. "full" only exists for video questions. */
function stagesFor(q) {
  if (!q) return ['standby'];
  return Clip.playable(q) ? STAGES : STAGES.slice(0, 3);
}

function doneKey(state) { return state.activeSet || ''; }
/** Ids of the done questions in the active set. */
function doneList(state) {
  const l = state.done && state.done[doneKey(state)];
  return Array.isArray(l) ? l : [];
}

function bumpVideo(state, changes) {
  return { ...state.video, ...changes, cmdSeq: state.video.cmdSeq + 1 };
}

function selectQuestion(state, id, q) {
  return {
    ...state,
    questionId: id,
    grid: q && q.type === 'grid' ? Grid.initial(q) : null,
    cluesShown: 0,
    stage: 'standby',
    highlights: false,
    imageShown: false,
    answerText: false,
    video: bumpVideo(state, { mode: 'question', playing: false, position: null, segment: 0 }),
    playback: idlePlayback(id),
    buzzer: { ...defaultBuzzer(), resultSeq: state.buzzer.resultSeq },
  };
}

/** Nothing selected, TV on standby; teams, scores and settings are kept. */
function clearSelection(state) {
  return {
    ...state,
    questionId: null,
    stage: 'standby',
    highlights: false,
    imageShown: false,
    answerText: false,
    grid: null,
    cluesShown: 0,
    video: bumpVideo(state, { mode: 'question', playing: false, position: null, segment: 0 }),
    playback: idlePlayback(null),
    buzzer: { ...defaultBuzzer(), resultSeq: state.buzzer.resultSeq },
  };
}

function buzzerUntouched(b) {
  return !b.winner && !b.order.length && !b.lockedOut.length && !b.result;
}

/** Pauses a playing video (used when a team buzzes in). */
function pauseVideo(state) {
  return state.video.playing ? { ...state, video: bumpVideo(state, { playing: false }) } : state;
}

function setStage(state, stage, q) {
  if (!stagesFor(q).includes(stage) || stage === state.stage) return state;
  const next = { ...state, stage };
  // The answer text stays up when the reveal clip starts after it; otherwise it starts hidden.
  next.answerText = stage === 'full' && (state.stage === 'answer' || (state.stage === 'full' && state.answerText));
  // Buzzer: the round starts when the question first appears and ends at the reveal.
  if (stage === 'question' && state.stage === 'standby' && buzzerUntouched(state.buzzer)) {
    next.buzzer = startRound(state);
  } else if (stage === 'answer' || stage === 'full') {
    next.buzzer = closeRound(state);
  }
  if (Clip.playable(q)) {
    const from = state.stage;
    if (stage === 'standby') {
      if (state.video.playing) next.video = bumpVideo(state, { playing: false });
    } else if (stage === 'question' && from === 'standby') {
      // Showing the question starts its clip (first segment) from the beginning.
      next.video = bumpVideo(state, { mode: 'question', playing: true, position: null, segment: 0 });
    } else if (stage === 'full') {
      next.video = bumpVideo(state, { mode: 'full', playing: true, position: null });
    } else if (from === 'full' && stage === 'question') {
      // Back to the question: the question clip again, paused at its start.
      next.video = bumpVideo(state, { mode: 'question', playing: false, position: null });
    } else if (from === 'full') {
      // Leaving the full clip for the answer pauses it.
      if (state.video.playing) next.video = bumpVideo(state, { playing: false });
    }
  }
  return next;
}

/**
 * Space / arrow keys for video and audio questions:
 *   standby → question → reveal clip → reveal clip + answer text
 * (the answer stage, text without the clip, steps on to the reveal clip).
 */
function stepClipQuestion(state, dir, q) {
  const st = state.stage;
  if (dir > 0) {
    if (st === 'standby') return setStage(state, 'question', q);
    if (st === 'question' || st === 'answer') return setStage(state, 'full', q);
    if (st === 'full' && !state.answerText) return { ...state, answerText: true };
    return state;
  }
  if (st === 'full' && state.answerText) return { ...state, answerText: false };
  if (st === 'full' || st === 'answer') return setStage(state, 'question', q);
  if (st === 'question') return setStage(state, 'standby', q);
  return state;
}

/**
 * Pure state transition. Returns the SAME object when nothing changes, so callers can
 * skip broadcasting. Never throws on bad input.
 *   questions: { get(id), list() }
 */
function applyCommand(state, cmd, questions) {
  if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') return state;
  const q = state.questionId ? questions.get(state.questionId) : null;
  const list = questions.list();
  const teamResult = applyTeamCommand(state, cmd, q, (s) => (Clip.playable(q) ? pauseVideo(s) : s));
  if (teamResult !== undefined) return teamResult;

  switch (cmd.type) {
    case 'select': {
      if (!questions.get(cmd.id) || cmd.id === state.questionId) return state;
      return selectQuestion(state, cmd.id, questions.get(cmd.id));
    }
    case 'nextQuestion':
    case 'prevQuestion': {
      if (!list.length) return state;
      const idx = list.findIndex((x) => x.id === state.questionId);
      let target;
      if (idx === -1) target = cmd.type === 'nextQuestion' ? 0 : list.length - 1;
      else target = idx + (cmd.type === 'nextQuestion' ? 1 : -1);
      if (target < 0 || target >= list.length) return state;
      return selectQuestion(state, list[target].id, list[target]);
    }
    case 'stage':
      return setStage(state, cmd.stage, q);
    case 'standby':
      return setStage(state, 'standby', q);
    case 'nextStage':
    case 'prevStage': {
      if (Clip.playable(q)) return stepClipQuestion(state, cmd.type === 'nextStage' ? 1 : -1, q);
      const stages = stagesFor(q);
      const i = stages.indexOf(state.stage);
      const j = i + (cmd.type === 'nextStage' ? 1 : -1);
      if (i === -1 || j < 0 || j >= stages.length) return state;
      return setStage(state, stages[j], q);
    }
    case 'setHighlights': {
      const on = !!cmd.on;
      return on === state.highlights ? state : { ...state, highlights: on };
    }
    case 'toggleHighlights':
      return { ...state, highlights: !state.highlights };
    case 'showImage':
    case 'hideImage':
    case 'toggleImage': {
      // With the grid on, the picture shows through the uncovered tiles instead.
      if (!q || q.type !== 'image' || state.grid) return state;
      const on = cmd.type === 'showImage' ? true : cmd.type === 'hideImage' ? false : !state.imageShown;
      if (on === state.imageShown) return state;
      const next = { ...state, imageShown: on };
      // Showing the image while on standby brings the question up.
      if (on && state.stage === 'standby') next.stage = 'question';
      return next;
    }
    case 'replayClip': {
      if (!Clip.playable(q)) return state;
      const next = { ...state, video: bumpVideo(state, { mode: 'question', playing: true, position: null }) };
      if (state.stage === 'standby') next.stage = 'question';
      // From the reveal clip: back to the question, or to the answer if its text was shown.
      if (state.stage === 'full') { next.stage = state.answerText ? 'answer' : 'question'; next.answerText = false; }
      return next;
    }
    case 'playPause': {
      if (!Clip.playable(q) || state.stage === 'standby') return state;
      return { ...state, video: bumpVideo(state, { playing: !state.video.playing }) };
    }
    case 'markDone': {
      // Marks a question done (default: the selected one). Done with the selected question:
      // the TV goes to standby and nothing is selected, ready for the next question.
      const id = typeof cmd.id === 'string' ? cmd.id : state.questionId;
      if (!id || !questions.get(id)) return state;
      const list = doneList(state);
      let next = list.includes(id) ? state : { ...state, done: { ...state.done, [doneKey(state)]: [...list, id] } };
      if (state.questionId === id) next = clearSelection(next);
      return next;
    }
    case 'undoDone': {
      const list = doneList(state);
      if (!list.includes(cmd.id)) return state;
      return { ...state, done: { ...state.done, [doneKey(state)]: list.filter((x) => x !== cmd.id) } };
    }
    case 'clearDone': {
      if (!doneList(state).length) return state;
      const done = { ...state.done };
      delete done[doneKey(state)];
      return { ...state, done };
    }
    case 'playSegment':
    case 'nextSegment': {
      // Question segments, one by one: segment 0 is the question clip, then extraClips.
      if (!Clip.playable(q)) return state;
      const cur = state.video.segment || 0;
      const idx = cmd.type === 'nextSegment' ? cur + 1 : cmd.index;
      if (!Number.isInteger(idx) || idx < 0 || idx >= Clip.segments(q)) return state;
      let next = state;
      if (state.stage === 'standby') next = setStage(state, 'question', q);
      else if (state.stage === 'full') next = { ...state, stage: state.answerText ? 'answer' : 'question', answerText: false };
      return { ...next, video: bumpVideo(next, { mode: 'question', segment: idx, playing: true, position: null }) };
    }
    case 'playFull': {
      // Plays the reveal clip; it reveals the answer without the answer text.
      if (!Clip.playable(q) || state.stage === 'standby') return state;
      if (state.stage !== 'full') return setStage(state, 'full', q);
      return { ...state, video: bumpVideo(state, { mode: 'full', playing: true, position: null }) };
    }
    case 'answerText': {
      // Shows or hides the answer text. During the reveal clip it is shown under the clip;
      // otherwise showing it goes to the answer stage and hiding it back to the question.
      if (!q) return state;
      const shown = state.stage === 'answer' || (state.stage === 'full' && state.answerText);
      const on = typeof cmd.on === 'boolean' ? cmd.on : !shown;
      if (on === shown) return state;
      if (state.stage === 'full') return { ...state, answerText: on };
      return setStage(state, on ? 'answer' : 'question', q);
    }
    case 'gridMode': {
      // Image questions: play the picture as a grid reveal. Only before the picture is on the
      // TV (switching on), and only while no tile is open (switching off).
      if (!q || q.type !== 'image' || state.stage === 'answer') return state;
      const on = typeof cmd.on === 'boolean' ? cmd.on : !state.grid;
      if (on === !!state.grid) return state;
      if (on) {
        if (state.imageShown) return state;
        const size = Grid.clampSize(cmd.cols, cmd.rows) || Grid.DEFAULT;
        return { ...state, grid: { cols: size[0], rows: size[1], reveals: [] } };
      }
      return state.grid.reveals.length ? state : { ...state, grid: null };
    }
    case 'gridReveal':
    case 'gridSize':
    case 'gridUndo':
    case 'gridCoverAll':
      return applyGridCommand(state, cmd, q);
    case 'cluesNext':
    case 'cluesHide':
    case 'cluesAll':
    case 'cluesShow':
      return applyCluesCommand(state, cmd, q);
    default:
      return state;
  }
}

function applyGridCommand(state, cmd, q) {
  if (!Grid.on(q, state)) return state;
  const g = state.grid || Grid.initial(q);
  switch (cmd.type) {
    case 'gridReveal': {
      // Tiles stay frozen while a team is answering, and the answer shows everything anyway.
      if (state.buzzer.winner || state.stage === 'answer') return state;
      const i = cmd.index;
      if (!Number.isInteger(i) || i < 0 || i >= g.cols * g.rows) return state;
      const rect = Grid.cellRect(g.cols, g.rows, i);
      if (Grid.covered(rect, g.reveals)) return state;
      // Uncovering a tile while on standby brings the question up.
      const base = state.stage === 'standby' ? setStage(state, 'question', q) : state;
      return { ...base, grid: { ...g, reveals: [...g.reveals, rect] } };
    }
    case 'gridSize': {
      const size = Grid.clampSize(cmd.cols, cmd.rows);
      if (!size || (size[0] === g.cols && size[1] === g.rows)) return state;
      return { ...state, grid: { ...g, cols: size[0], rows: size[1] } };
    }
    case 'gridUndo':
      return g.reveals.length ? { ...state, grid: { ...g, reveals: g.reveals.slice(0, -1) } } : state;
    case 'gridCoverAll':
      return g.reveals.length ? { ...state, grid: { ...g, reveals: [] } } : state;
    default:
      return state;
  }
}

function applyCluesCommand(state, cmd, q) {
  if (!q || q.type !== 'clues') return state;
  const n = Clues.count(q);
  const cur = Clues.clampShown(q, state.cluesShown);
  let want;
  if (cmd.type === 'cluesNext') want = cur + 1;
  else if (cmd.type === 'cluesHide') want = cur - 1;
  else if (cmd.type === 'cluesAll') want = n;
  else want = cmd.count;
  want = Clues.clampShown(q, want);
  if (want === cur) return state;
  // Pictures stay as they are while a team is answering, and the answer shows them all anyway.
  if (state.buzzer.winner || state.stage === 'answer') return state;
  // Showing a picture while the TV is on standby brings the question up.
  const base = want > cur && state.stage === 'standby' ? setStage(state, 'question', q) : state;
  return { ...base, cluesShown: want };
}

function sanitizeGrid(raw, q) {
  // Grid questions always have a grid; image questions only when the host switched it on.
  const isImage = !!q && q.type === 'image';
  if (!q || (q.type !== 'grid' && !isImage)) return null;
  if (isImage && (!raw || typeof raw !== 'object')) return null;
  const g = Grid.initial(q);
  if (!raw || typeof raw !== 'object') return g;
  const size = Grid.clampSize(raw.cols, raw.rows);
  if (size) { g.cols = size[0]; g.rows = size[1]; }
  if (Array.isArray(raw.reveals)) {
    g.reveals = raw.reveals.filter(Grid.validRect).slice(0, 400)
      .map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
  }
  return g;
}

/**
 * Applies a playback report from the display. Reports for another question or an older
 * command are ignored. Ending/pausing on the display clears `playing` WITHOUT a new
 * cmdSeq (it's a report, not a command).
 */
function applyPlayback(state, report, from, questions) {
  if (!report || typeof report !== 'object') return state;
  if (report.questionId !== state.questionId) return state;
  // Only the page that plays the current clip (TV or host laptop) may report on it.
  if (from && questions) {
    const q = questions.get(state.questionId);
    const where = Clip.playsOn(q, report.mode === 'full' ? 'full' : 'question');
    if (where && where !== from) return state;
  }
  const status = PLAYBACK_STATUSES.includes(report.status) ? report.status : 'idle';
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const playback = {
    status,
    time: num(report.time) || 0,
    duration: num(report.duration),
    error: typeof report.error === 'string' ? report.error.slice(0, 300) : null,
    questionId: state.questionId,
    mode: report.mode === 'full' || report.mode === 'question' ? report.mode : null,
  };
  const next = { ...state, playback };
  if (report.cmdSeq === state.video.cmdSeq) {
    const video = { ...state.video, position: playback.time };
    if (status === 'ended' || status === 'paused' || status === 'error') video.playing = false;
    next.video = video;
  }
  return next;
}

/** Repairs a loaded state object so a corrupt or old file can't break anything. */
function sanitizeState(raw, questions) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const s = { ...base };
  if (typeof raw.activeSet === 'string') s.activeSet = raw.activeSet;
  if (typeof raw.questionId === 'string' && questions.get(raw.questionId)) s.questionId = raw.questionId;
  const q = s.questionId ? questions.get(s.questionId) : null;
  if (stagesFor(q).includes(raw.stage)) s.stage = raw.stage;
  s.highlights = raw.highlights === true;
  s.imageShown = raw.imageShown === true && !!q && q.type === 'image' && !(raw.grid && typeof raw.grid === 'object');
  s.answerText = raw.answerText === true && s.stage === 'full';
  if (raw.done && typeof raw.done === 'object' && !Array.isArray(raw.done)) {
    for (const [set, ids] of Object.entries(raw.done)) {
      if (Array.isArray(ids)) s.done[set] = [...new Set(ids.filter((x) => typeof x === 'string'))];
    }
  }
  const v = raw.video && typeof raw.video === 'object' ? raw.video : {};
  s.video = {
    mode: v.mode === 'full' ? 'full' : 'question',
    // After a restart nothing is playing; the display restores the paused frame.
    playing: false,
    cmdSeq: Number.isInteger(v.cmdSeq) && v.cmdSeq >= 0 ? v.cmdSeq : 0,
    position: typeof v.position === 'number' && Number.isFinite(v.position) ? v.position : null,
    segment: Number.isInteger(v.segment) && v.segment > 0 && v.segment < Clip.segments(q) ? v.segment : 0,
  };
  s.playback = idlePlayback(s.questionId);
  s.grid = sanitizeGrid(raw.grid, q);
  s.cluesShown = q && q.type === 'clues' ? Clues.clampShown(q, raw.cluesShown) : 0;
  Object.assign(s, sanitizeTeams(raw));
  return s;
}

class StateStore extends EventEmitter {
  constructor({ file, questions, log = console, saveDelayMs = 150 }) {
    super();
    this.file = file;
    this.questions = questions;
    this.log = log;
    this.saveDelayMs = saveDelayMs;
    this.state = defaultState();
    this._timer = null;
  }

  load() {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') this.log.warn(`Ignoring unreadable state file (${err.message}); starting fresh`);
    }
    this.state = sanitizeState(raw, this.questions);
    return this.state;
  }

  get() {
    return this.state;
  }

  _set(next) {
    if (next === this.state) return false;
    this.state = { ...next, updatedAt: Date.now() };
    this._scheduleSave();
    this.emit('change', this.state);
    return true;
  }

  /** A different question set was loaded: clear the selection, keep teams and scores. */
  useSet(name) {
    return this._set({ ...clearSelection(this.state), activeSet: name });
  }

  dispatch(cmd) {
    // The server's clock, not the sender's: the answer timer starts at the first buzz.
    return this._set(applyCommand(this.state, { ...cmd, now: Date.now() }, this.questions));
  }

  reportPlayback(report, from) {
    return this._set(applyPlayback(this.state, report, from, this.questions));
  }

  setDisplays(count) {
    if (count === this.state.displays) return false;
    this.state = { ...this.state, displays: count };
    this.emit('change', this.state);
    return true;
  }

  /** Called when questions.json changes: drop a selection that no longer exists. */
  revalidate() {
    const s = this.state;
    if (s.questionId && !this.questions.get(s.questionId)) return this._set(clearSelection(s));
    // Question may have changed type; keep stage and grid valid.
    const q = s.questionId ? this.questions.get(s.questionId) : null;
    let next = s;
    if (!stagesFor(q).includes(next.stage)) next = { ...next, stage: 'standby' };
    const wantGrid = !!q && (q.type === 'grid' || (q.type === 'image' && !!next.grid));
    if (wantGrid !== !!next.grid) next = { ...next, grid: sanitizeGrid(next.grid, q) };
    const shown = q && q.type === 'clues' ? Clues.clampShown(q, next.cluesShown) : 0;
    if (shown !== next.cluesShown) next = { ...next, cluesShown: shown };
    return next === s ? false : this._set(next);
  }

  _scheduleSave() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), this.saveDelayMs);
  }

  /** Writes the state file now (atomic: write temp file, then rename over). */
  flush() {
    clearTimeout(this._timer);
    this._timer = null;
    const { displays, playback, ...persisted } = this.state;
    const data = JSON.stringify(persisted, null, 2) + '\n';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, data);
      try {
        fs.renameSync(tmp, this.file);
      } catch (err) {
        // Windows can refuse the rename if another process (e.g. antivirus) has the file open.
        fs.writeFileSync(this.file, data);
        fs.rmSync(tmp, { force: true });
      }
    } catch (err) {
      this.log.warn(`Could not save state: ${err.message}`);
    }
  }
}

module.exports = {
  STAGES,
  defaultState,
  stagesFor,
  applyCommand,
  applyPlayback,
  sanitizeState,
  StateStore,
};
