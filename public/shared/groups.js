/* Question lists grouped by type (text, image, audio, ...), used by /control and /editor.
 * Groups come in a fixed order; inside a group the questions keep their order in the file.
 *
 * Works in the browser (window.Groups) and in Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Groups = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TYPES = [
    { type: 'text', icon: '📝', name: 'Text' },
    { type: 'image', icon: '🖼️', name: 'Image' },
    { type: 'audio', icon: '🎵', name: 'Audio' },
    { type: 'video', icon: '🎬', name: 'Video' },
    { type: 'grid', icon: '🧩', name: 'Grid reveal' },
    { type: 'clues', icon: '🎴', name: 'Picture clues' }
  ];
  var ICON = {};
  var NAME = {};
  TYPES.forEach(function (t) { ICON[t.type] = t.icon; NAME[t.type] = t.name; });

  function rank(type) {
    for (var i = 0; i < TYPES.length; i++) if (TYPES[i].type === type) return i;
    return TYPES.length; // unknown types go last
  }

  /**
   * Splits questions into groups by type.
   * Returns [{ type, icon, name, items: [{ q, index }] }], only for types that have questions.
   */
  function group(questions) {
    var byType = {};
    var order = [];
    (questions || []).forEach(function (q, index) {
      var type = (q && q.type) || 'unknown';
      if (!byType[type]) { byType[type] = []; order.push(type); }
      byType[type].push({ q: q, index: index });
    });
    order.sort(function (a, b) { return rank(a) - rank(b) || order.indexOf(a) - order.indexOf(b); });
    return order.map(function (type) {
      return { type: type, icon: ICON[type] || '•', name: NAME[type] || type, items: byType[type] };
    });
  }

  /** The questions in the order the grouped list shows them. */
  function ordered(questions) {
    var out = [];
    group(questions).forEach(function (g) { g.items.forEach(function (it) { out.push(it.q); }); });
    return out;
  }

  /** Where a new question of this type goes in the file: after the last one of its type, so the
   * file stays roughly in list order. With none of that type yet, at the end. */
  function insertIndex(questions, type) {
    var at = -1;
    (questions || []).forEach(function (q, i) { if (q && q.type === type) at = i; });
    return at === -1 ? (questions || []).length : at + 1;
  }

  return { TYPES: TYPES, ICON: ICON, NAME: NAME, group: group, ordered: ordered, insertIndex: insertIndex };
});
