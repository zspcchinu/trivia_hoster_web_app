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

  /** Range for a question: questionClip in "question" mode, revealClip (or whole video) in "full" mode. */
  function rangeFor(question, mode, duration) {
    var clip = question ? (mode === 'full' ? question.revealClip : question.questionClip) : null;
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

  return { rangeFor: rangeFor, shouldStop: shouldStop, isAtEnd: isAtEnd, resumeTime: resumeTime, STOP_EPS: STOP_EPS };
});
