/* Clip timing rules, shared by /display and the Node tests.
 * A "range" is { start, end } in seconds; end may be Infinity (= play to the end). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Clip = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Stop this close to the end (about two frames at 60 fps): rAF runs every ~16 ms,
  // so stopping slightly early avoids overshooting into the next frame.
  var STOP_EPS = 0.03;
  // Treat anything this close to the end as "at the end" (e.g. resume = restart).
  var END_EPS = 0.1;

  function finite(n) { return typeof n === 'number' && isFinite(n); }

  /** Question segments: 1 (the questionClip) plus any extraClips. */
  function segments(question) {
    return 1 + (question && Array.isArray(question.extraClips) ? question.extraClips.length : 0);
  }

  /** The clip of a question segment: 0 = questionClip, 1.. = extraClips. */
  function segmentClip(question, segment) {
    if (!question) return null;
    var i = Math.floor(Number(segment)) || 0;
    if (i > 0 && Array.isArray(question.extraClips) && question.extraClips[i - 1]) return question.extraClips[i - 1];
    return question.questionClip;
  }

  /** Range for a question: its segment (questionClip by default) in "question" mode, revealClip (or
   *  the whole video) in "full" mode. */
  function rangeFor(question, mode, duration, segment) {
    var clip = question ? (mode === 'full' ? question.revealClip : segmentClip(question, segment)) : null;
    var start = clip && finite(clip.start) ? Math.max(0, clip.start) : 0;
    var end = clip && finite(clip.end) ? clip.end : Infinity;
    if (finite(duration) && duration > 0) {
      start = Math.min(start, Math.max(0, duration - 0.05));
      end = Math.min(end, duration);
    }
    if (end <= start) end = finite(duration) ? duration : Infinity;
    return { start: start, end: end };
  }

  /** True when playback should be stopped to end the clip. */
  function shouldStop(time, range) {
    return !!range && finite(range.end) && time >= range.end - STOP_EPS;
  }

  function isAtEnd(time, range) {
    return !!range && finite(range.end) && time >= range.end - END_EPS;
  }

  /** Where to put the playhead when restoring a saved position (page refresh/reconnect). */
  function resumeTime(position, range) {
    if (!finite(position)) return range.start;
    var t = Math.max(range.start, position);
    if (finite(range.end)) t = Math.min(t, range.end);
    return t;
  }

  /** Video and audio questions play clips. */
  function playable(question) {
    return !!question && (question.type === 'video' || question.type === 'audio');
  }

  /**
   * Which page plays the clip: 'display' (the TV) or 'control' (the host's laptop).
   * Audio questions play on /control so nothing shows on the TV, except a reveal clip
   * the question wants shown on the TV (revealOnTv).
   */
  function playsOn(question, mode) {
    if (!playable(question)) return null;
    if (question.type === 'audio') return mode === 'full' && question.revealOnTv !== false ? 'display' : 'control';
    return 'display';
  }

  /** { kind: 'file', url } | { kind: 'youtube', id } | null when the media is missing.
   *  Where the clip for this mode comes from. The reveal ("full") uses the question's separate
   *  reveal video when it has one. */
  function sourceOf(question, mode) {
    if (!playable(question)) return null;
    var r = mode === 'full' ? question.reveal : null;
    if (r && r.kind === 'youtube' && r.id) return { kind: 'youtube', id: r.id };
    if (r && r.kind === 'file' && r.url) return { kind: 'file', url: r.url };
    return mainSource(question);
  }

  function mainSource(question) {
    if (!playable(question)) return null;
    if (question.source === 'youtube') return question.youtube ? { kind: 'youtube', id: question.youtube } : null;
    return question.media && question.media.url ? { kind: 'file', url: question.media.url } : null;
  }

  return {
    rangeFor: rangeFor, shouldStop: shouldStop, isAtEnd: isAtEnd, resumeTime: resumeTime, STOP_EPS: STOP_EPS,
    playable: playable, playsOn: playsOn, sourceOf: sourceOf, segments: segments, segmentClip: segmentClip,
  };
});
