/* Media players with one small interface, so clip logic doesn't care where a clip comes
 * from. Used by /display, /control (audio questions) and /editor.
 *
 *   load(src)  src: file URL or YouTube id      ready() -> Promise (metadata known)
 *   play() -> Promise (rejects with name 'NotAllowedError' if the browser blocks sound)
 *   pause()  seek(t)  time()  duration()  paused()  setMuted(m)  muted()  unload()
 *   on(fn)   fn(event, detail): 'playing' | 'pause' | 'ended' | 'waiting' | 'canplay' | 'error'
 *
 * YouTube: uses the official IFrame Player API and shows YouTube's own player. Nothing may
 * be drawn over it (YouTube's terms), and it must be at least 200x200 px. */
(function (root) {
  'use strict';

  function emitter() {
    var fns = [];
    return {
      on: function (fn) { fns.push(fn); },
      emit: function (ev, detail) { fns.forEach(function (fn) { fn(ev, detail); }); },
    };
  }

  function describeError(err) {
    if (!err) return 'Video error';
    var codes = { 1: 'Loading aborted', 2: 'Network error while loading the file', 3: 'The file could not be decoded', 4: 'File format not supported or file missing' };
    return codes[err.code] || err.message || 'Video error';
  }

  // ------------------------------------------------------------------ local files

  /** Wrapper around an HTML <video> (also plays audio files). */
  function createFilePlayer(video) {
    var ev = emitter();
    var src = null;
    video.addEventListener('playing', function () { ev.emit('playing'); });
    video.addEventListener('pause', function () { if (!video.ended) ev.emit('pause'); });
    video.addEventListener('ended', function () { ev.emit('ended'); });
    video.addEventListener('waiting', function () { ev.emit('waiting'); });
    video.addEventListener('canplay', function () { ev.emit('canplay'); });
    video.addEventListener('error', function () { if (src) ev.emit('error', describeError(video.error)); });
    return {
      kind: 'file',
      el: video,
      on: ev.on,
      load: function (url) {
        src = url;
        video.src = url;
        video.preload = 'auto'; // keep buffering the whole file, so the reveal is ready too
        video.load();
      },
      unload: function () {
        src = null;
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

  // ------------------------------------------------------------------ YouTube

  var apiPromise = null;

  /** Loads the YouTube IFrame API once (needs internet). */
  function loadYouTubeApi() {
    if (root.YT && root.YT.Player) return Promise.resolve(root.YT);
    if (apiPromise) return apiPromise;
    apiPromise = new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        apiPromise = null;
        reject(new Error('YouTube did not load. Is this computer online?'));
      }, 15000);
      var prev = root.onYouTubeIframeAPIReady;
      root.onYouTubeIframeAPIReady = function () {
        clearTimeout(timer);
        if (typeof prev === 'function') prev();
        resolve(root.YT);
      };
      var s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.async = true;
      s.onerror = function () {
        clearTimeout(timer);
        apiPromise = null;
        reject(new Error('YouTube could not be reached. Is this computer online?'));
      };
      document.head.appendChild(s);
    });
    return apiPromise;
  }

  var YT_ERRORS = {
    2: 'Invalid YouTube video id',
    5: 'The YouTube player had an error',
    100: 'YouTube video not found, removed or private',
    101: 'The owner of this YouTube video does not allow it to be embedded',
    150: 'The owner of this YouTube video does not allow it to be embedded',
  };

  // YT.PlayerState: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
  var STATE_EVENTS = { 0: 'ended', 1: 'playing', 2: 'pause', 3: 'waiting', 5: 'canplay' };

  /**
   * YouTube player inside `container` (which the caller sizes and shows/hides).
   * opts.controls: show YouTube's controls (the editor does; the TV doesn't).
   */
  function createYouTubePlayer(container, opts) {
    opts = opts || {};
    var ev = emitter();
    var yt = null;
    var created = null;
    var id = null;
    var state = -1;
    var pendingSeek = null; // seekTo() would start a cued video, so seeks wait for play()
    var readyWaiters = [];
    var loadError = null;

    function settleReady(err) {
      var w = readyWaiters;
      readyWaiters = [];
      w.forEach(function (x) { if (err) x.reject(err); else x.resolve(); });
    }

    function create() {
      if (created) return created;
      created = loadYouTubeApi().then(function (YT) {
        return new Promise(function (resolve) {
          var host = document.createElement('div');
          container.appendChild(host);
          yt = new YT.Player(host, {
            width: '100%',
            height: '100%',
            playerVars: {
              controls: opts.controls ? 1 : 0,
              disablekb: opts.controls ? 0 : 1,
              fs: 0,
              rel: 0,
              playsinline: 1,
              iv_load_policy: 3,
              origin: location.origin,
            },
            events: {
              onReady: function () { resolve(yt); },
              onStateChange: function (e) {
                state = e.data;
                if (state === 5 || (state !== -1 && yt.getDuration && yt.getDuration() > 0)) settleReady();
                var name = STATE_EVENTS[state];
                if (name) ev.emit(name);
              },
              onError: function (e) {
                loadError = new Error(YT_ERRORS[e.data] || 'YouTube error ' + e.data);
                settleReady(loadError);
                ev.emit('error', loadError.message);
              },
            },
          });
        });
      });
      created.catch(function (err) {
        created = null;
        loadError = err;
        settleReady(err);
        ev.emit('error', err.message);
      });
      return created;
    }

    var api = {
      kind: 'youtube',
      on: ev.on,
      load: function (videoId) {
        id = videoId;
        state = -1;
        pendingSeek = null;
        loadError = null;
        create().then(function (p) {
          if (id !== videoId) return;
          p.cueVideoById({ videoId: videoId });
        }).catch(function () { /* reported via the error event */ });
      },
      unload: function () {
        id = null;
        pendingSeek = null;
        if (yt && yt.stopVideo) yt.stopVideo();
      },
      ready: function () {
        if (loadError) return Promise.reject(loadError);
        if (yt && id && (state === 5 || (yt.getDuration && yt.getDuration() > 0))) return Promise.resolve();
        return new Promise(function (resolve, reject) { readyWaiters.push({ resolve: resolve, reject: reject }); });
      },
      play: function () {
        if (!yt) return Promise.reject(new Error('YouTube is not ready'));
        var from = pendingSeek;
        pendingSeek = null;
        if (from !== null) yt.seekTo(from, true); else yt.playVideo();
        // The API has no promise: wait for "playing". If the browser blocks sound,
        // YouTube just doesn't start; report that like a <video> would.
        return new Promise(function (resolve, reject) {
          var t0 = Date.now();
          (function check() {
            if (state === 1) return resolve();
            if (state === 3 || Date.now() - t0 < 2500) return setTimeout(check, 100);
            var err = new Error('Playback was blocked by the browser');
            err.name = 'NotAllowedError';
            reject(err);
          })();
        });
      },
      pause: function () { if (yt && yt.pauseVideo) yt.pauseVideo(); },
      seek: function (t) {
        if (!yt) return;
        if (state === -1 || state === 5 || state === 0) { pendingSeek = t; return; } // not started / ended
        yt.seekTo(t, true);
      },
      time: function () {
        if (pendingSeek !== null) return pendingSeek;
        return yt && yt.getCurrentTime ? yt.getCurrentTime() || 0 : 0;
      },
      duration: function () {
        var d = yt && yt.getDuration ? yt.getDuration() : 0;
        return d > 0 ? d : null;
      },
      paused: function () { return state !== 1 && state !== 3; },
      setMuted: function (m) { if (yt) { if (m) yt.mute(); else yt.unMute(); } },
      muted: function () { return !!(yt && yt.isMuted && yt.isMuted()); },
    };
    return api;
  }

  root.Players = { createFilePlayer: createFilePlayer, createYouTubePlayer: createYouTubePlayer, loadYouTubeApi: loadYouTubeApi };
})(typeof self !== 'undefined' ? self : this);
