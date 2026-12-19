/* Answer timer: the time the first team to buzz has to answer. The server starts it
 * (buzzer.timer = { seconds, startedAt } in server time) and sends its clock with every
 * state (serverNow), so each page counts down the same way even if its own clock is off.
 *
 * Works in the browser (window.AnswerTimer) and in Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AnswerTimer = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Milliseconds left at server time `serverNow` (negative once it ran out), or null with no timer. */
  function remainingAt(timer, serverNow) {
    if (!timer || !isFinite(timer.startedAt) || !isFinite(timer.seconds)) return null;
    return timer.startedAt + timer.seconds * 1000 - serverNow;
  }

  /** Text to show: whole seconds left, rounded up ("5" … "1"), then "0". */
  function label(ms) {
    return ms == null ? '' : String(Math.max(0, Math.ceil(ms / 1000)));
  }

  /** Share of the time left, 1 → 0. */
  function fraction(timer, ms) {
    if (!timer || ms == null || !(timer.seconds > 0)) return 0;
    return Math.max(0, Math.min(1, ms / (timer.seconds * 1000)));
  }

  // Browser side: offset between this page's clock and the server's.
  var offset = 0;
  /** Call with every state snapshot. */
  function sync(state) {
    if (state && isFinite(state.serverNow)) offset = state.serverNow - Date.now();
  }
  /** Milliseconds left right now, by the server's clock. */
  function remaining(timer) {
    return remainingAt(timer, Date.now() + offset);
  }

  return { remainingAt: remainingAt, label: label, fraction: fraction, sync: sync, remaining: remaining };
});
