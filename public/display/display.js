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
    el.body.dataset.type = q ? q.type : '';
    el.body.classList.toggle('revealed', stage === 'answer' || stage === 'full');

    if ((q && q.id) !== currentId) loadQuestion(q);

    el.standby.classList.toggle('on', stage === 'standby');

    if (q) {
      var meta = [q.category, q.points != null ? q.points + (q.points === 1 ? ' point' : ' points') : null]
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
    el.videoWrap.hidden = !(q && q.type === 'video');
    preloadNext(q);
  }

  /** Also warm the cache for the next image question so it's instant too. */
  function preloadNext(q) {
    var idx = q ? questions.indexOf(q) : -1;
    var next = questions[idx + 1];
    if (next && next.type === 'image' && next.media && next.media.url && !preloaded.has(next.media.url)) {
      var img = new Image();
      img.src = next.media.url;
      preloaded.set(next.media.url, img);
    }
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
    var isVideo = el.body.dataset.type === 'video';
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
      ctx.close();
      return ok;
    } catch (e) {
      return false;
    }
  }

  function unlock() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        var ctx = new Ctx();
        var src = ctx.createBufferSource();
        src.buffer = ctx.createBuffer(1, 1, 22050);
        src.connect(ctx.destination);
        src.start(0);
        ctx.resume();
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
      render();
    },
    onStatus: function (status) {
      // Keep showing the last state while disconnected; just show a small badge.
      el.conn.hidden = status === 'connected';
    },
  });

  window.TriviaDisplay = { conn: conn, getState: function () { return state; } };
})();
