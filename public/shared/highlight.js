/* Highlight helper, shared by /display, /control and the Node tests.
 * render(text, phrases, on) -> safe HTML with <mark> around each phrase (case-insensitive). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Highlight = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; });
  }

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function render(text, phrases, on) {
    text = text == null ? '' : String(text);
    var list = on && Array.isArray(phrases)
      ? phrases.filter(function (p) { return typeof p === 'string' && p.trim(); })
        .map(function (p) { return p.trim(); })
      : [];
    if (!list.length) return escapeHtml(text);
    // Longest first so "New York City" wins over "New York".
    list.sort(function (a, b) { return b.length - a.length; });
    var re = new RegExp(list.map(escapeRe).join('|'), 'gi');
    var out = '';
    var last = 0;
    var m;
    while ((m = re.exec(text))) {
      out += escapeHtml(text.slice(last, m.index)) + '<mark>' + escapeHtml(m[0]) + '</mark>';
      last = m.index + m[0].length;
    }
    return out + escapeHtml(text.slice(last));
  }

  return { render: render, escapeHtml: escapeHtml };
});
