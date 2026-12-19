/* /display: renders whatever the server's state says. No controls. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    body: document.body,
    meta: $('meta'),
    prompt: $('prompt'),
    promptText: $('prompt').querySelector('.fit'),
    answer: $('answer'),
    answerText: $('answer').querySelector('.fit'),
    videoWrap: $('video-wrap'),
    gridWrap: $('grid-wrap'),
    gridCanvas: $('grid-canvas'),
    imageLayer: $('image-layer'),
    image: $('image'),
    standby: $('standby'),
    unlock: $('unlock'),
    conn: $('conn'),
  };

  var questions = [];
  var byId = new Map();
  var state = null;
  var currentId = null; // question whose media is loaded
  var preloaded = new Map(); // url -> Image (keeps preloaded images in memory)

  // ---------------------------------------------------------------- render

  function render() {
    if (!state) return;
    var q = state.questionId ? byId.get(state.questionId) || null : null;
    var stage = q ? state.stage : 'standby';

    el.body.dataset.stage = stage;
    // An image question with the grid switched on looks like a grid question.
    el.body.dataset.type = q ? (Grid.on(q, state) ? 'grid' : q.type) : '';
    el.body.classList.toggle('revealed', stage === 'answer' || (stage === 'full' && !!state.answerText));
    // The TV plays this clip (video questions; audio questions only for an on-TV reveal).
    var tvClip = !!q && Clip.playsOn(q, state.video.mode) === 'display';
    el.body.classList.toggle('tv-clip', tvClip);
    el.videoWrap.hidden = !tvClip;
    // Audio played on the host's laptop: the TV shows a listening animation.
    var listening = !!q && q.type === 'audio' && !tvClip && stage !== 'standby';
    $('listen').hidden = !listening;
    $('listen').classList.toggle('playing', listening && !!state.video.playing);

    if ((q && q.id) !== currentId) loadQuestion(q);

    el.standby.classList.toggle('on', stage === 'standby');

    if (q) {
      var pts = q.type === 'grid' ? Grid.value(q, state.grid ? state.grid.reveals.length : 0)
        : q.type === 'clues' && q.pointsPerClue ? Clues.value(q, Math.max(1, state.cluesShown)) : q.points;
      var meta = [q.category, pts != null ? pts + (pts === 1 ? ' point' : ' points') : null]
        .filter(Boolean).join('  ·  ');
      el.meta.textContent = meta;
      el.promptText.innerHTML = Highlight.render(q.prompt, q.highlights, state.highlights);
      el.answerText.innerHTML = Highlight.render(q.answer, q.highlights, state.highlights);
    } else {
      el.meta.textContent = '';
      el.promptText.textContent = '';
      el.answerText.textContent = '';
    }

    var showImage = !!(q && q.type === 'image' && state.imageShown && stage !== 'standby' && q.media && q.media.url);
    el.imageLayer.classList.toggle('on', showImage);

    if (window.DisplayVideo) window.DisplayVideo.update(q, state);
    renderGrid(q, stage);
    renderClues(q, stage);
    renderBuzzer(stage);

    fitAll();
  }

  /** Called when the selected question changes: preload its media right away. */
  function loadQuestion(q) {
    currentId = q ? q.id : null;
    if (q && q.type === 'image' && q.media && q.media.url) {
      if (el.image.getAttribute('src') !== q.media.url) {
        el.image.src = q.media.url; // decodes now, while the TV still shows standby
        if (el.image.decode) el.image.decode().catch(function () {});
      }
    } else {
      el.image.removeAttribute('src');
    }
    // Image questions load it too: the host may switch the grid on.
    if (q && (q.type === 'grid' || q.type === 'image') && q.media && q.media.url) {
      if (gridImg.getAttribute('src') !== q.media.url) gridImg.src = q.media.url;
    } else {
      gridImg.removeAttribute('src');
    }
    buildClues(q);
    grid.seen = null; // don't animate tiles that were already open before this load
    grid.cover = null;
    preloadNext(q);
  }

  /** Also warm the cache for the next image question so it's instant too. */
  function preloadNext(q) {
    var idx = q ? questions.indexOf(q) : -1;
    var next = questions[idx + 1];
    if (next && (next.type === 'image' || next.type === 'grid') && next.media && next.media.url && !preloaded.has(next.media.url)) {
      var img = new Image();
      img.src = next.media.url;
      preloaded.set(next.media.url, img);
    }
  }

  // ------------------------------------------------------------ picture clues

  var cluesBox = $('clues');
  var cluesShownBefore = null; // pictures already on screen (no fade-in for those)

  /** One tile per picture, built when the question is selected; images load right away. */
  function buildClues(q) {
    cluesBox.innerHTML = '';
    cluesShownBefore = null;
    var list = q && q.type === 'clues' ? q.clues || [] : [];
    cluesBox.hidden = !list.length;
    if (!list.length) return;
    var n = list.length;
    var rows = n <= 4 ? 1 : n <= 8 ? 2 : 3;
    var cols = Math.ceil(n / rows);
    cluesBox.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
    cluesBox.style.gridTemplateRows = 'repeat(' + rows + ', minmax(0, 1fr))';
    cluesBox.dataset.rows = rows;
    list.forEach(function (c, i) {
      var tile = document.createElement('figure');
      tile.className = 'clue';
      var pic = document.createElement('div');
      pic.className = 'clue-pic';
      var hidden = document.createElement('div');
      hidden.className = 'clue-hidden';
      hidden.textContent = String(i + 1);
      pic.appendChild(hidden);
      if (c.url) {
        var img = document.createElement('img');
        img.alt = '';
        img.decoding = 'async';
        img.src = c.url; // loads now, while the TV still shows standby
        pic.appendChild(img);
      } else {
        var miss = document.createElement('div');
        miss.className = 'clue-missing';
        miss.textContent = '?';
        pic.appendChild(miss);
      }
      var cap = document.createElement('figcaption');
      cap.className = 'clue-cap';
      cap.textContent = c.caption || '';
      tile.appendChild(pic);
      tile.appendChild(cap);
      cluesBox.appendChild(tile);
    });
  }

  function renderClues(q, stage) {
    if (!q || q.type !== 'clues') return;
    var reveal = stage === 'answer';
    var shown = reveal ? Clues.count(q) : Clues.clampShown(q, state.cluesShown);
    var anyCaption = (q.clues || []).some(function (c) { return c.caption; });
    cluesBox.classList.toggle('with-captions', reveal && anyCaption);
    Array.prototype.forEach.call(cluesBox.children, function (tile, i) {
      var on = i < shown;
      var fresh = on && !tile.classList.contains('on') && cluesShownBefore !== null && i >= cluesShownBefore;
      tile.classList.toggle('on', on);
      if (fresh) {
        tile.classList.remove('fade');
        void tile.offsetWidth; // restart the animation
        tile.classList.add('fade');
      }
    });
    cluesShownBefore = shown;
  }

  // ------------------------------------------------------------ grid reveal

  var gridImg = new Image();
  gridImg.decoding = 'async';
  gridImg.onload = function () { drawGrid(); };
  var TILE_FADE_MS = 450;
  var COVER_FADE_MS = 700;
  // seen: reveal keys already on screen; fades: key -> start time; cover: 1 = covered, 0 = all open
  var grid = { q: null, g: null, seen: null, fades: new Map(), cover: null, coverFrom: 1, coverTo: 1, coverT0: 0, raf: 0 };

  function rectKey(r) { return [r.x, r.y, r.w, r.h].map(function (n) { return n.toFixed(5); }).join(','); }

  function renderGrid(q, stage) {
    el.gridWrap.hidden = !Grid.on(q, state);
    if (el.gridWrap.hidden) { grid.q = null; grid.seen = null; grid.cover = null; return; }
    var g = state.grid || Grid.initial(q);
    var now = performance.now();
    var keys = g.reveals.map(rectKey);
    if (grid.seen) {
      keys.forEach(function (k) { if (!grid.seen.has(k)) grid.fades.set(k, now); });
    }
    grid.seen = new Set(keys);
    grid.q = q;
    grid.g = g;
    // The answer uncovers the whole picture.
    var target = stage === 'answer' ? 0 : 1;
    if (grid.cover === null) { grid.cover = target; grid.coverFrom = grid.coverTo = target; }
    else if (target !== grid.coverTo) {
      grid.coverFrom = grid.cover; grid.coverTo = target; grid.coverT0 = now;
    }
    drawGrid();
  }

  function drawGrid() {
    cancelAnimationFrame(grid.raf);
    if (!grid.q || el.gridWrap.hidden) return;
    var now = performance.now();
    var busy = false;
    if (grid.cover !== grid.coverTo) {
      var t = Math.min(1, (now - grid.coverT0) / COVER_FADE_MS);
      grid.cover = grid.coverFrom + (grid.coverTo - grid.coverFrom) * t;
      if (t < 1) busy = true; else grid.cover = grid.coverTo;
    }
    var fades = grid.fades;
    Grid.draw(el.gridCanvas, {
      image: gridImg.complete && gridImg.naturalWidth ? gridImg : null,
      cols: grid.g.cols, rows: grid.g.rows, reveals: grid.g.reveals,
      cover: grid.cover,
      fade: function (r) {
        var t0 = fades.get(rectKey(r));
        if (t0 === undefined) return 0;
        var p = (now - t0) / TILE_FADE_MS;
        if (p >= 1) { fades.delete(rectKey(r)); return 0; }
        busy = true;
        return 1 - p;
      },
    });
    if (busy) grid.raf = requestAnimationFrame(drawGrid);
  }

  if (window.ResizeObserver) new ResizeObserver(function () { drawGrid(); }).observe(el.gridCanvas);

  // ------------------------------------------------------------ buzzer

  var banner = $('buzz-banner');
  var bannerTeam = banner.querySelector('.buzz-team');
  var bannerSub = banner.querySelector('.buzz-sub');
  var lastWinner = null;
  var lastResultSeq = null;
  var flashUntil = 0;
  var flashTimer = null;

  function teamById(id) {
    return (state.teams || []).find(function (t) { return t.id === id; }) || null;
  }

  function renderBuzzer(stage) {
    var b = state.buzzer;
    if (!b) return;
    var winner = teamById(b.winner);
    var res = b.result;
    var fresh = lastResultSeq === null; // first state after page load: don't replay sounds/flashes

    if (res && res.seq !== lastResultSeq && !fresh) {
      flashUntil = Date.now() + (res.kind === 'correct' ? 3500 : 1800);
      clearTimeout(flashTimer);
      flashTimer = setTimeout(function () { renderBuzzer(el.body.dataset.stage); }, flashUntil - Date.now() + 20);
      tone(res.kind === 'correct' ? 'correct' : 'wrong');
    }
    lastResultSeq = b.resultSeq;

    if (winner && winner.id !== lastWinner && !fresh) tone('buzz');
    lastWinner = winner ? winner.id : null;

    var flashing = res && Date.now() < flashUntil && teamById(res.teamId);
    banner.classList.remove('correct', 'wrong');
    if (flashing && !winner) {
      var t = teamById(res.teamId);
      bannerTeam.textContent = t.name;
      var pts = function (n) { return n + (Math.abs(n) === 1 ? ' point' : ' points'); };
      bannerSub.textContent = res.kind === 'correct'
        ? '✓ Correct · ' + (res.points < 0 ? '−' + pts(-res.points) : '+' + pts(res.points))
        : '✗ Wrong · ' + (res.points ? '−' + pts(-res.points) + ' · ' : '') + 'others can buzz';
      banner.classList.add('on', res.kind);
    } else if (winner) {
      banner.style.background = winner.color;
      bannerTeam.textContent = winner.name;
      bannerSub.textContent = 'buzzed first';
      banner.classList.add('on');
    } else {
      banner.classList.remove('on');
    }
    $('buzz-open').hidden = !(b.open && !winner && stage !== 'standby');
    renderTimer(winner ? b.timer : null);
  }

  // Answer timer in the buzz card. Ticks locally between state updates.
  var timerTick = null;
  var timerSeenRunning = null; // startedAt of the timer we watched run (time-up sound only then)
  var timerDone = null;        // startedAt of the timer whose time-up was handled
  var timerNum = $('bt-num');
  var timerBar = $('bt-bar');
  function renderTimer(t) {
    if (!t) {
      timerNum.hidden = timerBar.hidden = true;
      banner.classList.remove('timeup');
      clearInterval(timerTick); timerTick = null;
      return;
    }
    var ms = AnswerTimer.remaining(t);
    var up = ms <= 0;
    timerNum.hidden = timerBar.hidden = false;
    timerNum.textContent = AnswerTimer.label(ms);
    timerBar.querySelector('i').style.transform = 'scaleX(' + AnswerTimer.fraction(t, ms) + ')';
    bannerSub.textContent = up ? "Time's up" : 'buzzed first';
    banner.classList.toggle('timeup', up);
    if (!up) {
      timerSeenRunning = t.startedAt;
      if (!timerTick) timerTick = setInterval(function () { renderTimer(state && state.buzzer && state.buzzer.winner ? state.buzzer.timer : null); }, 100);
    } else {
      clearInterval(timerTick); timerTick = null;
      if (timerDone !== t.startedAt) {
        timerDone = t.startedAt;
        if (timerSeenRunning === t.startedAt) tone('timeup');
      }
    }
  }

  /** Short synthesized sounds (no audio files needed). Silent until audio is unlocked. */
  var audioCtx = null;
  function tone(kind) {
    if (!audioCtx || audioCtx.state !== 'running') return;
    var notes = kind === 'buzz' ? [[880, 0, 0.12], [1175, 0.1, 0.22]]
      : kind === 'timeup' ? [[523, 0, 0.16], [392, 0.18, 0.16], [262, 0.36, 0.5]]
      : kind === 'correct' ? [[660, 0, 0.12], [880, 0.12, 0.12], [1320, 0.24, 0.3]]
      : [[220, 0, 0.35]];
    var now = audioCtx.currentTime;
    notes.forEach(function (n) {
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = kind === 'wrong' ? 'sawtooth' : kind === 'timeup' ? 'triangle' : 'square';
      osc.frequency.value = n[0];
      gain.gain.setValueAtTime(0.0001, now + n[1]);
      gain.gain.exponentialRampToValueAtTime(0.18, now + n[1] + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n[1] + n[2]);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(now + n[1]);
      osc.stop(now + n[1] + n[2] + 0.02);
    });
  }

  // ------------------------------------------------------- text fitting

  /** Largest font size (px) at which the text fits its box, found by binary search. */
  function fitText(box, text, maxPx, minPx) {
    if (!box.clientHeight || !text.textContent) return;
    var lo = minPx, hi = maxPx, best = minPx;
    for (var i = 0; i < 10; i++) {
      var mid = (lo + hi) / 2;
      text.style.fontSize = mid + 'px';
      if (text.scrollHeight <= box.clientHeight && text.scrollWidth <= box.clientWidth) {
        best = mid; lo = mid;
      } else {
        hi = mid;
      }
    }
    text.style.fontSize = best + 'px';
  }

  function fitAll() {
    var vmin = Math.min(window.innerWidth, window.innerHeight) / 100;
    var isVideo = el.body.classList.contains('tv-clip') || el.body.dataset.type === 'grid' || el.body.dataset.type === 'clues';
    fitText(el.prompt, el.promptText, (isVideo ? 5 : 9) * vmin, 2 * vmin);
    fitText(el.answer, el.answerText, (isVideo ? 7 : 10) * vmin, 2.5 * vmin);
  }

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(fitAll, 100);
  });

  // ------------------------------------------------ unlock audio + fullscreen

  var params = new URLSearchParams(location.search);

  function autoplayAllowed() {
    // Kiosk mode with --autoplay-policy=no-user-gesture-required starts audio "running".
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return false;
      var ctx = new Ctx();
      var ok = ctx.state === 'running';
      if (ok) audioCtx = ctx; else ctx.close();
      return ok;
    } catch (e) {
      return false;
    }
  }

  function unlock() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        var ctx = audioCtx || new Ctx();
        var src = ctx.createBufferSource();
        src.buffer = ctx.createBuffer(1, 1, 22050);
        src.connect(ctx.destination);
        src.start(0);
        ctx.resume();
        audioCtx = ctx; // reused for buzzer sounds
      }
    } catch (e) { /* ignore */ }
    if (window.DisplayVideo) window.DisplayVideo.unlock();
    var root = document.documentElement;
    if (!document.fullscreenElement && root.requestFullscreen && !params.has('nofullscreen')) {
      root.requestFullscreen().catch(function () {});
    }
    el.unlock.classList.remove('on');
  }

  if (params.has('nooverlay') || autoplayAllowed()) {
    el.unlock.classList.remove('on');
  } else {
    el.unlock.classList.add('on');
  }
  el.unlock.addEventListener('click', unlock);

  // Hide the mouse pointer when idle.
  var cursorTimer = null;
  function wakeCursor() {
    el.body.classList.remove('hide-cursor');
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(function () { el.body.classList.add('hide-cursor'); }, 2000);
  }
  document.addEventListener('mousemove', wakeCursor);
  wakeCursor();

  // ---------------------------------------------------------- socket

  var conn = connectTrivia('display', {
    onQuestions: function (payload) {
      questions = payload.questions || [];
      byId = new Map(questions.map(function (q) { return [q.id, q]; }));
      currentId = undefined; // force media reload in case paths changed
      render();
    },
    onState: function (s) {
      state = s;
      AnswerTimer.sync(s);
      render();
    },
    onStatus: function (status) {
      // Keep showing the last state while disconnected; just show a small badge.
      el.conn.hidden = status === 'connected';
    },
  });

  window.TriviaDisplay = { conn: conn, getState: function () { return state; } };
})();
