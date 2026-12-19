'use strict';

const Grid = require('../public/shared/grid.js');
const Clues = require('../public/shared/clues.js');

// Teams, scores and the buzzer round. Pure functions over the game state, used by
// state.js. Controller pairing is NOT here: gamepads are read by the /control page,
// which sends { type: 'buzz', teamId } like any other command.

const TEAM_COLORS = [
  '#e53935', '#1e88e5', '#43a047', '#fdd835', '#8e24aa',
  '#fb8c00', '#00acc1', '#d81b60', '#7cb342', '#5e35b1',
];
const MAX_TEAMS = 32;
// Points for a correct answer when the question sets none (same value in public/control/control.js).
const DEFAULT_POINTS = 5;
const MAX_NAME = 40;

/** Points for a correct answer right now (grid questions lose value as tiles open). */
function questionPoints(q, state) {
  if (q && q.type === 'grid') return Grid.value(q, state.grid ? state.grid.reveals.length : 0);
  if (q && q.type === 'clues') return Clues.value(q, state.cluesShown, DEFAULT_POINTS);
  return q && q.points != null ? q.points : DEFAULT_POINTS;
}

/** Points taken off for a wrong answer when the host doesn't change it (default 0). */
function questionPenalty(q) {
  return q && typeof q.penalty === 'number' ? q.penalty : 0;
}

/** Points the host typed on /control for this judgement, or null to use the question's. */
function hostPoints(v) {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6 ? v : null;
}

function defaultBuzzer() {
  return {
    open: false,      // accepting buzzes
    winner: null,     // teamId that buzzed first
    order: [],        // [{ teamId, at }] everyone who buzzed this round, in order
    lockedOut: [],    // teams that answered wrong on this question
    result: null,     // { teamId, kind: 'correct'|'wrong', points, seq } for the TV to flash
    resultSeq: 0,
    timer: null,      // { seconds, startedAt (server ms) }: time the first team has to answer
  };
}

const DEFAULT_ANSWER_SECONDS = 5;
const MAX_ANSWER_SECONDS = 600;
/** Answer time in whole seconds (0 = no timer), or null if unusable. */
function answerSeconds(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null;
  return Math.min(MAX_ANSWER_SECONDS, Math.round(n));
}

function cleanName(name) {
  return typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '';
}

function findTeam(state, id) {
  return state.teams.find((t) => t.id === id) || null;
}

function nextColor(teams) {
  const used = new Set(teams.map((t) => t.color));
  return TEAM_COLORS.find((c) => !used.has(c)) || TEAM_COLORS[teams.length % TEAM_COLORS.length];
}

/** Drops references to removed teams from the buzzer. */
function pruneBuzzer(buzzer, teamIds) {
  const ok = (id) => teamIds.has(id);
  return {
    ...buzzer,
    winner: ok(buzzer.winner) ? buzzer.winner : null,
    timer: ok(buzzer.winner) ? buzzer.timer || null : null,
    order: buzzer.order.filter((o) => ok(o.teamId)),
    lockedOut: buzzer.lockedOut.filter(ok),
    result: buzzer.result && ok(buzzer.result.teamId) ? buzzer.result : null,
  };
}

/** Fresh buzzer round for a question that just appeared on screen. */
function startRound(state) {
  return {
    ...defaultBuzzer(),
    resultSeq: state.buzzer.resultSeq,
    open: state.settings.autoOpenBuzzers && state.teams.length > 0,
  };
}

function closeRound(state) {
  return state.buzzer.open ? { ...state.buzzer, open: false } : state.buzzer;
}

/**
 * Applies a team/buzzer command. Returns undefined if the command type isn't one of
 * these, the same state object if nothing changed, or a new state.
 *   q: the current question (or null)
 *   pauseVideo(state): returns state with the video paused (provided by state.js)
 */
