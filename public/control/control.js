/* /control: the host drives everything shown on /display from here.
 * The page holds no authoritative state: it sends commands and renders the server's snapshots. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var TYPE_ICON = { text: '📝', image: '🖼️', video: '🎬', grid: '🧩', audio: '🎵', clues: '🎴' };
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
      loadSets();
    },
    onState: function (s) {
      var setChanged = !state || state.activeSet !== s.activeSet;
      state = s;
      AnswerTimer.sync(s);
      if (setChanged) { loadTagFilter(); renderList(); }
      render();
      if (setChanged) loadSets();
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
    // It skips done questions and, with a tag filter on, moves through the matching ones only.
    var base = state && state.questionId;
    // It follows the list as shown: grouped by type.
    var list = Groups.ordered(questions);
    var idx = list.findIndex(function (q) { return q.id === base; });
    if (delta > 0) {
      for (var i = idx + 1; i < list.length; i++) if (inList(list[i])) return list[i].id;
    } else {
      for (var j = (idx === -1 ? list.length : idx) - 1; j >= 0; j--) if (inList(list[j])) return list[j].id;
    }
    return null;
  }

  // ------------------------------------------------------------ done questions

  function doneIds() {
    var l = state && state.done && state.done[state.activeSet || ''];
    return Array.isArray(l) ? l : [];
  }
  function isDone(id) { return doneIds().indexOf(id) !== -1; }
  /** In the main list (and for Previous/Next): not done, and matching the tag filter. */
  function inList(q) { return matchesTag(q) && !isDone(q.id); }

  var doneSig = null;
  function renderDone() {
    var ids = doneIds().filter(function (id) { return byId.has(id); });
    var sig = ids.join('\n') + '|' + questions.length;
    $('done-box').hidden = !ids.length;
    $('done-count').textContent = '(' + ids.length + ')';
    $('clear-done').disabled = !connected;
    if (sig === doneSig) return;
    doneSig = sig;
    var list = $('done-list');
    list.innerHTML = '';
    ids.forEach(function (id) {
      var q = byId.get(id);
      // Numbered as in the grouped list: "Audio 3".
      var n = questions.filter(function (x) { return x.type === q.type; }).indexOf(q) + 1;
      var li = document.createElement('li');
      li.className = 'qitem done';
      li.dataset.id = id;
      li.title = 'Click to open it again; ↩ moves it back to the list';
      li.innerHTML =
        '<span class="qicon">✓</span>' +
        '<span class="qtext"><div class="qcat">' + Highlight.escapeHtml([(Groups.NAME[q.type] || q.type) + ' ' + n, q.category].filter(Boolean).join(' · ')) + '</div>' +
        '<div class="qprompt">' + Highlight.escapeHtml(q.prompt || '(no prompt)') + '</div></span>' +
        '<button class="btn btn-small undo-done" type="button" title="Move back to the list">↩</button>';
      li.addEventListener('click', function () { requestSelect(id); });
      li.querySelector('.undo-done').addEventListener('click', function (e) {
        e.stopPropagation();
        send({ type: 'undoDone', id: id });
      });
      list.appendChild(li);
    });
  }

  $('done-btn').addEventListener('click', function () {
    this.blur();
    if (state && state.questionId) send({ type: 'markDone' });
  });
  $('clear-done').addEventListener('click', function () {
    if (confirm('Move all ' + doneIds().length + ' done questions back to the list?')) send({ type: 'clearDone' });
  });

  // ------------------------------------------------------------ tag filter

  var tagFilter = ''; // '' = all questions; otherwise a tag (letter case ignored)

  function tagKey() { return 'trivia.control.tag.' + ((state && state.activeSet) || ''); }

  function loadTagFilter() {
    try { tagFilter = localStorage.getItem(tagKey()) || ''; } catch (e) { tagFilter = ''; }
  }

  function matchesTag(q) {
    if (!tagFilter) return true;
    var want = tagFilter.toLowerCase();
    return (q.tags || []).some(function (t) { return t.toLowerCase() === want; });
  }

  /** Every tag in the set with how many questions have it, in first-seen order. */
  function allTags() {
    var seen = new Map();
    questions.forEach(function (q) {
      (q.tags || []).forEach(function (t) {
        var k = t.toLowerCase();
        if (seen.has(k)) seen.get(k).count++;
        else seen.set(k, { name: t, count: 1 });
      });
    });
    return Array.from(seen.values());
  }

  function renderTagFilter() {
    var tags = allTags();
    var sel = $('tag-filter');
    if (tagFilter && !tags.some(function (t) { return t.name.toLowerCase() === tagFilter.toLowerCase(); })) tagFilter = '';
    sel.hidden = !tags.length;
    sel.innerHTML = '';
    var all = document.createElement('option');
    all.value = '';
    all.textContent = 'All tags';
    sel.appendChild(all);
    tags.forEach(function (t) {
      var o = document.createElement('option');
      o.value = t.name;
      o.textContent = t.name + ' (' + t.count + ')';
      sel.appendChild(o);
    });
    var cur = tags.find(function (t) { return t.name.toLowerCase() === tagFilter.toLowerCase(); });
    sel.value = cur ? cur.name : '';
    sel.classList.toggle('on', !!tagFilter);
  }

  $('tag-filter').addEventListener('change', function () {
    tagFilter = this.value;
    try { if (tagFilter) localStorage.setItem(tagKey(), tagFilter); else localStorage.removeItem(tagKey()); } catch (e) { /* ignore */ }
    renderList();
    updateList();
  });

  // ------------------------------------------------------------ rendering

  // Groups the host folded away (by type), kept across reloads.
  var COLLAPSED_KEY = 'trivia.control.collapsed';
  var collapsed = (function () {
    try { var v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  })();
  function toggleGroup(type) {
    var i = collapsed.indexOf(type);
    if (i === -1) collapsed.push(type); else collapsed.splice(i, 1);
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed)); } catch (e) { /* ignore */ }
    updateList();
  }

  function renderList() {
    var list = $('list');
    list.innerHTML = '';
    renderTagFilter();
    Groups.group(questions).forEach(function (g) {
      var head = document.createElement('li');
      head.className = 'qgroup';
      head.dataset.type = g.type;
      head.title = 'Click to fold or unfold';
      head.innerHTML = '<span class="qg-arrow">▾</span><span class="qicon">' + g.icon + '</span>' +
        '<span class="qg-name">' + Highlight.escapeHtml(g.name) + '</span><span class="qg-count"></span>';
      head.addEventListener('click', function () { toggleGroup(g.type); });
      list.appendChild(head);
      g.items.forEach(function (it, n) { list.appendChild(listItem(it.q, n)); });
    });
  }

  function listItem(q, i) {
    var li = document.createElement('li');
    li.className = 'qitem';
    li.dataset.id = q.id;
    li.title = q.prompt;
    li.innerHTML =
      '<span class="qicon" aria-label="' + q.type + '">' + (TYPE_ICON[q.type] || '•') + '</span>' +
      '<span class="qtext"><div class="qcat">' + Highlight.escapeHtml((i + 1) + '. ' + (q.category || Groups.NAME[q.type] || q.type)) + '</div>' +
      '<div class="qprompt">' + Highlight.escapeHtml(q.prompt || '(no prompt)') + '</div>' +
      ((q.tags || []).length ? '<div class="qtags">' + q.tags.map(function (t) { return '<span class="tag">' + Highlight.escapeHtml(t) + '</span>'; }).join('') + '</div>' : '') +
      '</span>' +
      '<span class="qflags"></span>';
    li.dataset.type = q.type;
    li.hidden = !inList(q) && q.id !== (state && state.questionId);
    li.addEventListener('click', function () { requestSelect(q.id); });
    return li;
  }

  function updateList() {
    var liveId = state && state.questionId;
    var groupOpen = {};
    $('list').querySelectorAll('.qitem').forEach(function (li) {
      var q = byId.get(li.dataset.id);
      var isCur = li.dataset.id === liveId;
      var open = !q || inList(q);
      if (open) groupOpen[li.dataset.type] = (groupOpen[li.dataset.type] || 0) + 1;
      // The live question stays visible, even in a folded group.
      li.hidden = (!open || collapsed.indexOf(li.dataset.type) !== -1) && !isCur;
      li.classList.toggle('live', isCur);
      li.classList.toggle('pending', li.dataset.id === pendingId);
      var flags = '';
      if (isCur) flags += '<span class="badge badge-live">' + (state.stage === 'standby' ? 'SELECTED' : 'LIVE') + '</span>';
      if (isCur && isDone(li.dataset.id)) flags += '<span class="badge badge-done" title="Marked done earlier">DONE</span>';
      if (q && q.warnings.length) flags += '<span class="badge badge-warn" title="' + Highlight.escapeHtml(q.warnings.join('\n')) + '">⚠</span>';
      li.querySelector('.qflags').innerHTML = flags;
    });
    $('list').querySelectorAll('.qgroup').forEach(function (h) {
      var n = groupOpen[h.dataset.type] || 0;
      var folded = collapsed.indexOf(h.dataset.type) !== -1;
      h.hidden = !n && !h.parentNode.querySelector('.qitem.live[data-type="' + h.dataset.type + '"]');
      h.classList.toggle('folded', folded);
      h.querySelector('.qg-count').textContent = n;
    });
    // Count: the questions still to play (matching the filter), out of all.
    var open = questions.filter(inList).length;
    $('count').textContent = '(' + (open !== questions.length ? open + ' of ' : '') + questions.length + ')';
    renderDone();
    $('done-btn').disabled = !connected || !liveId;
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
        q.points != null ? (q.type === 'grid' ? 'up to ' : '') + q.points + ' pt' : null].filter(Boolean).join('  ·  ');
      $('cur-prompt').innerHTML = Highlight.render(q.prompt, q.highlights, state.highlights);
      $('cur-prompt').classList.remove('muted');
    } else {
      $('cur-meta').textContent = '';
      $('cur-prompt').textContent = 'Select a question from the list (or press ↓).';
      $('cur-prompt').classList.add('muted');
    }

    // Stage buttons
    // Video and audio questions: "Reveal answer" plays the reveal clip, and the answer text has
    // its own button, so either can be shown without the other.
    var clipQ = Clip.playable(q);
    var textShown = stage === 'answer' || (stage === 'full' && !!state.answerText);
    document.querySelectorAll('.stage').forEach(function (b) {
      var s = b.dataset.stage;
      var on = s === stage;
      var allowed = s === 'standby' || !!q;
      if (clipQ && s === 'answer') {
        on = stage === 'full';
        allowed = stage !== 'standby';
      } else if (s === 'text') {
        on = textShown;
        allowed = clipQ && stage !== 'standby';
      }
      b.classList.toggle('on', on);
      b.disabled = !canSend || !allowed;
      b.hidden = s === 'text' && !clipQ;
    });
    var revealBtn = document.querySelector('.stage[data-stage="answer"]');
    revealBtn.textContent = clipQ ? 'Reveal answer (clip)' : 'Reveal answer';
    revealBtn.title = clipQ ? 'Plays the reveal clip; the answer text stays hidden until you show it' : '';
    $('answer-text').querySelector('.label').textContent = textShown ? 'Hide answer text' : 'Show answer text';

    // Highlights
    var hl = $('highlights');
    var hasHl = !!(q && q.highlights.length);
    hl.disabled = !canSend || !hasHl;
    hl.setAttribute('aria-pressed', String(!!state.highlights));
    hl.querySelector('b').textContent = state.highlights ? 'on' : 'off';
    $('hl-note').textContent = q ? (hasHl ? q.highlights.join(', ') : 'No highlight phrases for this question') : '';

    renderImage(q, stage, canSend);
    renderGrid(q, stage, canSend);
    renderClues(q, stage, canSend);
    renderVideo(q, stage, canSend);
    renderBuzzer(q, stage, canSend);
    renderTeams(canSend);
    renderPrivate(q);
    renderPreview(q, stage);
    rumbleOnNewWinner();
    updateLocalAudio(q);
  }

  // ------------------------------------------------------------ teams + buzzers

  function team(id) {
    return (state && state.teams.find(function (t) { return t.id === id; })) || null;
  }

  function teamLabel(id) {
    var t = team(id);
    return t ? '<span class="swatch" style="background:' + t.color + '"></span>' + Highlight.escapeHtml(t.name) : '?';
  }

  function renderBuzzer(q, stage, canSend) {
    var b = state.buzzer;
    var st = $('buzz-status');
    var winner = team(b.winner);
    if (!state.teams.length) {
      st.textContent = 'Add teams below to use buzzers';
      st.className = 'buzz-status muted';
    } else if (winner) {
      st.innerHTML = teamLabel(winner.id) + ' buzzed first!';
      st.className = 'buzz-status winner';
      st.style.borderColor = winner.color;
    } else if (b.open) {
      st.textContent = 'Buzzers OPEN: waiting for a buzz…';
      st.className = 'buzz-status open';
      st.style.borderColor = '';
    } else {
      var r = b.result && team(b.result.teamId);
      st.innerHTML = r && b.result.kind === 'correct'
        ? 'Closed. ' + teamLabel(r.id) + ' answered correctly (+' + b.result.points + ')'
        : 'Buzzers closed';
      st.className = 'buzz-status';
      st.style.borderColor = '';
    }
    var first = b.order.length ? b.order[0].at : null;
    var order = b.order.map(function (o, i) {
      var tie = i > 0 ? o.at != null && o.at === first : b.order.length > 1 && b.order[1].at != null && b.order[1].at === first;
      return '<li>' + teamLabel(o.teamId) + (i === 0 ? ' <span class="muted small">first</span>' : delta(o.at, first)) +
        (tie ? ' <span class="tie">tie: same instant</span>' : '') + '</li>';
    });
    b.lockedOut.forEach(function (id) { order.push('<li class="muted">' + teamLabel(id) + ': wrong, locked out</li>'); });
    $('buzz-order').innerHTML = order.join('');
    $('buzz-hint').hidden = !b.order.length;

    $('buzz-toggle').querySelector('.label').textContent = b.open ? 'Close buzzers' : 'Open buzzers';
    $('buzz-toggle').disabled = !canSend || !q || !state.teams.length;
    $('judge-correct').disabled = !canSend || !winner;
    $('judge-wrong').disabled = !canSend || !winner;
    $('buzz-reset').disabled = !canSend || !(b.winner || b.order.length || b.lockedOut.length || b.result);
    $('auto-open').checked = !!state.settings.autoOpenBuzzers;
    $('auto-open').disabled = !canSend;
    var secs = $('answer-seconds');
    if (document.activeElement !== secs) secs.value = state.settings.answerSeconds != null ? state.settings.answerSeconds : 5;
    secs.disabled = !canSend;
    renderAnswerTimer();
    var pts = judgePoints(q);
    ['correct', 'wrong'].forEach(function (kind) {
      var box = $(kind + '-points');
      box.disabled = !canSend || !q;
      box.placeholder = q ? String(pts[kind + 'Default']) : '';
      if (document.activeElement !== box) box.value = q ? String(pts[kind]) : '';
      box.classList.toggle('edited', q && pointEdits[kind] != null && pointEdits[kind] !== pts[kind + 'Default']);
    });
    $('judge-correct').lastChild.textContent = 'Correct (' + signed(pts.correct) + ')';
    $('judge-wrong').lastChild.textContent = pts.wrong ? 'Wrong (' + signed(-pts.wrong) + ')' : 'Wrong';
  }

  // ------------------------------------------------- points for this judgement
  // The boxes under Correct / Wrong start at the question's points and penalty. A typed
  // value is used until another question is selected; an empty box means the question's.

  var pointEdits = { qid: null, correct: null, wrong: null };

  function judgePoints(q) {
    var id = q ? q.id : null;
    if (pointEdits.qid !== id) pointEdits = { qid: id, correct: null, wrong: null };
    var correctDefault = q ? currentPoints(q) : 0;
    var wrongDefault = q && typeof q.penalty === 'number' ? q.penalty : 0;
    return {
      correctDefault: correctDefault,
      wrongDefault: wrongDefault,
      correct: pointEdits.correct != null ? pointEdits.correct : correctDefault,
      wrong: pointEdits.wrong != null ? pointEdits.wrong : wrongDefault,
    };
  }

  function signed(n) { return (n < 0 ? '−' + -n : '+' + n); }

  function judge(result) {
    var pts = judgePoints(current());
    send({ type: 'judge', result: result, points: result === 'correct' ? pts.correct : pts.wrong });
  }

  ['correct', 'wrong'].forEach(function (kind) {
    var box = $(kind + '-points');
    box.addEventListener('input', function () {
      judgePoints(current());
      var v = box.value.trim();
      var n = v === '' ? null : Number(v);
      if (n !== null && !isFinite(n)) return;
      if (kind === 'wrong' && n !== null) n = Math.abs(n);
      pointEdits[kind] = n;
      render();
    });
    box.addEventListener('keydown', function (e) {
      // Enter judges with these points, if a team is answering; Esc leaves the box.
      if (e.key === 'Enter') { e.preventDefault(); box.blur(); if (!$('judge-' + kind).disabled) judge(kind); }
      else if (e.key === 'Escape') { e.preventDefault(); box.blur(); }
    });
    box.addEventListener('blur', function () { render(); });
  });

  /** Gap behind the first buzz: "+31 ms" for close calls, "+2.4 s" for later ones. */
  function delta(at, first) {
    if (at == null || first == null) return '';
    var ms = Math.max(0, at - first);
    var text = ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s';
    return ' <span class="muted small">+' + text + '</span>';
  }

  var teamRowsKey = '';
  function renderTeams(canSend) {
    var list = $('teams');
    var teams = state.teams;
    if (window.Controllers) Controllers.prune(teams.map(function (t) { return t.id; }));
    var key = teams.map(function (t) { return t.id; }).join(',');
    if (key !== teamRowsKey) {
      teamRowsKey = key;
      list.innerHTML = '';
      teams.forEach(function (t) { list.appendChild(buildTeamRow(t.id)); });
    }
    $('teams-head').hidden = !teams.length;
    var pairing = window.Controllers && Controllers.pairingTeam();
    teams.forEach(function (t, i) {
      var row = list.querySelector('[data-id="' + t.id + '"]');
      if (!row) return;
      row.querySelector('.bar').style.background = t.color;
      var input = row.querySelector('input.name');
      if (document.activeElement !== input) input.value = t.name;
      input.title = 'Team ' + (i + 1) + ' (number key ' + (i < 9 ? i + 1 : '–') + '). Click to rename';
      row.querySelector('.score').textContent = fmtScore(t.score);
      row.classList.toggle('winner', state.buzzer.winner === t.id);
      row.classList.toggle('locked', state.buzzer.lockedOut.indexOf(t.id) !== -1);
      row.classList.toggle('pairing', pairing === t.id);
      var ps = window.Controllers ? Controllers.status(t.id) : { paired: false };
      var padEl = row.querySelector('.pad-name');
      if (!ps.paired) { padEl.textContent = 'No controller'; padEl.className = 'pad-name muted'; }
      else if (ps.connected) { padEl.textContent = '🎮 ' + ps.name; padEl.className = 'pad-name pad-ok'; }
      else { padEl.textContent = '🎮 ' + ps.name + ': press a button'; padEl.className = 'pad-name pad-warn'; }
      padEl.title = ps.paired && !ps.connected
        ? 'Not seen yet. Browsers only see a controller after one of its buttons is pressed. If it was unplugged, pair it again.'
        : ps.paired ? ps.name : '';
      var noRumble = row.querySelector('.no-rumble');
      noRumble.hidden = !(ps.connected && ps.rumble === false);
      var pairBtn = row.querySelector('.pair');
      pairBtn.textContent = pairing === t.id ? 'Cancel' : ps.paired ? 'Re-pair' : 'Pair';
      pairBtn.disabled = !window.Controllers || !Controllers.supported;
      row.querySelector('.unpair').hidden = !ps.paired;
      row.querySelectorAll('.score-btn, .remove').forEach(function (b) { b.disabled = !canSend; });
    });
    var banner = $('pair-banner');
    if (pairing && team(pairing)) {
      banner.hidden = false;
      banner.innerHTML = 'Press any button on the controller for ' + teamLabel(pairing) + '. (<kbd>Esc</kbd> to cancel)';
    } else {
      banner.hidden = true;
    }
    var sup = $('pad-support');
    if (!window.Controllers || !Controllers.supported) sup.textContent = 'Controllers are not supported in this browser';
    else {
      var n = Controllers.connectedCount();
      sup.textContent = n ? n + ' controller' + (n === 1 ? '' : 's') + ' detected' : 'No controllers detected yet (press a button on one)';
    }
    renderPadDetails();
  }

  function renderPadDetails() {
    var box = $('pad-details');
    var list = window.Controllers && Controllers.supported ? Controllers.details() : [];
    var sig = JSON.stringify(list) + '|' + state.teams.map(function (t) { return t.id + t.name; }).join(',');
    if (sig === box.dataset.sig) return;
    box.dataset.sig = sig;
    var rows = $('pad-details-rows');
    rows.innerHTML = '';
    if (!list.length) {
      rows.innerHTML = '<tr><td colspan="7" class="muted">No controllers detected yet (press a button on one)</td></tr>';
    }
    list.forEach(function (d) {
      var tr = document.createElement('tr');
      var cells = [
        String(d.index),
        d.name,
        d.vendor ? d.vendor + ':' + d.product : '–',
        d.mapping === 'standard' ? 'standard' : (d.mapping || 'non-standard'),
        d.rumble ? 'yes' : 'no',
        d.teamId ? teamLabel(d.teamId) : '–',
      ];
      cells.forEach(function (text, i) {
        var td = document.createElement('td');
        if (i === 5) td.innerHTML = text; // teamLabel is escaped markup
        else td.textContent = text;
        if (i === 4) td.className = d.rumble ? 'pad-ok' : 'pad-warn';
        tr.appendChild(td);
      });
      var td = document.createElement('td');
      if (d.rumble) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-small test-rumble';
        b.textContent = 'Test rumble';
        b.dataset.index = d.index;
        td.appendChild(b);
      }
      tr.appendChild(td);
      rows.appendChild(tr);
    });
    $('pad-raw').textContent = list.length
      ? list.map(function (d) { return d.index + ': ' + d.id + '  [' + d.buttons + ' buttons, ' + d.axes + ' axes]'; }).join('\n')
      : '(none)';
  }

  function fmtScore(n) {
    return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
  }

  function buildTeamRow(id) {
    var li = document.createElement('li');
    li.className = 'team';
    li.dataset.id = id;
    li.innerHTML =
      '<span class="bar"></span>' +
      '<input class="name" type="text" maxlength="40" aria-label="Team name">' +
      '<span class="score-box" title="Score. Use − / + to correct it by hand"><button class="btn score-btn minus" type="button" title="Subtract 1 point">−</button>' +
      '<span class="score">0</span>' +
      '<button class="btn score-btn plus" type="button" title="Add 1 point">+</button></span>' +
      '<span class="pad"><span class="pad-name"></span>' +
      '<span class="no-rumble" hidden title="This browser does not offer rumble for this controller, so it will not vibrate when this team buzzes first. Try a USB cable instead of Bluetooth. See Controller details below.">no rumble</span></span>' +
      '<span class="team-actions">' +
      '<button class="btn btn-small pair" type="button">Pair</button>' +
      '<button class="btn btn-small unpair" type="button" title="Forget this controller">Unpair</button>' +
      '<button class="btn btn-small remove" type="button">Remove</button></span>';
    var input = li.querySelector('input.name');
    function commitName() {
      var t = team(id);
      if (t && input.value.trim() && input.value.trim() !== t.name) send({ type: 'renameTeam', id: id, name: input.value });
      else if (t) input.value = t.name;
    }
    input.addEventListener('change', commitName);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { input.blur(); }
      if (e.key === 'Escape') { var t = team(id); if (t) input.value = t.name; input.blur(); }
    });
    li.querySelector('.minus').addEventListener('click', function (e) { e.currentTarget.blur(); send({ type: 'adjustScore', id: id, delta: -1 }); });
    li.querySelector('.plus').addEventListener('click', function (e) { e.currentTarget.blur(); send({ type: 'adjustScore', id: id, delta: 1 }); });
    li.querySelector('.pair').addEventListener('click', function (e) {
      e.currentTarget.blur();
      if (Controllers.pairingTeam() === id) Controllers.cancelPair(); else Controllers.pair(id);
      render();
    });
    li.querySelector('.unpair').addEventListener('click', function (e) {
      e.currentTarget.blur();
      Controllers.unpair(id);
      render();
    });
    var removeBtn = li.querySelector('.remove');
    var removeTimer = null;
    removeBtn.addEventListener('click', function (e) {
      e.currentTarget.blur();
      // Two clicks: removing a team also removes its score.
      if (removeBtn.dataset.armed) {
        clearTimeout(removeTimer);
        send({ type: 'removeTeam', id: id });
        Controllers.unpair(id);
        return;
      }
      removeBtn.dataset.armed = '1';
      removeBtn.textContent = 'Really remove?';
      removeTimer = setTimeout(function () { delete removeBtn.dataset.armed; removeBtn.textContent = 'Remove'; }, 3000);
    });
    return li;
  }

  function flashTeam(teamId) {
    var row = $('teams').querySelector('[data-id="' + teamId + '"]');
    if (!row) return;
    row.classList.add('flash');
    setTimeout(function () { row.classList.remove('flash'); }, 350);
  }

  var lastWinner = null;
  function rumbleOnNewWinner() {
    var w = state.buzzer.winner;
    if (w && w !== lastWinner && window.Controllers) Controllers.rumble(w);
    lastWinner = w;
  }

  function buzzTeam(teamId, at) {
    if (!teamId || !team(teamId)) return;
    flashTeam(teamId);
    send({ type: 'buzz', teamId: teamId, at: at }).then(function (ack) {
      // A buzz while closed/locked is a normal no-op, not an error worth a toast.
      return ack;
    });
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
    var gridOn = !!state.grid;
    $('thumb-btn').disabled = !canSend || !ok || gridOn;
    $('thumb-btn').classList.toggle('on', state.imageShown);
    $('show-image').disabled = !canSend || !ok || state.imageShown || gridOn;
    $('hide-image').disabled = !canSend || !state.imageShown;
    // Grid reveal switch: on only before the picture is on the TV, off only while no tile is open.
    var gb = $('image-grid');
    gb.classList.toggle('on', gridOn);
    gb.setAttribute('aria-pressed', String(gridOn));
    gb.querySelector('b').textContent = gridOn ? 'on' : 'off';
    var why = !ok ? 'Image file missing' : stage === 'answer' ? 'The answer is showing' :
      gridOn ? (state.grid.reveals.length ? 'Tiles are open: Cover all first to switch the grid off' : '') :
      state.imageShown ? 'The picture is already on the TV: hide it first' : '';
    gb.disabled = !canSend || !!why;
    gb.title = why || (gridOn ? 'Show the picture normally instead' : 'Cover the picture and uncover it tile by tile (normal points)');
    var st = $('image-status');
    if (!ok) { st.textContent = 'Image file missing: see warnings'; st.className = 'status-line status-error'; }
    else if (gridOn) { st.textContent = 'Grid reveal on: uncover tiles below'; st.className = 'status-line status-ok'; }
    else if (state.imageShown && stage !== 'standby') { st.textContent = 'Full image is on the TV'; st.className = 'status-line status-ok'; }
    else { st.textContent = 'Not shown on the TV'; st.className = 'status-line muted'; }
  }

  /** Points a correct answer earns right now (grid questions lose value as tiles open). */
  var DEFAULT_POINTS = 5; // same as server/teams.js
  function currentPoints(q) {
    if (q && q.type === 'grid') return Grid.value(q, gridState(q).reveals.length);
    if (q && q.type === 'clues') return Clues.value(q, state.cluesShown, DEFAULT_POINTS);
    return q && q.points != null ? q.points : DEFAULT_POINTS;
  }

  function gridState(q) {
    return state.grid || Grid.initial(q);
  }

  // ------------------------------------------------------------ grid reveal

  var gridImg = new Image();
  gridImg.onload = function () { drawBoard(); drawPreviewGrid(); };
  var board = { box: null, hover: -1, enabled: false };

  (function fillSizeSelects() {
    ['grid-cols', 'grid-rows'].forEach(function (id) {
      var sel = $(id);
      for (var n = Grid.MIN; n <= Grid.MAX; n++) {
        var o = document.createElement('option');
        o.value = n; o.textContent = n;
        sel.appendChild(o);
      }
    });
  })();

  // ------------------------------------------------------------ picture clues

  var cluesBuiltFor = null;
  var pvCluesBuiltFor = null;

  function clueThumb(c, i) {
    var el = document.createElement('div');
    el.className = 'clue-thumb';
    if (c.thumbUrl) {
      var img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = c.thumbUrl;
      el.appendChild(img);
    } else {
      el.classList.add('missing');
      el.textContent = '⚠';
    }
    var num = document.createElement('span');
    num.className = 'clue-num';
    num.textContent = String(i + 1);
    el.appendChild(num);
    if (c.caption) el.title = c.caption;
    return el;
  }

  function renderClues(q, stage, canSend) {
    var card = $('clues-card');
    card.hidden = !(q && q.type === 'clues');
    if (card.hidden) return;
    var list = q.clues || [];
    var strip = $('clues-strip');
    var key = q.id + '|' + list.map(function (c) { return c.thumbUrl + '#' + c.caption; }).join('|');
    if (cluesBuiltFor !== key) {
      cluesBuiltFor = key;
      strip.innerHTML = '';
      list.forEach(function (c, i) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'clue-btn';
        b.appendChild(clueThumb(c, i));
        var cap = document.createElement('span');
        cap.className = 'clue-cap';
        cap.textContent = c.caption || ' ';
        b.appendChild(cap);
        b.addEventListener('click', function () {
          b.blur();
          var shownNow = Clues.clampShown(current(), state.cluesShown);
          send({ type: 'cluesShow', count: i < shownNow ? i : i + 1 });
        });
        strip.appendChild(b);
      });
    }
    var n = list.length;
    var shown = Clues.clampShown(q, state.cluesShown);
    var b = state.buzzer;
    var answering = !!b.winner;
    var revealed = stage === 'answer';
    var frozen = !canSend || answering || revealed;
    Array.prototype.forEach.call(strip.children, function (btn, i) {
      btn.classList.toggle('on', i < shown || revealed);
      btn.disabled = frozen;
    });
    var st = $('clues-status');
    if (!n) { st.textContent = 'No pictures yet: add them in the editor'; st.className = 'status-line status-error'; }
    else if (revealed) { st.textContent = 'Answer revealed: all ' + n + ' pictures and captions are showing'; st.className = 'status-line status-ok'; }
    else if (answering) { st.textContent = 'Pictures frozen while ' + (team(b.winner) ? team(b.winner).name : 'a team') + ' answers. Judge the buzz first.'; st.className = 'status-line status-warn'; }
    else { st.textContent = shown + ' of ' + n + ' pictures showing'; st.className = 'status-line muted'; }
    var pts = Clues.value(q, shown, DEFAULT_POINTS);
    $('clues-value').textContent = 'Worth ' + pts + (pts === 1 ? ' point' : ' points') + ' now';
    $('clues-value').title = q.pointsPerClue
      ? '−' + q.pointsPerClue + ' per picture after the first, minimum ' + q.minPoints
      : 'Fixed points (set "points lost per picture" in the editor to make it drop)';
    $('clues-next').disabled = frozen || shown >= n;
    $('clues-hide').disabled = frozen || !shown;
    $('clues-all').disabled = frozen || shown >= n;
  }

  function renderPreviewClues(q, stage) {
    var box = $('pv-clues');
    var isClues = !!q && q.type === 'clues';
    box.hidden = !isClues;
    if (!isClues) { pvCluesBuiltFor = null; return; }
    var list = q.clues || [];
    var key = q.id + '|' + list.map(function (c) { return c.thumbUrl; }).join('|');
    if (pvCluesBuiltFor !== key) {
      pvCluesBuiltFor = key;
      box.innerHTML = '';
      list.forEach(function (c, i) { box.appendChild(clueThumb(c, i)); });
    }
    var shown = stage === 'answer' ? list.length : Clues.clampShown(q, state.cluesShown);
    Array.prototype.forEach.call(box.children, function (el, i) { el.classList.toggle('on', i < shown); });
  }

  onClick('image-grid', function () { send({ type: 'gridMode', on: !state.grid }); });
  onClick('clues-next', function () { send({ type: 'cluesNext' }); });
  onClick('clues-hide', function () { send({ type: 'cluesHide' }); });
  onClick('clues-all', function () { send({ type: 'cluesAll' }); });

  function loadGridImage(q) {
    var want = q && (q.type === 'grid' || q.type === 'image') && q.media && q.media.url ? q.media.url : '';
    if ((gridImg.getAttribute('src') || '') !== want) {
      if (want) gridImg.src = want; else gridImg.removeAttribute('src');
    }
  }

  function renderGrid(q, stage, canSend) {
    var card = $('grid-card');
    card.hidden = !Grid.on(q, state);
    loadGridImage(q);
    if (card.hidden) return;
    var g = gridState(q);
    var ok = !!(q.media && q.media.url);
    var b = state.buzzer;
    var answering = !!b.winner;
    var revealed = stage === 'answer';
    board.enabled = canSend && ok && !answering && !revealed;
    var open = Grid.openCells(g).length;
    var total = g.cols * g.rows;

    var st = $('grid-status');
    if (!ok) { st.textContent = 'Image file missing: see warnings'; st.className = 'status-line status-error'; }
    else if (revealed) { st.textContent = 'Answer revealed: the whole picture is showing'; st.className = 'status-line status-ok'; }
    else if (answering) { st.textContent = 'Tiles frozen while ' + (team(b.winner) ? team(b.winner).name : 'a team') + ' answers. Judge the buzz first.'; st.className = 'status-line status-warn'; }
    else { st.textContent = open + ' of ' + total + ' tiles open · ' + g.reveals.length + ' uncovered so far'; st.className = 'status-line muted'; }

    var pts = currentPoints(q);
    if (q.type === 'grid') {
      $('grid-value').textContent = 'Worth ' + pts + (pts === 1 ? ' point' : ' points') + ' now';
      $('grid-value').title = 'Starts at ' + q.points + ', −' + q.pointsPerTile + ' per tile after the first, minimum ' + q.minPoints;
    } else {
      $('grid-value').textContent = 'Worth ' + pts + (pts === 1 ? ' point' : ' points');
      $('grid-value').title = 'Image question: normal points, however many tiles are open';
    }

    document.querySelectorAll('.grid-preset').forEach(function (btn) {
      btn.classList.toggle('on', Number(btn.dataset.cols) === g.cols && Number(btn.dataset.rows) === g.rows);
      btn.disabled = !canSend;
    });
    $('grid-cols').value = g.cols; $('grid-rows').value = g.rows;
    $('grid-cols').disabled = $('grid-rows').disabled = !canSend;
    $('grid-random').disabled = !board.enabled || open === total;
    $('grid-undo').disabled = !canSend || !g.reveals.length;
    $('grid-cover').disabled = !canSend || !g.reveals.length;
    $('grid-board').classList.toggle('frozen', !board.enabled);
    drawBoard();
  }

  function drawBoard() {
    var q = current();
    if (!Grid.on(q, state) || $('grid-card').hidden) return;
    var g = gridState(q);
    var canvas = $('grid-board');
    // Host view: the picture shows through the covers so you can pick a good tile.
    board.box = Grid.draw(canvas, {
      image: gridImg.complete && gridImg.naturalWidth ? gridImg : null,
      cols: g.cols, rows: g.rows, reveals: g.reveals,
      cover: state.stage === 'answer' ? 0.25 : 0.62,
      numberColor: '#c9d4e3',
    });
    if (board.box && board.enabled && board.hover >= 0 && board.hover < g.cols * g.rows) {
      var r = Grid.cellRect(g.cols, g.rows, board.hover);
      if (!Grid.covered(r, g.reveals)) {
        var ctx = canvas.getContext('2d');
        ctx.strokeStyle = '#ffd54a';
        ctx.lineWidth = 3;
        ctx.strokeRect(board.box.x + r.x * board.box.w + 1.5, board.box.y + r.y * board.box.h + 1.5,
          r.w * board.box.w - 3, r.h * board.box.h - 3);
      }
    }
  }

  function drawPreviewGrid() {
    var q = current();
    var c = $('pv-grid');
    if (!Grid.on(q, state) || c.hidden) return;
    var g = gridState(q);
    Grid.draw(c, {
      image: gridImg.complete && gridImg.naturalWidth ? gridImg : null,
      cols: g.cols, rows: g.rows, reveals: g.reveals,
      cover: state.stage === 'answer' ? 0 : 1,
    });
  }

  function boardPoint(e) {
    var rect = $('grid-board').getBoundingClientRect();
    var g = gridState(current());
    return Grid.hitTest(board.box, g.cols, g.rows, e.clientX - rect.left, e.clientY - rect.top);
  }

  $('grid-board').addEventListener('mousemove', function (e) {
    var q = current();
    if (!Grid.on(q, state)) return;
    var i = boardPoint(e);
    if (i !== board.hover) { board.hover = i; drawBoard(); }
    $('grid-board').style.cursor = board.enabled && i >= 0 ? 'pointer' : '';
  });
  $('grid-board').addEventListener('mouseleave', function () { board.hover = -1; drawBoard(); });
  $('grid-board').addEventListener('click', function (e) {
    var q = current();
    if (!Grid.on(q, state) || !board.enabled) return;
    var i = boardPoint(e);
    if (i >= 0) send({ type: 'gridReveal', index: i });
  });

  function revealRandomTile() {
    var q = current();
    if (!Grid.on(q, state)) return;
    var g = gridState(q);
    var closed = [];
    for (var i = 0; i < g.cols * g.rows; i++) if (!Grid.covered(Grid.cellRect(g.cols, g.rows, i), g.reveals)) closed.push(i);
    if (closed.length) send({ type: 'gridReveal', index: closed[Math.floor(Math.random() * closed.length)] });
  }

  document.querySelectorAll('.grid-preset').forEach(function (btn) {
    btn.addEventListener('click', function () {
      btn.blur();
      send({ type: 'gridSize', cols: Number(btn.dataset.cols), rows: Number(btn.dataset.rows) });
    });
  });
  ['grid-cols', 'grid-rows'].forEach(function (id) {
    $(id).addEventListener('change', function () {
      send({ type: 'gridSize', cols: Number($('grid-cols').value), rows: Number($('grid-rows').value) });
      $(id).blur();
    });
  });

  if (window.ResizeObserver) {
    new ResizeObserver(function () { drawBoard(); }).observe($('grid-board'));
    new ResizeObserver(function () { drawPreviewGrid(); }).observe($('pv-grid'));
  }

  function renderVideo(q, stage, canSend) {
    var card = $('video-card');
    card.hidden = !Clip.playable(q);
    if (card.hidden) return;
    var ok = !!Clip.sourceOf(q);
    var isAudio = q.type === 'audio';
    var yt = q.source === 'youtube';
    $('video-title').textContent = (isAudio ? 'Audio' : 'Video') + (yt ? ' · YouTube' : '') +
      (q.reveal ? ' · own reveal video' + (q.reveal.kind === 'youtube' ? ' (YouTube)' : '') : '');
    var nowWhere = Clip.playsOn(q, state.video.mode);
    $('video-where').textContent = isAudio
      ? (q.revealOnTv ? 'Plays on this laptop; the reveal clip plays on the TV' : 'Plays on this laptop, not on the TV')
      : 'Plays on the TV';
    $('ctl-audio').hidden = !isAudio;
    $('playfull').lastChild.textContent = isAudio && q.revealOnTv ? 'Play reveal on the TV' : isAudio ? 'Play reveal clip' : 'Play full clip';
    var v = state.video;
    var pb = state.playback || {};
    $('replay').disabled = !canSend || !ok;
    var nSeg = Clip.segments(q);
    var seg = v.segment || 0;
    $('replay').querySelector('.label').textContent = nSeg > 1 ? 'Replay segment ' + (seg + 1) : 'Replay question clip';
    renderSegments(q, nSeg, seg, canSend && ok);
    $('playpause').disabled = !canSend || !ok || stage === 'standby';
    $('playpause').querySelector('.label').textContent = v.playing ? 'Pause' : 'Play';
    $('playfull').disabled = !canSend || !ok || stage === 'standby';

    var st = $('video-status');
    var cls = 'status-line';
    var text;
    if (!ok) {
      text = 'Video file missing: see warnings'; cls += ' status-error';
    } else if (nowWhere === 'display' && state.displays === 0) {
      text = 'No display connected: nothing is playing'; cls += ' status-warn';
    } else if (nowWhere === 'control' && !soundHere) {
      text = 'Sound is off on this page (see the checkbox above); another device must play it'; cls += ' status-warn';
    } else {
      var modeName = (pb.mode || v.mode) === 'full' ? 'Reveal clip' : nSeg > 1 ? 'Segment ' + (seg + 1) + ' of ' + nSeg : 'Question clip';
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
    var range = (pb.mode || v.mode) === 'full' ? q.revealClip : Clip.segmentClip(q, seg);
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
    var whole = isAudio ? 'whole track' : 'whole video';
    $('video-clips').textContent = 'Question clip ' + (clipText(q.questionClip) || whole) +
      (nSeg > 1 ? '   ·   ' + (nSeg - 1) + ' more segment' + (nSeg > 2 ? 's' : '') : '') +
      '   ·   Reveal ' + (clipText(q.revealClip) || whole);
  }

  /** Question segments (questionClip + extraClips): one button each, the playing one lit. */
  var segBuiltFor = null;
  function renderSegments(q, n, seg, enabled) {
    $('seg-row').hidden = n < 2;
    if (n < 2) { segBuiltFor = null; return; }
    var box = $('seg-buttons');
    var key = q.id + '|' + JSON.stringify([q.questionClip, q.extraClips]);
    if (segBuiltFor !== key) {
      segBuiltFor = key;
      box.innerHTML = '';
      for (var i = 0; i < n; i++) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-small seg-btn';
        b.dataset.index = i;
        var c = Clip.segmentClip(q, i);
        b.innerHTML = '<b>' + (i + 1) + '</b> <span class="muted">' + Highlight.escapeHtml(clipText(c) || 'whole') + '</span>';
        b.title = 'Play segment ' + (i + 1);
        b.addEventListener('click', function () { this.blur(); send({ type: 'playSegment', index: Number(this.dataset.index) }); });
        box.appendChild(b);
      }
    }
    var inQuestion = state.video.mode === 'question';
    Array.prototype.forEach.call(box.children, function (b, i) {
      b.classList.toggle('on', inQuestion && i === seg);
      b.classList.toggle('played', i < seg);
      b.disabled = !enabled;
    });
    $('seg-next').disabled = !enabled || seg >= n - 1;
  }
  onClick('seg-next', function () { send({ type: 'nextSegment' }); });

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
      $('pv-answer').innerHTML = stage === 'answer' || (stage === 'full' && state.answerText)
        ? Highlight.render(q.answer, q.highlights, state.highlights) : '';
      var pvg = $('pv-grid');
      pvg.hidden = !Grid.on(q, state);
      drawPreviewGrid();
      renderPreviewClues(q, stage);
      var pvv = $('pv-video');
      pvv.hidden = !Clip.playable(q);
      if (Clip.playable(q)) {
        var pb = state.playback || {};
        var onTv = Clip.playsOn(q, state.video.mode) === 'display';
        pvv.textContent = (onTv ? '🎬 ' : '🎵 listening screen · sound on laptop · ') +
          ((pb.mode || state.video.mode) === 'full' ? 'reveal clip'
            : Clip.segments(q) > 1 ? 'segment ' + ((state.video.segment || 0) + 1) : 'question clip') +
          ' · ' + (pb.status || 'idle') + ' ' + fmt(pb.time);
      }
    }
    var pvb = $('pv-buzz');
    var w = team(state.buzzer.winner);
    var res = state.buzzer.result;
    if (!standby && w) {
      pvb.hidden = false; pvb.style.background = w.color;
      pvb.innerHTML = '<span class="pvb-name"></span><span class="pvb-time"></span>';
      pvb.querySelector('.pvb-name').textContent = w.name + ' buzzed!';
      renderAnswerTimer();
    } else if (!standby && res && res.kind === 'correct' && team(res.teamId)) {
      pvb.hidden = false; pvb.style.background = '#1f7a45'; pvb.textContent = '✔ ' + team(res.teamId).name + ' +' + res.points;
    } else {
      pvb.hidden = true;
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
      var s = b.dataset.stage;
      var q = state && state.questionId ? byId.get(state.questionId) : null;
      if (s === 'text') send({ type: 'answerText' });
      else if (s === 'answer' && Clip.playable(q)) send({ type: 'playFull' });
      else send({ type: 'stage', stage: s });
    });
  });
  onClick('highlights', function () { send({ type: 'toggleHighlights' }); });
  onClick('thumb-btn', function () { send({ type: 'showImage' }); });
  onClick('show-image', function () { send({ type: 'showImage' }); });
  onClick('hide-image', function () { send({ type: 'hideImage' }); });
  onClick('grid-random', revealRandomTile);
  onClick('grid-undo', function () { send({ type: 'gridUndo' }); });
  onClick('grid-cover', function () { send({ type: 'gridCoverAll' }); });
  onClick('replay', function () { send({ type: 'replayClip' }); });
  onClick('playpause', function () { send({ type: 'playPause' }); });
  onClick('playfull', function () { send({ type: 'playFull' }); });
  onClick('prev-q', function () { requestSelect(neighbour(-1)); });
  onClick('next-q', function () { requestSelect(neighbour(1)); });
  onClick('buzz-toggle', function () { send({ type: 'buzzerToggle' }); });
  onClick('judge-correct', function () { judge('correct'); });
  onClick('judge-wrong', function () { judge('wrong'); });
  onClick('buzz-reset', function () { send({ type: 'buzzerReset' }); });
  // Answer timer: counts down locally between state updates.
  var answerTick = null;
  function renderAnswerTimer() {
    var b = state && state.buzzer;
    var t = b && b.winner ? b.timer : null;
    var box = $('answer-timer');
    if (!t) { box.hidden = true; clearInterval(answerTick); answerTick = null; return; }
    var ms = AnswerTimer.remaining(t);
    var up = ms <= 0;
    box.hidden = false;
    box.querySelector('.at-num').textContent = up ? "Time's up" : AnswerTimer.label(ms) + 's';
    // Also next to the team's name in the top right of the TV preview.
    var pvt = document.querySelector('#pv-buzz .pvb-time');
    if (pvt) { pvt.textContent = up ? "time's up" : AnswerTimer.label(ms) + 's'; pvt.classList.toggle('up', up); }
    box.querySelector('.at-bar i').style.transform = 'scaleX(' + AnswerTimer.fraction(t, ms) + ')';
    box.classList.toggle('up', up);
    box.classList.toggle('low', !up && ms <= 2000);
    if (!up && !answerTick) answerTick = setInterval(renderAnswerTimer, 100);
    if (up) { clearInterval(answerTick); answerTick = null; }
  }

  function sendAnswerSeconds() {
    var el = $('answer-seconds');
    var v = el.value.trim() === '' ? NaN : Number(el.value);
    if (!isFinite(v) || v < 0) { el.value = state.settings.answerSeconds; return; }
    send({ type: 'setAnswerSeconds', seconds: Math.min(600, Math.round(v)) });
  }
  $('answer-seconds').addEventListener('change', sendAnswerSeconds);
  $('answer-seconds').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { sendAnswerSeconds(); e.target.blur(); }
  });

  $('auto-open').addEventListener('change', function (e) { send({ type: 'setAutoOpenBuzzers', on: e.target.checked }); });
  $('add-team').addEventListener('submit', function (e) {
    e.preventDefault();
    var input = $('team-name');
    send({ type: 'addTeam', name: input.value });
    input.value = '';
  });
  var resetArmed = null;
  onClick('reset-scores', function () {
    var btn = $('reset-scores');
    if (resetArmed) {
      clearTimeout(resetArmed); resetArmed = null; btn.textContent = 'Reset scores';
      send({ type: 'resetScores' });
      return;
    }
    btn.textContent = 'Click again to reset ALL scores';
    resetArmed = setTimeout(function () { resetArmed = null; btn.textContent = 'Reset scores'; }, 3000);
  });

  $('pad-details-rows').addEventListener('click', function (e) {
    var b = e.target.closest('.test-rumble');
    if (b && window.Controllers) { b.blur(); Controllers.rumbleSlot(Number(b.dataset.index)); }
  });

  if (window.Controllers) {
    Controllers.start({
      onPress: function (teamId, press) {
        if (teamId) buzzTeam(teamId, press.at);
      },
      onPaired: function (teamId) {
        flashTeam(teamId);
        render();
      },
      onChange: function () { render(); },
    });
  }

  // ------------------------------------------------------------ audio on this page

  var SOUND_KEY = 'trivia.control.soundHere';
  var soundHere = (function () {
    try {
      var v = localStorage.getItem(SOUND_KEY);
      if (v !== null) return v === '1';
    } catch (e) { /* ignore */ }
    // Default: the laptop running the server plays the sound; other devices don't.
    return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  })();
  $('sound-here').checked = soundHere;
  $('sound-here').addEventListener('change', function () {
    soundHere = $('sound-here').checked;
    try { localStorage.setItem(SOUND_KEY, soundHere ? '1' : '0'); } catch (e) { /* ignore */ }
    render();
  });

  var ctlMedia = $('ctl-media');
  var audioDriver = ClipDriver.create({
    where: 'control',
    filePlayer: Players.createFilePlayer(ctlMedia),
    youtubePlayer: function () { return Players.createYouTubePlayer($('ctl-yt'), { controls: false }); },
    report: function (payload) { if (soundHere) conn.socket.emit('playback', payload); },
    onShow: function (kind) {
      $('ctl-yt').hidden = kind !== 'youtube';
      ctlMedia.hidden = kind !== 'file';
      showAudioIcon();
    },
    mutedHint: 'Playing muted: click anywhere on /control once to enable sound',
  });

  // The 🎵 icon stands in for a picture: shown for audio-only files, hidden when the file has video.
  function showAudioIcon() {
    $('ctl-audio-icon').hidden = !$('ctl-yt').hidden || (!ctlMedia.hidden && ctlMedia.videoWidth > 0);
  }
  ctlMedia.addEventListener('loadedmetadata', showAudioIcon);
  ctlMedia.addEventListener('emptied', showAudioIcon);

  function updateLocalAudio(q) {
    if (!state) return;
    audioDriver.update(soundHere ? q : null, state);
  }
  // Any click or key press allows sound on this page.
  ['pointerdown', 'keydown'].forEach(function (ev) {
    document.addEventListener(ev, function () { audioDriver.unlock(); }, true);
  });

  // ------------------------------------------------------------ question sets

  var setList = [];

  function loadSets() {
    return fetch('/api/sets').then(function (r) { return r.json(); }).then(function (data) {
      setList = data.sets || [];
      renderSets();
    }).catch(function () { /* keep the last list */ });
  }

  function renderSets() {
    var sel = $('set-select');
    if (document.activeElement === sel) return; // don't rebuild while the host is choosing
    var active = state && state.activeSet;
    sel.innerHTML = '';
    var names = setList.map(function (x) { return x.name; });
    if (active && names.indexOf(active) === -1) setList.push({ name: active, questions: null });
    setList.forEach(function (x) {
      var o = document.createElement('option');
      o.value = x.name;
      o.textContent = (x.sample ? 'Samples' : x.name) +
        (x.error ? ' (problem: ' + x.error + ')' : x.questions != null ? ' (' + x.questions + ')' : '');
      sel.appendChild(o);
    });
    sel.value = active || '';
    sel.disabled = !connected;
  }

  $('set-select').addEventListener('focus', loadSets);
  $('set-select').addEventListener('change', function () {
    var sel = $('set-select');
    var name = sel.value;
    sel.blur();
    if (!state || name === state.activeSet) return;
    var live = state.stage !== 'standby';
    if (live && !window.confirm('Switch to the question set "' + name + '"? The TV goes to standby. Teams and scores are kept.')) {
      sel.value = state.activeSet;
      return;
    }
    send({ type: 'useSet', name: name }).then(function (ack) {
      if (ack && ack.ok) toast('Question set: ' + name);
      renderSets();
    });
  });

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
        send({ type: 'nextStage' });
        break;
      case 'ArrowLeft': send({ type: 'prevStage' }); break;
      case 'ArrowUp': if (!e.repeat) requestSelect(neighbour(-1)); break;
      case 'ArrowDown': if (!e.repeat) requestSelect(neighbour(1)); break;
      case 'Escape':
        if (window.Controllers && Controllers.pairingTeam()) { Controllers.cancelPair(); render(); }
        else if (pendingId) { clearPending(); render(); } else send({ type: 'standby' });
        break;
      case 'b': case 'B': send({ type: 'buzzerToggle' }); break;
      case 'c': case 'C': judge('correct'); break;
      case 'x': case 'X': judge('wrong'); break;
      case '1': case '2': case '3': case '4': case '5': case '6': case '7': case '8': case '9': {
        var t = state && state.teams[Number(key) - 1];
        if (t) buzzTeam(t.id, Date.now());
        break;
      }
      case 'h': case 'H': send({ type: 'toggleHighlights' }); break;
      case 'i': case 'I': send({ type: 'toggleImage' }); break;
      case 'r': case 'R': send({ type: 'replayClip' }); break;
      case 'n': case 'N': send({ type: 'nextSegment' }); break;
      case 'p': case 'P': send({ type: 'playPause' }); break;
      case 'f': case 'F': send({ type: 'playFull' }); break;
      case 'a': case 'A': send({ type: 'answerText' }); break;
      case 'd': case 'D': if (state && state.questionId) send({ type: 'markDone' }); break;
      case 'g': case 'G':
        if (q && q.type === 'clues') send({ type: 'cluesNext' }); else revealRandomTile();
        break;
      case 'u': case 'U': send({ type: q && q.type === 'clues' ? 'cluesHide' : 'gridUndo' }); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  });

  window.TriviaControl = { conn: conn, getState: function () { return state; } };
})();
