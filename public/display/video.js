/* Video playback on /display (the only place video actually plays).
 *
 * The server sends video commands inside the state: { mode, playing, cmdSeq, position }.
 * A new cmdSeq means "act on this command once". On a fresh page load (lastSeq === null)
 * the command is used to RESTORE the screen instead (seek to the saved position).
 *
 * Playback goes through a small player wrapper (createFilePlayer) so another source type
 * (e.g. an embedded player) could be added later without touching the clip logic. */
(function () {
  'use strict';

  /** Wrapper around an HTML <video> element. */
  function createFilePlayer(video) {
    return {
      el: video,
      load: function (url) {
        video.src = url;
        video.preload = 'auto'; // keep buffering the whole file, so the reveal is ready too
        video.load();
      },
      unload: function () {
        video.pause();
        video.removeAttribute('src');
        video.load();
      },
      ready: function () {
        if (video.readyState >= 1) return Promise.resolve();
        return new Promise(function (resolve, reject) {
          function done() { cleanup(); resolve(); }
          function fail() { cleanup(); reject(new Error(describeError(video.error))); }
          function cleanup() {
            video.removeEventListener('loadedmetadata', done);
            video.removeEventListener('error', fail);
          }
          video.addEventListener('loadedmetadata', done);
          video.addEventListener('error', fail);
        });
      },
      play: function () { return video.play(); },
      pause: function () { video.pause(); },
      seek: function (t) { video.currentTime = t; },
      time: function () { return video.currentTime; },
      duration: function () { return isFinite(video.duration) ? video.duration : null; },
      paused: function () { return video.paused; },
      setMuted: function (m) { video.muted = m; },
      muted: function () { return video.muted; },
    };
  }

  function describeError(err) {
    if (!err) return 'Video error';
    var codes = { 1: 'Loading aborted', 2: 'Network error while loading video', 3: 'Video could not be decoded', 4: 'Video format not supported or file missing' };
    return codes[err.code] || err.message || 'Video error';
  }

  var player = createFilePlayer(document.getElementById('video'));
  var video = player.el;

  var qid = null;          // question whose video is loaded
  var question = null;
  var src = null;
  var lastSeq = null;      // last command handled (null = fresh page)
  var activeSeq = null;    // command currently in effect
  var mode = 'question';
  var range = null;
  var clipEnded = false;   // we paused it ourselves at the end of the clip
  var missingReported = null;
  var mutedNote = null;
  var rafId = null;
  var reportTimer = null;

  // ------------------------------------------------------------ reporting

  function report(status, error) {
    var d = window.TriviaDisplay;
    if (!d || !d.conn || !qid) return;
    d.conn.socket.emit('playback', {
      questionId: qid,
      cmdSeq: activeSeq,
      mode: mode,
      status: status,
      time: Math.round(player.time() * 100) / 100,
      duration: player.duration(),
      error: error || (status === 'playing' ? mutedNote : null),
    });
  }

  video.addEventListener('playing', function () { clipEnded = false; report('playing'); startWatch(); });
  video.addEventListener('pause', function () { if (!clipEnded && !video.ended) report('paused'); });
  video.addEventListener('ended', function () { report('ended'); });
  video.addEventListener('waiting', function () { report('loading'); });
  video.addEventListener('canplay', function () { if (video.paused && !clipEnded) report('ready'); });
  video.addEventListener('error', function () { if (src) report('error', describeError(video.error)); });

  // ---------------------------------------------- accurate clip stopping

  function startWatch() {
    cancelAnimationFrame(rafId);
    clearInterval(reportTimer);
    reportTimer = setInterval(function () { if (!video.paused) report('playing'); }, 1000);
    var tick = function () {
      if (video.paused) { clearInterval(reportTimer); return; }
      if (Clip.shouldStop(player.time(), range)) { stopAtEnd(); return; }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function stopAtEnd() {
    clipEnded = true;
    player.pause();
    clearInterval(reportTimer);
    // Hold on the last frame of the clip exactly.
    if (isFinite(range.end)) player.seek(range.end);
    report('ended');
  }

  // ------------------------------------------------------------- commands

  function play() {
    clipEnded = false;
    mutedNote = null;
    var p = player.play();
    if (!p || !p.catch) return;
    p.catch(function (err) {
      if (err && err.name === 'NotAllowedError') {
        // Sound is blocked until someone clicks the page: play muted rather than not at all.
        player.setMuted(true);
        mutedNote = 'Playing muted: click the display page once to enable sound';
        player.play().catch(function (e) { report('error', 'Autoplay blocked: ' + e.message); });
      } else if (!err || err.name !== 'AbortError') {
        report('error', (err && err.message) || 'Could not play video');
      }
    });
  }

  function applyCommand(v, fresh) {
    var seq = v.cmdSeq;
    activeSeq = seq;
    mode = v.mode === 'full' ? 'full' : 'question';
    player.ready().then(function () {
      if (seq !== activeSeq) return; // a newer command arrived while loading
      range = Clip.rangeFor(question, mode, player.duration());
      if (v.playing) {
        if (v.position == null) {
          player.seek(range.start);
        } else if (fresh) {
          player.seek(Clip.resumeTime(v.position, range));
        } else if (Clip.isAtEnd(player.time(), range) || player.time() < range.start) {
          player.seek(range.start); // "play" after the clip finished = play it again
        }
        play();
      } else {
        player.pause();
        if (fresh || v.position == null) {
          // Restore the frame that should be on screen (or the clip's first frame).
          player.seek(v.position == null ? range.start : Clip.resumeTime(v.position, range));
        }
        report(clipEnded ? 'ended' : 'paused');
      }
    }).catch(function (err) {
      if (seq === activeSeq) report('error', err.message);
    });
  }

  function load(q) {
    src = q.media.url;
    lastSeq = null;
    activeSeq = null;
    range = null;
    clipEnded = false;
    player.setMuted(false);
    player.load(src);
    report('loading');
  }

  function unload() {
    cancelAnimationFrame(rafId);
    clearInterval(reportTimer);
    if (src) player.unload();
    src = null;
    lastSeq = null;
  }

  /** Called by display.js on every render. */
  function update(q, state) {
    var isVideo = !!(q && q.type === 'video');
    if (!isVideo) {
      if (src) unload();
      qid = null;
      question = null;
      return;
    }
    question = q;
    qid = q.id;
    if (!q.media || !q.media.url) {
      if (src) unload();
      if (missingReported !== q.id) {
        missingReported = q.id;
        activeSeq = state.video.cmdSeq;
        report('error', 'Video file is missing on the server');
      }
      return;
    }
    if (q.media.url !== src) load(q);

    var v = state.video;
    if (v.cmdSeq !== lastSeq) {
      var fresh = lastSeq === null;
      lastSeq = v.cmdSeq;
      applyCommand(v, fresh);
    }
  }

  /** After the "Click to start" overlay: sound is allowed now. */
  function unlock() {
    if (player.muted()) {
      player.setMuted(false);
      mutedNote = null;
      if (!video.paused) report('playing');
    }
  }

  window.DisplayVideo = { update: update, unlock: unlock, player: player };
})();