function applyTeamCommand(state, cmd, q, pauseVideo) {
  const b = state.buzzer;
  switch (cmd.type) {
    case 'addTeam': {
      if (state.teams.length >= MAX_TEAMS) return state;
      const seq = state.teamSeq + 1;
      const team = {
        id: 'team' + seq,
        name: cleanName(cmd.name) || 'Team ' + (state.teams.length + 1),
        color: nextColor(state.teams),
        score: 0,
      };
      return { ...state, teamSeq: seq, teams: [...state.teams, team] };
    }
    case 'renameTeam': {
      const name = cleanName(cmd.name);
      const t = findTeam(state, cmd.id);
      if (!t || !name || name === t.name) return state;
      return { ...state, teams: state.teams.map((x) => (x.id === t.id ? { ...x, name } : x)) };
    }
    case 'removeTeam': {
      if (!findTeam(state, cmd.id)) return state;
      const teams = state.teams.filter((t) => t.id !== cmd.id);
      return { ...state, teams, buzzer: pruneBuzzer(b, new Set(teams.map((t) => t.id))) };
    }
    case 'adjustScore': {
      const t = findTeam(state, cmd.id);
      const delta = Number(cmd.delta);
      if (!t || !Number.isFinite(delta) || delta === 0) return state;
      return { ...state, teams: state.teams.map((x) => (x.id === t.id ? { ...x, score: round(x.score + delta) } : x)) };
    }
    case 'resetScores': {
      if (state.teams.every((t) => t.score === 0)) return state;
      return { ...state, teams: state.teams.map((t) => ({ ...t, score: 0 })) };
    }
    case 'setAutoOpenBuzzers': {
      const on = !!cmd.on;
      return on === state.settings.autoOpenBuzzers ? state : { ...state, settings: { ...state.settings, autoOpenBuzzers: on } };
    }
    case 'setAnswerSeconds': {
      const s = answerSeconds(cmd.seconds);
      if (s === null || s === state.settings.answerSeconds) return state;
      return { ...state, settings: { ...state.settings, answerSeconds: s } };
    }
    case 'buzzerOpen':
    case 'buzzerClose':
    case 'buzzerToggle': {
      const open = cmd.type === 'buzzerOpen' ? true : cmd.type === 'buzzerClose' ? false : !b.open;
      if (open === b.open) return state;
      if (open && (!q || !state.teams.length)) return state;
      // Re-opening starts a new attempt: clear the previous winner but keep lockouts.
      return { ...state, buzzer: open ? { ...b, open: true, winner: null, order: [], timer: null } : { ...b, open: false } };
    }
    case 'buzzerReset': {
      if (!b.winner && !b.order.length && !b.lockedOut.length && !b.result) return state;
      return { ...state, buzzer: { ...defaultBuzzer(), open: b.open, resultSeq: b.resultSeq } };
    }
    case 'buzz': {
      const t = findTeam(state, cmd.teamId);
      // Ignored while the TV shows standby: nobody can see a question to buzz on.
      if (!t || !b.open || !q || state.stage === 'standby') return state;
      if (b.lockedOut.includes(t.id) || b.order.some((o) => o.teamId === t.id)) return state;
      const at = Number.isFinite(cmd.at) ? cmd.at : null;
      const order = [...b.order, { teamId: t.id, at }];
      if (b.winner) return { ...state, buzzer: { ...b, order } };
      // First buzz: this team answers, and their answer time starts. Stop the video so the
      // room can hear them.
      const secs = state.settings.answerSeconds;
      const timer = secs > 0 ? { seconds: secs, startedAt: Number.isFinite(cmd.now) ? cmd.now : Date.now() } : null;
      return pauseVideo({ ...state, buzzer: { ...b, order, winner: t.id, result: null, timer } });
    }
    case 'judge': {
      const winner = findTeam(state, b.winner);
      if (!winner || (cmd.result !== 'correct' && cmd.result !== 'wrong')) return state;
      const resultSeq = b.resultSeq + 1;
      if (cmd.result === 'correct') {
        const typed = hostPoints(cmd.points);
        const points = typed !== null ? round(typed) : questionPoints(q, state);
        return {
          ...state,
          teams: state.teams.map((x) => (x.id === winner.id ? { ...x, score: round(x.score + points) } : x)),
          // winner is cleared so the same answer can't be scored twice; result says who got it.
          buzzer: { ...b, open: false, winner: null, timer: null, result: { teamId: winner.id, kind: 'correct', points, seq: resultSeq }, resultSeq },
        };
      }
      // Wrong: take off the penalty (cmd.points: points lost), lock this team out and let
      // the others buzz again.
      const typedPenalty = hostPoints(cmd.points);
      const penalty = typedPenalty !== null ? round(typedPenalty) : questionPenalty(q);
      const lockedOut = [...b.lockedOut, winner.id];
      const anyoneLeft = state.teams.some((t) => !lockedOut.includes(t.id));
      return {
        ...state,
        teams: penalty ? state.teams.map((x) => (x.id === winner.id ? { ...x, score: round(x.score - penalty) } : x)) : state.teams,
        buzzer: {
          ...b,
          open: anyoneLeft,
          winner: null,
          timer: null,
          order: [],
          lockedOut,
          result: { teamId: winner.id, kind: 'wrong', points: penalty ? -penalty : 0, seq: resultSeq },
          resultSeq,
        },
      };
    }
    default:
      return undefined;
  }
}

