/* Grid-reveal questions: an image starts fully covered and the host uncovers tiles.
 * Shared by the server (rules, scoring), /display and /control (drawing) and the tests.
 *
 * Uncovered areas are stored as rectangles in image fractions ({ x, y, w, h } in 0..1),
 * not as tile numbers, so the host can change the grid size mid-question and everything
 * already uncovered stays uncovered. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Grid = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MIN = 1;
  var MAX = 10;
  var DEFAULT = [3, 3];
  var EPS = 1e-9;

  function int(n) { return typeof n === 'number' && isFinite(n) ? Math.round(n) : NaN; }

  /** [cols, rows] from a size, clamped to 1..10 each (1x1 is bumped to 2x2), or null if unusable. */
  function clampSize(cols, rows) {
    var c = int(cols), r = int(rows);
    if (isNaN(c) || isNaN(r)) return null;
    c = Math.min(MAX, Math.max(MIN, c));
    r = Math.min(MAX, Math.max(MIN, r));
    if (c === 1 && r === 1) { c = 2; r = 2; }
    return [c, r];
  }

  /** Parses a questions.json "grid" value: 4, [4, 3], "4x3". Returns [cols, rows] or null. */
  function parseSize(v) {
    if (typeof v === 'number') return clampSize(v, v);
    if (Array.isArray(v) && v.length === 2) return clampSize(v[0], v[1]);
    if (typeof v === 'string') {
      var m = /^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/i.exec(v);
      if (m) return clampSize(Number(m[1]), Number(m[2]));
      if (/^\s*\d+\s*$/.test(v)) return clampSize(Number(v), Number(v));
    }
    return null;
  }

  /** Rectangle of tile `index` (row by row, from 0) in a cols x rows grid. */
  function cellRect(cols, rows, index) {
    var c = index % cols, r = Math.floor(index / cols);
    return { x: c / cols, y: r / rows, w: 1 / cols, h: 1 / rows };
  }

  function validRect(r) {
    return !!r && [r.x, r.y, r.w, r.h].every(function (n) { return typeof n === 'number' && isFinite(n); }) &&
      r.x >= -EPS && r.y >= -EPS && r.w > 0 && r.h > 0 && r.x + r.w <= 1 + 1e-6 && r.y + r.h <= 1 + 1e-6;
  }

  /** True if `cell` is completely covered by the union of `rects` (all in fractions). */
  function covered(cell, rects) {
    var xs = [cell.x, cell.x + cell.w], ys = [cell.y, cell.y + cell.h];
    var hits = rects.filter(function (r) {
      return r.x < cell.x + cell.w - EPS && r.x + r.w > cell.x + EPS &&
        r.y < cell.y + cell.h - EPS && r.y + r.h > cell.y + EPS;
    });
    if (!hits.length) return false;
    hits.forEach(function (r) {
      [r.x, r.x + r.w].forEach(function (x) { if (x > cell.x && x < cell.x + cell.w) xs.push(x); });
      [r.y, r.y + r.h].forEach(function (y) { if (y > cell.y && y < cell.y + cell.h) ys.push(y); });
    });
    xs.sort(function (a, b) { return a - b; });
    ys.sort(function (a, b) { return a - b; });
    // Every sub-rectangle between neighbouring edges must be inside some reveal.
    for (var i = 0; i < xs.length - 1; i++) {
      if (xs[i + 1] - xs[i] < EPS) continue;
      var mx = (xs[i] + xs[i + 1]) / 2;
      for (var j = 0; j < ys.length - 1; j++) {
        if (ys[j + 1] - ys[j] < EPS) continue;
        var my = (ys[j] + ys[j + 1]) / 2;
        var inside = hits.some(function (r) { return mx > r.x && mx < r.x + r.w && my > r.y && my < r.y + r.h; });
        if (!inside) return false;
      }
    }
    return true;
  }

  /** Tile indexes of the current grid that are fully uncovered. */
  function openCells(g) {
    var out = [];
    for (var i = 0; i < g.cols * g.rows; i++) if (covered(cellRect(g.cols, g.rows, i), g.reveals)) out.push(i);
    return out;
  }

  /** Points the question is worth with `revealCount` tiles uncovered. The first tile is free. */
  function value(q, revealCount) {
    var max = q && typeof q.points === 'number' ? q.points : 9;
    var min = q && typeof q.minPoints === 'number' ? q.minPoints : Math.min(1, max);
    var step = q && typeof q.pointsPerTile === 'number' ? q.pointsPerTile : 1;
    var n = Math.max(0, (revealCount || 0) - 1);
    var v = Math.max(min, max - step * n);
    return Math.round(v * 100) / 100;
  }

  /** True when the question is played as a grid reveal right now: grid questions always,
   * image questions when the host switched the grid on (state.grid is set). */
  function on(q, state) {
    return !!q && (q.type === 'grid' || (q.type === 'image' && !!(state && state.grid)));
  }

  /** A new grid state for a question: its starting size, nothing uncovered. */
  function initial(q) {
    var size = (q && q.grid) || DEFAULT;
    return { cols: size[0], rows: size[1], reveals: [] };
  }

  // ------------------------------------------------------------------ drawing (browser)

  /**
   * Draws the image with covers on a canvas sized to its box.
   *   opts: { image, cols, rows, reveals, cover: 0..1 opacity of the covers (1 on the TV,
   *           lower on /control so the host can see the picture), numbers, fade: { rect: alpha } }
   * Returns the drawn image box { x, y, w, h } in CSS pixels (for hit testing), or null.
   */
  function draw(canvas, opts) {
    var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    var cssW = canvas.clientWidth, cssH = canvas.clientHeight;
    if (!cssW || !cssH) return null;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    var img = opts.image;
    var iw = img && img.naturalWidth, ih = img && img.naturalHeight;
    if (!iw || !ih) { iw = 16; ih = 9; img = null; }
    var s = Math.min(cssW / iw, cssH / ih);
    var box = { w: iw * s, h: ih * s };
    box.x = (cssW - box.w) / 2;
    box.y = (cssH - box.h) / 2;
    if (img) ctx.drawImage(img, box.x, box.y, box.w, box.h);

    var cover = opts.cover == null ? 1 : opts.cover;
    if (cover > 0) {
      // Covers go on a separate layer so reveals can be cut out of it.
      var layer = coverLayer(canvas);
      var lc = layer.getContext('2d');
      lc.setTransform(dpr, 0, 0, dpr, 0, 0);
      lc.clearRect(0, 0, cssW, cssH);
      lc.fillStyle = opts.coverColor || '#1c2430';
      lc.fillRect(box.x, box.y, box.w, box.h);
      var cols = opts.cols, rows = opts.rows;
      var line = Math.max(1, Math.min(box.w, box.h) * 0.006);
      lc.strokeStyle = opts.lineColor || '#06080b';
      lc.lineWidth = line;
      lc.beginPath();
      for (var c = 1; c < cols; c++) { var x = box.x + (box.w * c) / cols; lc.moveTo(x, box.y); lc.lineTo(x, box.y + box.h); }
      for (var r = 1; r < rows; r++) { var y = box.y + (box.h * r) / rows; lc.moveTo(box.x, y); lc.lineTo(box.x + box.w, y); }
      lc.stroke();
      if (opts.numbers !== false) {
        var cw = box.w / cols, ch = box.h / rows;
        lc.fillStyle = opts.numberColor || '#4d5d74';
        lc.font = '800 ' + Math.round(Math.min(cw, ch) * 0.38) + 'px system-ui, "Segoe UI", sans-serif';
        lc.textAlign = 'center';
        lc.textBaseline = 'middle';
        for (var i = 0; i < cols * rows; i++) {
          var cr = cellRect(cols, rows, i);
          if (covered(cr, opts.reveals)) continue;
          lc.fillText(String(i + 1), box.x + (cr.x + cr.w / 2) * box.w, box.y + (cr.y + cr.h / 2) * box.h);
        }
      }
      // Cut out what has been uncovered (slightly oversized so no hairlines remain).
      (opts.reveals || []).forEach(function (rv) {
        var a = opts.fade ? opts.fade(rv) : 0;
        var rx = box.x + rv.x * box.w - 0.5, ry = box.y + rv.y * box.h - 0.5;
        var rw = rv.w * box.w + 1, rh = rv.h * box.h + 1;
        lc.clearRect(rx, ry, rw, rh);
        if (a > 0) { // fading out: put a partly transparent cover back
          lc.globalAlpha = a;
          lc.fillStyle = opts.coverColor || '#1c2430';
          lc.fillRect(rx, ry, rw, rh);
          lc.globalAlpha = 1;
        }
      });
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = cover;
      ctx.drawImage(layer, 0, 0);
      ctx.restore();
    }
    return box;
  }

  function coverLayer(canvas) {
    var layer = canvas._gridLayer;
    if (!layer) layer = canvas._gridLayer = document.createElement('canvas');
    if (layer.width !== canvas.width || layer.height !== canvas.height) {
      layer.width = canvas.width;
      layer.height = canvas.height;
    }
    return layer;
  }

  /** Tile index under a point (CSS pixels relative to the canvas), or -1. */
  function hitTest(box, cols, rows, px, py) {
    if (!box) return -1;
    var fx = (px - box.x) / box.w, fy = (py - box.y) / box.h;
    if (fx < 0 || fy < 0 || fx >= 1 || fy >= 1) return -1;
    return Math.floor(fy * rows) * cols + Math.floor(fx * cols);
  }

  return {
    MIN: MIN, MAX: MAX, DEFAULT: DEFAULT,
    clampSize: clampSize, parseSize: parseSize, cellRect: cellRect, validRect: validRect,
    covered: covered, openCells: openCells, value: value, initial: initial, on: on,
    draw: draw, hitTest: hitTest,
  };
});
