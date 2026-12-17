/* Plays question clips from the server's state. Runs on /display, and on /control for
 * audio questions (Clip.playsOn says which page plays a clip).
 *
 * The server sends clip commands inside the state: video { mode, playing, cmdSeq, position }.
 * A new cmdSeq means "act on this command once". On a fresh load (lastSeq === null) the
 * command is used to RESTORE instead (seek to the saved position).
 *
 *   createClipDriver({
 *     where: 'display' | 'control',
 *     filePlayer, youtubePlayer: () => player (created on first use),
 *     report(payload),              send a playback report to the server
 *     onShow(kind | null),          'file' | 'youtube': which player to show, null: none
 *     mutedHint,                    text when sound had to be muted
 *   })  -> { update(q, state), unlock(), player() } */
(function (root) {
  'use strict';

  function createClipDriver(o) {
    var file = o.filePlayer;
    var yt = null;
    var player = null;    // active player
    var qid = null;
    var question = null;
    var srcKey = null;    // 'file:<url>' or 'youtube:<id>'
    var lastSeq = null;   // last command handled (null = fresh)
    var activeSeq = null; // command currently in effect
    var mode = 'question';
    var range = null;
    var clipEnded = false; // we paused it ourselves at the end of the clip
    var missingReported = null;
    var mutedNote = null;
    var rafId = null;
    var reportTimer = null;

    function youtube() {
      if (!yt) {
        yt = o.youtubePlayer();
        listen(yt);
      }
      return yt;
    }

    function report(status, error) {
      if (!qid || !player) return;
      o.report({
        questionId: qid,
        cmdSeq: activeSeq,
        mode: mode,
        status: status,
        time: Math.round(player.time() * 100) / 100,
        duration: player.duration(),
        error: error || (status === 'playing' ? mutedNote : null),
      });
    }

    function listen(p) {
      p.on(function (ev, detail) {
        if (p !== player || !srcKey) return;
        if (ev === 'playing') { clipEnded = false; report('playing'); startWatch(); }
        else if (ev === 'pause') { if (!clipEnded) report('paused'); }
        else if (ev === 'ended') report('ended');
        else if (ev === 'waiting') report('loading');
        else if (ev === 'canplay') { if (p.paused() && !clipEnded) report('ready'); }
        else if (ev === 'error') report('error', detail);
      });
    }
    listen(file);

    // ---------------------------------------------- accurate clip stopping

    function startWatch() {
      cancelAnimationFrame(rafId);
      clearInterval(reportTimer);
      reportTimer = setInterval(function () { if (player && !player.paused()) report('playing'); }, 1000);
      var tick = function () {
        if (!player || player.paused()) { clearInterval(reportTimer); return; }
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
      var playing = player;
      p.catch(function (err) {
        if (playing !== player) return;
        if (err && err.name === 'NotAllowedError') {
          // Sound is blocked until someone clicks the page: play muted rather than not at all.
          player.setMuted(true);
          mutedNote = o.mutedHint || 'Playing muted: click the page once to enable sound';
          var again = player.play();
          if (again && again.catch) again.catch(function (e) { report('error', 'Autoplay blocked: ' + e.message); });
        } else if (!err || err.name !== 'AbortError') {
          report('error', (err && err.message) || 'Could not play');
        }
      });
    }

    function applyCommand(v, fresh) {
      var seq = v.cmdSeq;
      activeSeq = seq;
      mode = v.mode === 'full' ? 'full' : 'question';
      var p = player;
      p.ready().then(function () {
        if (seq !== activeSeq || p !== player) return; // a newer command arrived while loading
        range = Clip.rangeFor(question, mode, p.duration(), v.segment);
        if (v.playing) {
          if (v.position == null) {
            p.seek(range.start);
          } else if (fresh) {
            p.seek(Clip.resumeTime(v.position, range));
          } else if (Clip.isAtEnd(p.time(), range) || p.time() < range.start) {
            p.seek(range.start); // "play" after the clip finished = play it again
          }
          play();
        } else {
          p.pause();
          if (fresh || v.position == null) {
            // Restore the frame that should be on screen (or the clip's first frame).
            p.seek(v.position == null ? range.start : Clip.resumeTime(v.position, range));
          }
          report(clipEnded ? 'ended' : 'paused');
        }
      }).catch(function (err) {
        if (seq === activeSeq && p === player) report('error', err.message);
      });
    }

    function load(source) {
      unload();
      player = source.kind === 'youtube' ? youtube() : file;
      srcKey = source.kind + ':' + (source.url || source.id);
      lastSeq = null;
      activeSeq = null;
      range = null;
      clipEnded = false;
      player.setMuted(false);
      player.load(source.kind === 'youtube' ? source.id : source.url);
      if (o.onShow) o.onShow(source.kind);
      report('loading');
    }

    function unload() {
      cancelAnimationFrame(rafId);
      clearInterval(reportTimer);
      if (player && srcKey) player.unload();
      player = null;
      srcKey = null;
      lastSeq = null;
      if (o.onShow) o.onShow(null);
    }

    /** Called on every render with the current question and state. */
    function update(q, state) {
      var mine = !!q && Clip.playsOn(q, state.video.mode) === o.where;
      if (!mine) {
        if (srcKey) unload();
        qid = null;
        question = null;
        return;
      }
      question = q;
      qid = q.id;
      var source = Clip.sourceOf(q, state.video.mode);
      if (!source) {
        if (srcKey) unload();
        if (missingReported !== q.id + ':' + state.video.mode) {
          missingReported = q.id + ':' + state.video.mode;
          activeSeq = state.video.cmdSeq;
          o.report({
            questionId: q.id, cmdSeq: activeSeq, mode: state.video.mode, status: 'error', time: 0, duration: null,
            error: q.source === 'youtube' ? 'The YouTube link is not valid' : 'The media file is missing on the server',
          });
        }
        return;
      }
      if (source.kind + ':' + (source.url || source.id) !== srcKey) {
        // The reveal can use its own video: report under the mode it is loaded for.
        mode = state.video.mode === 'full' ? 'full' : 'question';
        load(source);
      }

      var v = state.video;
      if (v.cmdSeq !== lastSeq) {
        var fresh = lastSeq === null;
        lastSeq = v.cmdSeq;
        applyCommand(v, fresh);
      }
    }

    /** After a click on the page: sound is allowed now. */
    function unlock() {
      if (player && player.muted()) {
        player.setMuted(false);
        mutedNote = null;
        if (!player.paused()) report('playing');
      }
    }

    return { update: update, unlock: unlock, player: function () { return player; } };
  }

  root.ClipDriver = { create: createClipDriver };
})(typeof self !== 'undefined' ? self : this);