function round(n) {
  return Math.round(n * 1000) / 1000;
}

/** Repairs teams/buzzer/settings loaded from the state file. */
function sanitizeTeams(raw) {
  const teams = [];
  const ids = new Set();
  if (Array.isArray(raw.teams)) {
    for (const t of raw.teams) {
      if (!t || typeof t.id !== 'string' || ids.has(t.id) || teams.length >= MAX_TEAMS) continue;
      ids.add(t.id);
      teams.push({
        id: t.id,
        name: cleanName(t.name) || 'Team ' + (teams.length + 1),
        color: typeof t.color === 'string' && /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : nextColor(teams),
        score: typeof t.score === 'number' && Number.isFinite(t.score) ? t.score : 0,
      });
    }
  }
  const maxSeq = teams.reduce((m, t) => Math.max(m, Number(t.id.replace(/^team/, '')) || 0), 0);
  const teamSeq = Number.isInteger(raw.teamSeq) && raw.teamSeq >= maxSeq ? raw.teamSeq : maxSeq;
  const rb = raw.buzzer && typeof raw.buzzer === 'object' ? raw.buzzer : {};
  const buzzer = pruneBuzzer({
    ...defaultBuzzer(),
    open: rb.open === true && teams.length > 0,
    winner: typeof rb.winner === 'string' ? rb.winner : null,
    order: Array.isArray(rb.order) ? rb.order.filter((o) => o && typeof o.teamId === 'string')
      .map((o) => ({ teamId: o.teamId, at: Number.isFinite(o.at) ? o.at : null })) : [],
    lockedOut: Array.isArray(rb.lockedOut) ? rb.lockedOut.filter((x) => typeof x === 'string') : [],
    result: null, // don't replay an old correct/wrong flash after a restart
    resultSeq: Number.isInteger(rb.resultSeq) && rb.resultSeq >= 0 ? rb.resultSeq : 0,
    timer: rb.timer && Number.isFinite(rb.timer.startedAt) && answerSeconds(rb.timer.seconds) > 0
      ? { seconds: answerSeconds(rb.timer.seconds), startedAt: rb.timer.startedAt } : null,
  }, ids);
  if (!buzzer.winner) buzzer.timer = null;
  const rs = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  const secs = answerSeconds(rs.answerSeconds);
  const settings = { autoOpenBuzzers: rs.autoOpenBuzzers !== false, answerSeconds: secs === null ? DEFAULT_ANSWER_SECONDS : secs };
  return { teams, teamSeq, buzzer, settings };
}

module.exports = {
  questionPoints, questionPenalty, DEFAULT_ANSWER_SECONDS, answerSeconds, TEAM_COLORS, MAX_TEAMS, defaultBuzzer, applyTeamCommand, startRound, closeRound, sanitizeTeams };
