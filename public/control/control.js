/* /control: the host drives everything shown on /display from here.
 * The page holds no authoritative state: it sends commands and renders the server's snapshots. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var TYPE_ICON = { text: '📝', image: '🖼️', video: '🎬' };
  var STAGE_LABEL = { standby: 'Standby', question: 'Question', answer: 'Answer revealed', full: 'Full clip' };
  var CONFIRM_MS = 4000;

  var questions = [];
  var byId = new Map();
  var payload = { loadError: null, errors: [] };
  var state = null;
  var connected = false;
  var pendingId = null;      // question waiting for a second click to confirm switching
  var pendingTimer = null;

  // ------------------------------------------------------------ commands

  var conn = connectTrivia('control', {
    onQuestions: function (p) {
      payload = p;
      questions = p.questions || [];
      byId = new Map(questions.map(function (q) { return [q.id, q]; }));
      renderList();
      render();
    },
    onState: function (s) {
      state = s;
      render();
    },
    onStatus: function (status) {
      connected = status === 'connected';
      var el = $('conn');
      el.textContent = connected ? 'Server connected' : status === 'reconnecting' ? 'Reconnecting…' : 'Disconnected';
      el.className = 'pill ' + (connected ? 'pill-ok' : 'pill-bad');
      render();
    },
  });

  function send(cmd) {
    return conn.send(cmd).then(function (ack) {
      if (!ack || !ack.ok) toast((ack && ack.error) || 'Command failed');
      return ack;
    });
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2500);
  }

  function current() {
    return state && state.questionId ? byId.get(state.questionId) || null : null;
  }

  function isLive() {
    return !!(state && current() && state.stage !== 'standby');
  }

  /** Switching questions blanks the TV, so while something is showing it needs a second click. */
  function requestSelect(id) {
    if (!id || (state && id === state.questionId)) return;
    if (!isLive() || pendingId === id) {
      clearPending();
      send({ type: 'select', id: id });
      return;
    }
    pendingId = id;
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(function () { clearPending(); render(); }, CONFIRM_MS);
    render();
  }

  function clearPending() {
    pendingId = null;
    clearTimeout(pendingTimer);
  }

  function neighbour(delta) {
    if (!questions.length) return null;
    // Always relative to the selected question, so pressing the same arrow again confirms.
    var base = state && state.questionId;
    var idx = questions.findIndex(function (q) { return q.id === base; });
    var next = idx === -1 ? (delta > 0 ? 0 : questions.length - 1) : idx + delta;
    return questions[next] ? questions[next].id : null;
  }

  // ------------------------------------------------------------ rendering

  function renderList() {
    var list = $('list');
    list.innerHTML = '';
    $('count').textContent = '(' + questions.length + ')';
    questions.forEach(function (q, i) {
      var li = document.createElement('li');
      li.className = 'qitem';
      li.dataset.id = q.id;
      li.title = q.prompt;
      li.innerHTML =
        '<span class="qicon" aria-label="' + q.type + '">' + (TYPE_ICON[q.type] || '•') + '</span>' +
        '<span class="qtext"><div class="qcat">' + Highlight.escapeHtml((i + 1) + '. ' + (q.category || q.type)) + '</div>' +
        '<div class="qprompt">' + Highlight.escapeHtml(q.prompt || '(no prompt)') + '</div></span>' +
        '<span class="qflags"></span>';
      li.addEventListener('click', function () { requestSelect(q.id); });
      list.appendChild(li);
    });
  }

  function updateList() {
    var liveId = state && state.questionId;
    Array.prototype.forEach.call($('list').children, function (li) {
      var q = byId.get(li.dataset.id);
      var isCur = li.dataset.id === liveId;
      li.classList.toggle('live', isCur);
      li.classList.toggle('pending', li.dataset.id === pendingId);
      var flags = '';
      if (isCur) flags += '<span class="badge badge-live">' + (state.stage === 'standby' ? 'SELECTED' : 'LIVE') + '</span>';
      if (q && q.warnings.length) flags += '<span class="badge badge-warn" title="' + Highlight.escapeHtml(q.warnings.join('\n')) + '">⚠</span>';
      li.querySelector('.qflags').innerHTML = flags;
    });
    var liveEl = $('list').querySelector('.live');
    if (liveEl && liveEl.dataset.scrolled !== liveId) {
      liveEl.dataset.scrolled = liveId;
      liveEl.scrollIntoView({ block: 'nearest' });
    }
  }

  function fmt(t) {
    if (t == null || !isFinite(t)) return '–';
    var m = Math.floor(t / 60);
    var s = t - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  function clipText(c) {
    return c ? fmt(c.start) + ' → ' + fmt(c.end) : null;
  }

  function render() {
    if (!state) return;
    var q = current();
    var stage = q ? state.stage : 'standby';
    var canSend = connected;

    // Banner for problems with questions.json itself
    var problems = [];
    if (payload.loadError) problems.push(payload.loadError);
    (payload.errors || []).forEach(function (e) { problems.push(e); });
    $('banner').hidden = !problems.length;
    $('banner').textContent = problems.join('  •  ');

    // Displays
    var d = $('displays');
    d.textContent = state.displays === 0 ? 'No display connected' : state.displays === 1 ? 'Display connected' : state.displays + ' displays connected';
    d.className = 'pill ' + (state.displays > 0 ? 'pill-ok' : 'pill-warn');

    updateList();

    // Pending switch confirmation
    var conf = $('confirm');
    if (pendingId && byId.get(pendingId)) {
      var pq = byId.get(pendingId);
      conf.hidden = false;
      conf.textContent = 'Switch to "' + truncate(pq.prompt, 60) + '"? The TV will go to standby. Click it again (or press the same key) to confirm.';
    } else {
      conf.hidden = true;
    }

    // Current question
    if (q) {
      var idx = questions.indexOf(q);
      $('cur-meta').textContent = ['Question ' + (idx + 1) + ' of ' + questions.length, q.type, q.category,
        q.points != null ? q.points + ' pt' : null].filter(Boolean).join('  ·  ');
      $('cur-prompt').innerHTML = Highlight.render(q.prompt, q.highlights, state.highlights);
      $('cur-prompt').classList.remove('muted');
    } else {
      $('cur-meta').textContent = '';
      $('cur-prompt').textContent = 'Select a question from the list (or press ↓).';
      $('cur-prompt').classList.add('muted');
    }

    // Stage buttons
    document.querySelectorAll('.stage').forEach(function (b) {
      var s = b.dataset.stage;
      b.classList.toggle('on', s === stage);
      var allowed = s === 'standby' || (q && (s !== 'full' || q.type === 'video'));
      if (s === 'full' && q && q.type === 'video') allowed = stage === 'answer' || stage === 'full';
      b.disabled = !canSend || !allowed;
      b.hidden = s === 'full' && !(q && q.type === 'video');
    });

    // Highlights
    var hl = $('highlights');
    var hasHl = !!(q && q.highlights.length);
    hl.disabled = !canSend || !hasHl;
    hl.setAttribute('aria-pressed', String(!!state.highlights));
    hl.querySelector('b').textContent = state.highlights ? 'on' : 'off';
    $('hl-note').textContent = q ? (hasHl ? q.highlights.join(', ') : 'No highlight phrases for this question') : '';

    renderImage(q, stage, canSend);
    renderVideo(q, stage, canSend);
    renderPrivate(q);
    renderPreview(q, stage);
  }

  function renderImage(q, stage, canSend) {
    var card = $('image-card');
    card.hidden = !(q && q.type === 'image');
    if (card.hidden) return;
    var ok = !!(q.media && q.media.url);
    var thumb = $('thumb');
    var want = ok ? q.media.thumbUrl : '';
    if (thumb.dataset.src !== want) {
      thumb.dataset.src = want;
      if (want) thumb.src = want; else thumb.removeAttribute('src');
    }
    $('thumb-btn').disabled = !canSend || !ok;
    $('thumb-btn').classList.toggle('on', state.imageShown);
    $('show-image').disabled = !canSend || !ok || state.imageShown;
    $('hide-image').disabled = !canSend || !state.imageShown;
    var st = $('image-status');
    if (!ok) { st.textContent = 'Image file missing: see warnings'; st.className = 'status-line status-error'; }
    else if (state.imageShown && stage !== 'standby') { st.textContent = 'Full image is on the TV'; st.className = 'status-line status-ok'; }
    else { st.textContent = 'Not shown on the TV'; st.className = 'status-line muted'; }
  }

  function renderVideo(q, stage, canSend) {
    var card = $('video-card');
    card.hidden = !(q && q.type === 'video');
    if (card.hidden) return;
    var ok = !!(q.media && q.media.url);
    var v = state.video;
    var pb = state.playback || {};
    $('replay').disabled = !canSend || !ok;
    $('playpause').disabled = !canSend || !ok || stage === 'standby';
    $('playpause').querySelector('.label').textContent = v.playing ? 'Pause' : 'Play';
    $('playfull').disabled = !canSend || !ok || !(stage === 'answer' || stage === 'full');

    var st = $('video-status');
    var cls = 'status-line';
    var text;
    if (!ok) {
      text = 'Video file missing: see warnings'; cls += ' status-error';
    } else if (state.displays === 0) {
      text = 'No display connected: nothing is playing'; cls += ' status-warn';
    } else {
      var modeName = (pb.mode || v.mode) === 'full' ? 'Full clip' : 'Question clip';
      text = modeName + ': ' + (pb.status || 'idle') + '  ' + fmt(pb.time) + ' / ' + fmt(pb.duration);
      if (pb.status === 'error') cls += ' status-error';
      else if (pb.status === 'playing') cls += ' status-ok';
      if (pb.error) text += '. ' + pb.error;
      if (pb.error && pb.status !== 'error') cls += ' status-warn';
    }
    st.textContent = text;
    st.className = cls;

    // Progress bar with the active clip range shaded
    var dur = pb.duration;
    var range = (pb.mode || v.mode) === 'full' ? q.revealClip : q.questionClip;
    var bar = $('progress-bar');
    var clipEl = $('progress-clip');
    if (dur && isFinite(dur)) {
      bar.style.width = Math.min(100, (pb.time / dur) * 100) + '%';
      if (range) {
        clipEl.style.left = (range.start / dur) * 100 + '%';
        clipEl.style.width = Math.max(0, (Math.min(range.end, dur) - range.start) / dur) * 100 + '%';
      } else {
        clipEl.style.left = '0'; clipEl.style.width = '100%';
      }
    } else {
      bar.style.width = '0'; clipEl.style.width = '0';
    }
    $('video-clips').textContent = 'Question clip ' + (clipText(q.questionClip) || 'whole video') +
      '   ·   Reveal ' + (clipText(q.revealClip) || 'whole video');
  }

  function renderPrivate(q) {
    $('answer').textContent = q ? q.answer || '(no answer)' : '—';
    $('notes').textContent = q && q.hostNotes ? q.hostNotes : '—';
    var w = $('warnings');
    if (q && q.warnings.length) {
      w.hidden = false;
      w.innerHTML = '<b>⚠ Problems with this question</b><ul>' +
        q.warnings.map(function (x) { return '<li>' + Highlight.escapeHtml(x) + '</li>'; }).join('') + '</ul>';
    } else {
      w.hidden = true;
    }
  }

  function renderPreview(q, stage) {
    var standby = stage === 'standby';
    $('pv-standby').hidden = !standby;
    $('pv-content').hidden = standby;
    var img = $('pv-image');
    var showImg = !standby && q && q.type === 'image' && state.imageShown && q.media && q.media.thumbUrl;
    img.hidden = !showImg;
    if (showImg && img.getAttribute('src') !== q.media.thumbUrl) img.src = q.media.thumbUrl;
    if (!standby && q) {
      $('pv-prompt').innerHTML = stage === 'full' ? '' : Highlight.render(q.prompt, q.highlights, state.highlights);
      $('pv-answer').innerHTML = stage === 'answer' || stage === 'full'
        ? Highlight.render(q.answer, q.highlights, state.highlights) : '';
      var pvv = $('pv-video');
      pvv.hidden = q.type !== 'video';
      if (q.type === 'video') {
        var pb = state.playback || {};
        pvv.textContent = '🎬 ' + ((pb.mode || state.video.mode) === 'full' ? 'full clip' : 'question clip') +
          ' · ' + (pb.status || 'idle') + ' ' + fmt(pb.time);
      }
    }
    var s = $('pv-status');
    if (!connected) { s.textContent = 'Not connected to the server'; s.className = 'status-line small status-error'; }
    else if (!state.displays) { s.textContent = 'No display connected: open /display on the TV'; s.className = 'status-line small status-warn'; }
    else { s.textContent = 'Stage: ' + STAGE_LABEL[stage] + (state.highlights ? ' · highlights on' : ''); s.className = 'status-line small muted'; }
  }

  function truncate(s, n) {
    s = String(s || '');
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  // ------------------------------------------------------------ wiring

  function onClick(id, fn) {
    $(id).addEventListener('click', function (e) {
      // Drop focus so Space/arrow shortcuts never re-trigger the last clicked button.
      e.currentTarget.blur();
      fn();
    });
  }

  document.querySelectorAll('.stage').forEach(function (b) {
    b.addEventListener('click', function () {
      b.blur();
      send(b.dataset.stage === 'full' ? { type: 'playFull' } : { type: 'stage', stage: b.dataset.stage });
    });
  });
  onClick('highlights', function () { send({ type: 'toggleHighlights' }); });
  onClick('thumb-btn', function () { send({ type: 'showImage' }); });
  onClick('show-image', function () { send({ type: 'showImage' }); });
  onClick('hide-image', function () { send({ type: 'hideImage' }); });
  onClick('replay', function () { send({ type: 'replayClip' }); });
  onClick('playpause', function () { send({ type: 'playPause' }); });
  onClick('playfull', function () { send({ type: 'playFull' }); });
  onClick('prev-q', function () { requestSelect(neighbour(-1)); });
  onClick('next-q', function () { requestSelect(neighbour(1)); });
  onClick('reload', function () {
    fetch('/api/questions/reload', { method: 'POST' })
      .then(function (r) { if (!r.ok) throw new Error(); toast('Questions reloaded'); })
      .catch(function () { toast('Reload failed'); });
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    var q = current();
    var key = e.key;
    var handled = true;
    // Holding a key down must not race through stages or questions.
    if (e.repeat && key !== 'ArrowUp' && key !== 'ArrowDown') { e.preventDefault(); return; }
    switch (key) {
      case ' ':
      case 'ArrowRight':
        if (q && q.type === 'video' && state.stage === 'answer') send({ type: 'playFull' });
        else send({ type: 'nextStage' });
        break;
      case 'ArrowLeft': send({ type: 'prevStage' }); break;
      case 'ArrowUp': if (!e.repeat) requestSelect(neighbour(-1)); break;
      case 'ArrowDown': if (!e.repeat) requestSelect(neighbour(1)); break;
      case 'Escape':
        if (pendingId) { clearPending(); render(); } else send({ type: 'standby' });
        break;
      case 'h': case 'H': send({ type: 'toggleHighlights' }); break;
      case 'i': case 'I': send({ type: 'toggleImage' }); break;
      case 'r': case 'R': send({ type: 'replayClip' }); break;
      case 'p': case 'P': send({ type: 'playPause' }); break;
      case 'f': case 'F': send({ type: 'playFull' }); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  });

  window.TriviaControl = { conn: conn, getState: function () { return state; } };
})();
