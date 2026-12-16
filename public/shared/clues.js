/* Picture clue questions: several pictures that together give the answer (a rebus).
 * The host shows them one by one (or all at once); the reveal shows every picture and
 * its caption.
 *
 * Works in the browser (window.Clues) and in Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Clues = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX = 12; // pictures per question

  function count(q) {
    return q && Array.isArray(q.clues) ? q.clues.length : 0;
  }

  /** Number of pictures on the TV, kept within 0..count. */
  function clampShown(q, n) {
    n = Math.floor(Number(n));
    if (!isFinite(n) || n < 0) return 0;
    return Math.min(n, count(q));
  }

  /**
   * Points the question is worth with `shown` pictures on the TV. A fixed value unless the
   * question sets pointsPerClue: then the first picture is free and each extra one costs
   * pointsPerClue, never below minPoints.
   */
  function value(q, shown, defaultPoints) {
    var max = q && typeof q.points === 'number' ? q.points : (defaultPoints != null ? defaultPoints : 5);
    var step = q && typeof q.pointsPerClue === 'number' ? q.pointsPerClue : 0;
    if (!step) return max;
    var min = q && typeof q.minPoints === 'number' ? q.minPoints : Math.min(1, max);
    var v = Math.max(min, max - step * Math.max(0, (shown || 0) - 1));
    return Math.round(v * 100) / 100;
  }

  return { MAX: MAX, count: count, clampShown: clampShown, value: value };
});
