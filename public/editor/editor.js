/* /editor: edit question sets (data/<name>.json) in a form instead of by hand.
 * The page edits the raw JSON records, so fields it doesn't know about are kept. Nothing
 * is written until Save; the server re-checks every question and reports warnings. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var TYPE_ICON = { text: '📝', image: '🖼️', video: '🎬', grid: '🧩', audio: '🎵', clues: '🎴' };
  var TYPE_NAME = { text: 'Text', image: 'Image', video: 'Video', grid: 'Grid reveal', audio: 'Audio', clues: 'Picture clues' };
  // Fields that only make sense for some types; dropped when the type changes.
  var TYPE_FIELDS = {
    imageFile: ['image', 'grid'],
    grid: ['grid'], pointsPerTile: ['grid'], minPoints: ['grid', 'clues'],
    clues: ['clues'], pointsPerClue: ['clues'],
    videoFile: ['video'], audioFile: ['audio'], youtube: ['video', 'audio'],
    questionClip: ['video', 'audio'], revealClip: ['video', 'audio'], revealOnTv: ['audio'],
    revealYoutube: ['video', 'audio'], revealVideoFile: ['video', 'audio'], extraClips: ['video', 'audio'],
  };
  var LAST_SET_KEY = 'trivia.editor.set';
  var LAST_FOLDER_KEY = 'trivia.editor.folder';

  var sets = [];          // [{ name, sample, questions, error }]
  var activeSet = null;   // set used by the game
  var cur = null;         // open set: { name, readOnly, active, doc, modified, warnings, errors, error }
  var sel = -1;           // selected question index
  var dirty = false;
  var liveWarnings = null; // warnings for the unsaved document (from /check)
  var autoId = new WeakSet(); // new questions whose id follows the prompt until edited by hand

  // ------------------------------------------------------------------ helpers

  function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', headers: { 'X-Trivia-Editor': '1' } };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch('/api/editor' + path, init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (data) {
        if (!r.ok) {
          var err = new Error((data && data.error) || ('Request failed (' + r.status + ')'));
          err.status = r.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  var toastTimer = null;
  function toast(text, isError) {
    var t = $('toast');
    t.textContent = text;
    t.className = 'toast' + (isError ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isError ? 5000 : 2200);
  }

  function mediaUrl(rel) {
    return '/media/' + String(rel).split('/').map(encodeURIComponent).join('/');
  }

  function questions() { return cur && cur.doc ? cur.doc.questions : []; }
  function q() { return questions()[sel] || null; }
  function readOnly() { return !cur || cur.readOnly || !cur.doc; }

  function slug(text) {
    var s = String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return s.split('-').slice(0, 6).join('-').slice(0, 40).replace(/-+$/, '') || 'question';
  }

  function uniqueId(base, except) {
    var taken = new Set(questions().filter(function (x) { return x !== except; }).map(function (x) { return String(x.id); }));
    if (!taken.has(base)) return base;
    for (var i = 2; ; i++) if (!taken.has(base + '-' + i)) return base + '-' + i;
  }

  /** Seconds from 12.5 or "1:02.5"; NaN if invalid (same rules as the server). */
  function parseTime(v) {
    if (typeof v === 'number') return isFinite(v) && v >= 0 ? v : NaN;
    if (typeof v !== 'string' || !v.trim()) return NaN;
    var parts = v.trim().split(':');
    if (parts.length > 3) return NaN;
    var total = 0;
    for (var i = 0; i < parts.length; i++) {
      var ok = i === parts.length - 1 ? /^\d+(\.\d+)?$/.test(parts[i]) : /^\d+$/.test(parts[i]);
      if (!ok) return NaN;
      var n = Number(parts[i]);
      if (i > 0 && n >= 60) return NaN;
      total = total * 60 + n;
    }
    return total;
  }

  function fmtTime(s) {
    if (!isFinite(s)) return '–';
    var m = Math.floor(s / 60);
    var sec = s - m * 60;
    return m + ':' + (sec < 10 ? '0' : '') + sec.toFixed(2);
  }

  function round2(n) { return Math.round(n * 100) / 100; }

  // ------------------------------------------------------------------ sets

  function loadSets() {
    return api('/sets').then(function (data) {
      sets = data.sets || [];
      activeSet = data.active;
      renderSets();
    });
  }

  function openSet(name, opts) {
    opts = opts || {};
    if (!opts.force && dirty && !confirm('You have unsaved changes in "' + cur.name + '". Discard them?')) {
      renderSets();
      return Promise.resolve();
    }
    return api('/sets/' + encodeURIComponent(name)).then(function (data) {
      if (data.doc && Array.isArray(data.doc)) data.doc = { version: 1, questions: data.doc };
      if (data.doc && !Array.isArray(data.doc.questions)) data.doc.questions = [];
      cur = data;
      dirty = false;
      liveWarnings = null;
      sel = opts.select !== undefined ? Math.min(opts.select, questions().length - 1) : questions().length ? 0 : -1;
      try { localStorage.setItem(LAST_SET_KEY, name); } catch (e) { /* ignore */ }
      history.replaceState(null, '', '/editor?set=' + encodeURIComponent(name));
      renderAll();
    }).catch(function (err) { toast(err.message, true); });
  }

  function renderSets() {
    var s = $('set-select');
    s.innerHTML = '';
    sets.forEach(function (x) {
      var o = document.createElement('option');
      o.value = x.name;
      o.textContent = (x.sample ? 'Samples (read-only)' : x.name) +
        (x.name === activeSet ? '  ●' : '') + (x.error ? '  ⚠' : '');
      s.appendChild(o);
    });
    if (cur) s.value = cur.name;
    var isSample = !!(cur && cur.readOnly);
    var isActive = !!(cur && cur.name === activeSet);
    $('set-dup').disabled = !cur || !cur.doc;
    $('set-rename').disabled = !cur || isSample;
    $('set-delete').disabled = !cur || isSample || isActive;
    $('set-delete').title = isActive ? 'This set is being used for the game. Switch /control to another set first.' : '';
    $('set-live').hidden = !isActive;
    $('set-activate').hidden = !cur || isActive || !cur.doc;
  }

  function askName(message, initial) {
    for (;;) {
      var name = prompt(message, initial || '');
      if (name === null) return null;
      name = name.trim();
      var err = nameError(name);
      if (!err) return name;
      alert(err);
      initial = name;
    }
  }

  function nameError(name) {
    if (!name) return 'Enter a name';
    if (name.length > 60) return 'Use at most 60 characters';
    if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/.test(name)) return 'Use letters, digits, spaces, dots, dashes and underscores, starting with a letter or digit';
    if (/\.$/.test(name)) return 'The name must not end with a dot';
    if (/\.json$/i.test(name)) return 'Leave out ".json"';
    return null;
  }

  $('set-select').addEventListener('change', function () {
    var name = $('set-select').value;
    $('set-select').blur();
    openSet(name);
  });

  $('set-new').addEventListener('click', function () {
    if (dirty && !confirm('You have unsaved changes. Discard them and create a new set?')) return;
    var name = askName('Name for the new question set (for example "Movie night"):');
    if (!name) return;
    api('/sets', { method: 'POST', body: { name: name } })
      .then(function () { return loadSets(); })
      .then(function () { return openSet(name, { force: true }); })
      .then(function () { toast('Created "' + name + '"'); })
      .catch(function (err) { toast(err.message, true); });
  });

  $('set-dup').addEventListener('click', function () {
    if (dirty) { toast('Save your changes first, then duplicate.', true); return; }
    var base = cur.readOnly ? 'my-questions' : cur.name + ' copy';
    var name = askName('Name for the copy of "' + (cur.readOnly ? 'Samples' : cur.name) + '":', base);
    if (!name) return;
    api('/sets', { method: 'POST', body: { name: name, copyFrom: cur.name } })
      .then(function () { return loadSets(); })
      .then(function () { return openSet(name, { force: true, select: sel }); })
      .then(function () { toast('Copied to "' + name + '"'); })
      .catch(function (err) { toast(err.message, true); });
  });

  $('set-rename').addEventListener('click', function () {
    if (dirty) { toast('Save your changes first, then rename.', true); return; }
    var name = askName('New name for "' + cur.name + '":', cur.name);
    if (!name || name === cur.name) return;
    api('/sets/' + encodeURIComponent(cur.name) + '/rename', { method: 'POST', body: { to: name } })
      .then(function () { return loadSets(); })
      .then(function () { return openSet(name, { force: true, select: sel }); })
      .then(function () { toast('Renamed to "' + name + '"'); })
      .catch(function (err) { toast(err.message, true); });
  });

  $('set-delete').addEventListener('click', function () {
    var n = questions().length;
    if (!confirm('Delete the question set "' + cur.name + '" (' + n + ' question' + (n === 1 ? '' : 's') + ')?\n\n' +
      'The file data/' + cur.name + '.json is deleted. Media files are kept.')) return;
    var name = cur.name;
    api('/sets/' + encodeURIComponent(name), { method: 'DELETE' })
      .then(function () { return loadSets(); })
      .then(function () { return openSet(activeSet || 'questions', { force: true }); })
      .then(function () { toast('Deleted "' + name + '"'); })
      .catch(function (err) { toast(err.message, true); });
  });

  $('set-activate').addEventListener('click', function () {
    var go = function () {
      return api('/sets/' + encodeURIComponent(cur.name) + '/activate', { method: 'POST' })
        .then(function () { return loadSets(); })
        .then(function () { toast('/control now uses "' + cur.name + '"'); })
        .catch(function (err) { toast(err.message, true); });
    };
    if (!confirm('Use "' + (cur.readOnly ? 'Samples' : cur.name) + '" for the game?\n\nThe TV goes to standby. Teams and scores are kept.')) return;
    if (dirty) save().then(function (ok) { if (ok) go(); }); else go();
  });

  // ------------------------------------------------------------------ save + check

  function clientErrors() {
    var out = questions().map(function () { return []; });
    var seen = {};
    questions().forEach(function (x, i) {
      var id = x.id === undefined || x.id === null ? '' : String(x.id).trim();
      if (!id) out[i].push('ID is empty');
      else if (seen[id] !== undefined) {
        out[i].push('ID "' + id + '" is also used by question ' + (seen[id] + 1));
        out[seen[id]].push('ID "' + id + '" is also used by question ' + (i + 1));
      } else seen[id] = i;
    });
    return out;
  }

  function save(force) {
    if (readOnly() || (!dirty && !force)) return Promise.resolve(true);
    var errs = clientErrors();
    var bad = errs.findIndex(function (e) { return e.length; });
    if (bad !== -1) {
      select(bad);
      toast('Question ' + (bad + 1) + ': ' + errs[bad][0], true);
      return Promise.resolve(false);
    }
    setSaveStatus('Saving…');
    var body = { doc: cur.doc, baseModified: force === 'overwrite' ? null : cur.modified };
    return api('/sets/' + encodeURIComponent(cur.name), { method: 'PUT', body: body }).then(function (data) {
      cur.modified = data.modified;
      cur.warnings = data.warnings;
      cur.errors = data.errors;
      dirty = false;
      liveWarnings = null;
      renderAll();
      toast(cur.name === activeSet ? 'Saved. The game uses the new version.' : 'Saved');
      loadSets();
      return true;
    }).catch(function (err) {
      if (err.status === 409 && confirm('"' + cur.name + '" was changed somewhere else (maybe in a text editor) since you opened it.\n\n' +
        'OK: overwrite it with your version.\nCancel: keep editing (copy anything you need, then reload the page).')) {
        return save('overwrite');
      }
      setSaveStatus('Not saved', 'error');
      toast(err.message, true);
      return false;
    });
  }

  var checkTimer = null;
  function scheduleCheck() {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(function () {
      if (!cur || !cur.doc) return;
      api('/check', { method: 'POST', body: { doc: cur.doc } }).then(function (data) {
        liveWarnings = data.warnings;
        renderList();
        renderWarnings();
      }).catch(function () { /* offline: keep the last warnings */ });
    }, 450);
  }

  function markDirty() {
    dirty = true;
    setSaveStatus('Unsaved changes', 'dirty');
    $('save').disabled = false;
    scheduleCheck();
  }

  function setSaveStatus(text, cls) {
    var s = $('save-status');
    s.textContent = text;
    s.className = 'small ' + (cls || 'muted');
  }

  $('save').addEventListener('click', function () { save(); });
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      save();
    }
  });
  window.addEventListener('beforeunload', function (e) {
    if (dirty) { e.preventDefault(); e.returnValue = ''; }
  });

  // ------------------------------------------------------------------ render

  function renderAll() {
    renderSets();
    renderBanner();
    renderList();
    renderForm();
    if (!dirty) setSaveStatus(readOnly() ? '' : 'All changes saved', 'muted');
    $('save').disabled = readOnly() || !dirty;
  }

  function renderBanner() {
    var b = $('banner');
    b.className = 'banner';
    if (cur && !cur.doc) {
      b.hidden = false;
      b.className = 'banner error';
      b.textContent = 'data/' + cur.name + '.json can\'t be opened: ' + cur.error + '. Fix it in a text editor, then reload this page.';
    } else if (cur && cur.readOnly) {
      b.hidden = false;
      b.innerHTML = 'These are the <b>sample questions</b>. They stay as they are; to change them, make your own copy. ';
      var btn = document.createElement('button');
      btn.className = 'btn btn-small';
      btn.type = 'button';
      btn.textContent = 'Duplicate to edit';
      btn.addEventListener('click', function () { $('set-dup').click(); });
      b.appendChild(btn);
    } else if (cur && cur.errors && cur.errors.length) {
      b.hidden = false;
      b.className = 'banner error';
      b.textContent = cur.errors.join(' · ');
    } else {
      b.hidden = true;
    }
  }

  function warningsFor(i) {
    var server = (liveWarnings || (cur && cur.warnings) || [])[i] || [];
    return clientErrors()[i].concat(server);
  }

  function renderList() {
    var list = $('qlist');
    var qs = questions();
    renderTagFilter();
    var shown = qs.filter(matchesTag).length;
    $('count').textContent = '(' + (tagFilter ? shown + ' of ' : '') + qs.length + ')';
    list.innerHTML = '';
    // Grouped by type; inside a group, file order.
    Groups.group(qs).forEach(function (g) {
      var head = document.createElement('li');
      head.className = 'qgroup';
      head.dataset.type = g.type;
      var shownInGroup = g.items.filter(function (it) { return matchesTag(it.q) || it.index === sel; }).length;
      head.innerHTML = '<span class="qicon">' + g.icon + '</span><span class="qg-name"></span><span class="qg-count"></span>';
      head.querySelector('.qg-name').textContent = g.name;
      head.querySelector('.qg-count').textContent = (tagFilter ? shownInGroup + ' of ' : '') + g.items.length;
      head.hidden = !shownInGroup;
      list.appendChild(head);
      g.items.forEach(function (it, n) { list.appendChild(listItem(it.q, it.index, n)); });
    });
    var cats = new Set(qs.map(function (x) { return x.category; }).filter(Boolean));
    $('categories').innerHTML = '';
    cats.forEach(function (c) { var o = document.createElement('option'); o.value = c; $('categories').appendChild(o); });
    document.querySelectorAll('.add-q').forEach(function (b) { b.disabled = readOnly(); });
  }

  function itemMeta(x, n) {
    return (n + 1) + '. ' + [x.category, TYPE_NAME[x.type] || x.type].filter(Boolean).join(' · ');
  }

  /** Position of question i inside its type group (0-based). */
  function groupPos(i) {
    var qs = questions();
    var n = 0;
    for (var k = 0; k < i; k++) if (qs[k].type === qs[i].type) n++;
    return n;
  }

  function itemEl(i) {
    return $('qlist').querySelector('.qitem[data-index="' + i + '"]');
  }

  function listItem(x, i, n) {
    var li = document.createElement('li');
    li.className = 'qitem' + (i === sel ? ' on' : '');
    li.dataset.index = i;
    li.dataset.type = x.type;
    li.draggable = !readOnly();
    var w = warningsFor(i);
    li.innerHTML =
      '<span class="qicon">' + (TYPE_ICON[x.type] || '•') + '</span>' +
      '<span class="qtext"><div class="qmeta"></div><div class="qprompt"></div><div class="qtags"></div></span>' +
      '<span class="warn"' + (w.length ? ' title="' + Highlight.escapeHtml(w.join('\n')) + '"' : '') + '>' + (w.length ? '⚠' : '') + '</span>';
    li.querySelector('.qmeta').textContent = itemMeta(x, n);
    li.querySelector('.qprompt').textContent = x.prompt && String(x.prompt).trim() ? x.prompt : '(no prompt yet)';
    renderItemTags(li, x);
    li.hidden = !matchesTag(x) && i !== sel; // the open question stays visible
    li.addEventListener('click', function () { select(i); });
    return li;
  }

  // Drag to reorder.
  var dragFrom = -1;
  var dragType = null; // questions move only inside their own type group
  $('qlist').addEventListener('dragstart', function (e) {
    var li = e.target.closest('.qitem');
    if (!li || readOnly()) return;
    dragFrom = Number(li.dataset.index);
    dragType = li.dataset.type;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(dragFrom));
  });
  $('qlist').addEventListener('dragover', function (e) {
    var li = e.target.closest('.qitem');
    if (dragFrom < 0 || !li || li.dataset.type !== dragType) return;
    e.preventDefault();
    document.querySelectorAll('.qitem.drag-over').forEach(function (x) { x.classList.remove('drag-over'); });
    li.classList.add('drag-over');
  });
  $('qlist').addEventListener('drop', function (e) {
    var li = e.target.closest('.qitem');
    if (dragFrom < 0 || !li || li.dataset.type !== dragType) return;
    e.preventDefault();
    moveQuestion(dragFrom, Number(li.dataset.index));
    dragFrom = -1;
  });
  $('qlist').addEventListener('dragend', function () {
    dragFrom = -1;
    document.querySelectorAll('.qitem.drag-over').forEach(function (x) { x.classList.remove('drag-over'); });
  });

  function moveQuestion(from, to) {
    var qs = questions();
    if (from === to || to < 0 || to >= qs.length) return;
    var item = qs.splice(from, 1)[0];
    qs.splice(to, 0, item);
    if (liveWarnings) { var w = liveWarnings.splice(from, 1)[0]; liveWarnings.splice(to, 0, w); }
    if (cur.warnings) { var w2 = cur.warnings.splice(from, 1)[0]; cur.warnings.splice(to, 0, w2); }
    sel = to;
    markDirty();
    renderList();
    renderForm();
  }

  function select(i) {
    if (i === sel) return;
    sel = i;
    previewReveal = false;
    tryReveals = [];
    renderList();
    renderForm();
    var item = itemEl(i);
    if (item) item.scrollIntoView({ block: 'nearest' });
  }

  function renderWarnings() {
    var box = $('q-warnings');
    if (sel < 0 || !q()) { box.hidden = true; return; }
    var w = warningsFor(sel);
    box.hidden = !w.length;
    box.className = 'warnings' + (clientErrors()[sel].length ? ' error' : '');
    box.innerHTML = '<b>⚠ Check this question</b><ul>' + w.map(function (x) { return '<li>' + Highlight.escapeHtml(x) + '</li>'; }).join('') + '</ul>';
    $('f-id').classList.toggle('field-error', clientErrors()[sel].length > 0);
  }

  function renderForm() {
    var x = q();
    $('empty').hidden = !!x;
    $('form').hidden = !x;
    if (!x) { stopVideo(); return; }
    $('fields').disabled = readOnly();

    document.querySelectorAll('.type-btn[data-type]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.type === x.type);
      b.setAttribute('aria-checked', String(b.dataset.type === x.type));
    });
    document.querySelectorAll('#fields [data-field]').forEach(function (el) {
      if (document.activeElement === el) return;
      var v = x[el.dataset.field];
      el.value = v === undefined || v === null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
    });
    if (document.activeElement !== $('f-tags')) $('f-tags').value = tagsOf(x).join(', ');
    renderTagSuggest(x);
    if (document.activeElement !== $('f-highlights')) {
      $('f-highlights').value = Array.isArray(x.highlights) ? x.highlights.join('\n') : '';
    }
    $('f-points').placeholder = x.type === 'grid' ? String(gridSize(x)[0] * gridSize(x)[1]) : '5';
    renderHighlights();

    var isPic = x.type === 'image' || x.type === 'grid';
    $('sec-image').hidden = !isPic;
    $('sec-grid').hidden = x.type !== 'grid';
    var clipType = x.type === 'video' || x.type === 'audio';
    $('sec-video').hidden = !clipType;
    $('image-title').textContent = x.type === 'grid' ? 'Picture (hidden under the tiles)' : 'Picture';
    if (isPic) renderImage(x);
    if (x.type === 'grid') renderGrid(x); else gridImg.removeAttribute('src');
    if (clipType) renderVideo(x); else stopVideo();
    $('sec-clues').hidden = x.type !== 'clues';
    if (x.type === 'clues') renderClueList(x, true);
    renderWarnings();
  }

  // ------------------------------------------------------------------ picture clues

  /** The question's clues as [{ imageFile, caption }] (accepts plain file names too). */
  function cluesOf(x) {
    if (!Array.isArray(x.clues)) return [];
    return x.clues.map(function (c) {
      return typeof c === 'string' ? { imageFile: c } : c && typeof c === 'object' ? c : {};
    });
  }

  function saveClues(x, list) {
    var clean = list.map(function (c) {
      var o = {};
      Object.keys(c).forEach(function (k) { if (c[k] !== '' && c[k] !== undefined && c[k] !== null) o[k] = c[k]; });
      if (o.imageFile === undefined) o.imageFile = '';
      return o;
    });
    if (clean.length) x.clues = clean; else delete x.clues;
    markDirty();
    updateListItem();
  }

  function thumbUrl(rel) {
    return '/thumbs/' + String(rel).split('/').map(encodeURIComponent).join('/');
  }

  /** Rebuilds the list (unless typing in it, so the cursor isn't lost). */
  function renderClueList(x, force) {
    var box = $('clue-list');
    if (!force && box.contains(document.activeElement)) return;
    var list = cluesOf(x);
    var ro = readOnly();
    box.innerHTML = '';
    list.forEach(function (c, i) {
      var li = document.createElement('li');
      li.className = 'clue-row';
      var th = document.createElement('div');
      th.className = 'clue-thumb';
      if (c.imageFile) {
        var img = document.createElement('img');
        img.alt = '';
        img.src = thumbUrl(c.imageFile);
        img.onerror = function () { th.classList.add('missing'); th.textContent = '⚠'; };
        th.appendChild(img);
      } else {
        th.classList.add('missing');
        th.textContent = '?';
      }
      var num = document.createElement('span');
      num.className = 'clue-num';
      num.textContent = String(i + 1);
      th.appendChild(num);

      var fields = document.createElement('div');
      fields.className = 'clue-fields';
      var file = document.createElement('input');
      file.type = 'text';
      file.placeholder = 'round3/ra.jpg';
      file.value = c.imageFile || '';
      file.title = 'Picture file inside the media folder';
      var cap = document.createElement('input');
      cap.type = 'text';
      cap.placeholder = 'Caption shown on the reveal (optional), e.g. Ra';
      cap.value = c.caption || '';
      fields.appendChild(file);
      fields.appendChild(cap);

      var acts = document.createElement('div');
      acts.className = 'clue-acts';
      function act(label, title, fn, disabled) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-small';
        b.textContent = label;
        b.title = title;
        b.disabled = ro || !!disabled;
        b.addEventListener('click', fn);
        acts.appendChild(b);
      }
      act('Choose…', 'Choose or upload the picture', function () { openMedia('image', 'clue:' + i); });
      act('Rename…', 'Rename this picture file in the media folder', function () { renameMediaFile(c.imageFile); },
        !c.imageFile || th.classList.contains('missing'));
      act('↑', 'Move up', function () { moveClue(i, i - 1); }, i === 0);
      act('↓', 'Move down', function () { moveClue(i, i + 1); }, i === list.length - 1);
      act('✕', 'Remove this picture', function () {
        var l = cluesOf(q());
        l.splice(i, 1);
        saveClues(q(), l);
        renderClueList(q(), true);
        renderWarnings();
      });

      file.disabled = cap.disabled = ro;
      file.addEventListener('input', function () {
        var l = cluesOf(q());
        l[i] = Object.assign({}, l[i], { imageFile: file.value.trim() });
        saveClues(q(), l);
      });
      file.addEventListener('change', function () { renderClueList(q(), true); });
      cap.addEventListener('input', function () {
        var l = cluesOf(q());
        l[i] = Object.assign({}, l[i], { caption: cap.value.trim() });
        saveClues(q(), l);
      });

      li.appendChild(th);
      li.appendChild(fields);
      li.appendChild(acts);
      box.appendChild(li);
    });
    $('add-clue').disabled = ro || list.length >= 12;
    $('add-clue').textContent = list.length >= 12 ? 'Up to 12 pictures' : '+ Add a picture…';
  }

  function moveClue(from, to) {
    var x = q();
    var l = cluesOf(x);
    if (to < 0 || to >= l.length) return;
    l.splice(to, 0, l.splice(from, 1)[0]);
    saveClues(x, l);
    renderClueList(x, true);
  }

  $('add-clue').addEventListener('click', function () { openMedia('image', 'clue:new'); });

  function renderHighlights() {
    var x = q();
    var box = $('hl-preview');
    var hl = Array.isArray(x.highlights) ? x.highlights : [];
    if (!hl.length) { box.innerHTML = ''; return; }
    var hay = (String(x.prompt || '') + '\n' + String(x.answer || '')).toLowerCase();
    box.innerHTML = hl.map(function (h) {
      var ok = hay.indexOf(String(h).toLowerCase()) !== -1;
      return '<span class="chip ' + (ok ? 'ok' : 'bad') + '" title="' + (ok ? 'Found' : 'Not found in the prompt or answer') + '">' +
        (ok ? '✓ ' : '✗ ') + Highlight.escapeHtml(h) + '</span>';
    }).join('');
  }

  // ------------------------------------------------------------------ editing

  function setField(field, value) {
    var x = q();
    if (!x || readOnly()) return;
    if (value === '' || value === undefined || value === null) delete x[field];
    else x[field] = value;
    markDirty();
  }

  document.querySelectorAll('#fields [data-field]').forEach(function (el) {
    el.addEventListener('input', function () {
      var x = q();
      if (!x) return;
      var field = el.dataset.field;
      var v = el.value;
      if (el.hasAttribute('data-number')) {
        v = v.trim() === '' ? '' : (isFinite(Number(v)) ? Number(v) : v);
      } else if (field !== 'prompt' && field !== 'answer' && field !== 'hostNotes') {
        v = v.trim();
      }
      if (field === 'id') autoId.delete(x);
      if (field === 'youtube') {
        // Keep the (maybe empty) link: an empty one still means "this clip comes from YouTube".
        if (readOnly()) return;
        x.youtube = v;
        markDirty();
        renderVideo(x);
        renderWarnings();
        return;
      }
      setField(field, v);
      if (field === 'prompt' && autoId.has(x)) {
        x.id = uniqueId(slug(x.prompt), x);
        $('f-id').value = x.id;
      }
      if (field === 'prompt' || field === 'answer') renderHighlights();
      if (field === 'imageFile') renderImage(x);
      if (field === 'points' || field === 'pointsPerTile' || field === 'minPoints') renderGridValues(x);
      updateListItem();
      renderWarnings();
    });
  });

  // ------------------------------------------------------------------ tags

  var tagFilter = ''; // '' = all; otherwise a tag (letter case ignored)

  /** Same rules as the server: split on commas, trim, drop empties and repeats (case ignored). */
  function parseTags(v) {
    var list = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(',') : [];
    var seen = {};
    return list.map(function (t) { return t.trim().replace(/\s+/g, ' '); }).filter(function (t) {
      var k = t.toLowerCase();
      if (!t || seen[k]) return false;
      seen[k] = true;
      return true;
    });
  }

  function tagsOf(x) { return parseTags(x.tags); }

  function matchesTag(x) {
    if (!tagFilter) return true;
    var want = tagFilter.toLowerCase();
    return tagsOf(x).some(function (t) { return t.toLowerCase() === want; });
  }

  /** Every tag in the set with its count, in first-seen order. */
  function allTags() {
    var seen = new Map();
    questions().forEach(function (x) {
      tagsOf(x).forEach(function (t) {
        var k = t.toLowerCase();
        if (seen.has(k)) seen.get(k).count++;
        else seen.set(k, { name: t, count: 1 });
      });
    });
    return Array.from(seen.values());
  }

  function renderItemTags(li, x) {
    var box = li.querySelector('.qtags');
    box.innerHTML = '';
    tagsOf(x).forEach(function (t) {
      var s = document.createElement('span');
      s.className = 'tag';
      s.textContent = t;
      box.appendChild(s);
    });
    box.hidden = !box.children.length;
  }

  function renderTagFilter() {
    var tags = allTags();
    var el = $('tag-filter');
    if (tagFilter && !tags.some(function (t) { return t.name.toLowerCase() === tagFilter.toLowerCase(); })) tagFilter = '';
    el.hidden = !tags.length;
    el.innerHTML = '<option value="">All tags</option>';
    tags.forEach(function (t) {
      var o = document.createElement('option');
      o.value = t.name;
      o.textContent = t.name + ' (' + t.count + ')';
      el.appendChild(o);
    });
    var cur = tags.find(function (t) { return t.name.toLowerCase() === tagFilter.toLowerCase(); });
    el.value = cur ? cur.name : '';
    el.classList.toggle('on', !!tagFilter);
  }

  $('tag-filter').addEventListener('change', function () {
    tagFilter = this.value;
    renderList();
  });

  /** Chips for the set's other tags, to add one with a click. */
  function renderTagSuggest(x) {
    var box = $('tag-suggest');
    var have = tagsOf(x).map(function (t) { return t.toLowerCase(); });
    var others = allTags().filter(function (t) { return have.indexOf(t.name.toLowerCase()) === -1; });
    box.innerHTML = '';
    box.hidden = !others.length || readOnly();
    if (box.hidden) return;
    var label = document.createElement('span');
    label.className = 'muted small';
    label.textContent = 'Add a tag used in this set:';
    box.appendChild(label);
    others.forEach(function (t) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'tag tag-add';
      b.textContent = '+ ' + t.name;
      b.addEventListener('click', function () {
        var cur = q();
        if (!cur || readOnly()) return;
        setField('tags', tagsOf(cur).concat([t.name]));
        $('f-tags').value = tagsOf(cur).join(', ');
        renderList();
        renderTagSuggest(cur);
      });
      box.appendChild(b);
    });
  }

  $('f-tags').addEventListener('input', function () {
    var x = q();
    if (!x || readOnly()) return;
    var tags = parseTags($('f-tags').value);
    setField('tags', tags.length ? tags : '');
    updateListItem();
  });
  $('f-tags').addEventListener('change', function () {
    var x = q();
    if (!x) return;
    $('f-tags').value = tagsOf(x).join(', ');
    renderList();
    renderTagSuggest(x);
  });

  $('f-highlights').addEventListener('input', function () {
    var lines = $('f-highlights').value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    setField('highlights', lines.length ? lines : '');
    renderHighlights();
  });

  function updateListItem() {
    var li = itemEl(sel);
    var x = q();
    if (!li || !x) return;
    li.querySelector('.qmeta').textContent = itemMeta(x, groupPos(sel));
    li.querySelector('.qprompt').textContent = x.prompt && String(x.prompt).trim() ? x.prompt : '(no prompt yet)';
    li.querySelector('.qicon').textContent = TYPE_ICON[x.type] || '•';
    renderItemTags(li, x);
  }

  document.querySelectorAll('.type-btn[data-type]').forEach(function (b) {
    b.addEventListener('click', function () {
      var x = q();
      if (!x || readOnly() || x.type === b.dataset.type) return;
      var type = b.dataset.type;
      var lost = Object.keys(TYPE_FIELDS).filter(function (f) {
        return x[f] !== undefined && TYPE_FIELDS[f].indexOf(type) === -1;
      });
      if (lost.length && !confirm('Changing to ' + TYPE_NAME[type] + ' removes: ' + lost.join(', ') + '. Continue?')) return;
      lost.forEach(function (f) { delete x[f]; });
      x.type = type;
      tryReveals = [];
      markDirty();
      renderList();
      renderForm();
    });
  });

  function newQuestion(type) {
    var x = { id: uniqueId(type + '-question'), type: type, prompt: '', answer: '' };
    autoId.add(x);
    return x;
  }

  document.querySelectorAll('.add-q').forEach(function (b) {
    b.addEventListener('click', function () {
      if (readOnly()) return;
      var x = newQuestion(b.dataset.type);
      // Next to the open question when it has the same type, else at the end of its type group.
      var at = q() && q().type === x.type ? sel + 1 : Groups.insertIndex(questions(), x.type);
      questions().splice(at, 0, x);
      if (liveWarnings) liveWarnings.splice(at, 0, []);
      if (cur.warnings) cur.warnings.splice(at, 0, []);
      sel = at;
      tryReveals = [];
      markDirty();
      renderList();
      renderForm();
      itemEl(at).scrollIntoView({ block: 'nearest' });
      $('f-prompt').focus();
    });
  });

  /** The nearest question of the same type above (-1) or below (+1), or -1 for none:
   * the list is grouped by type, so questions move inside their group. */
  function sameTypeNeighbour(delta) {
    var qs = questions();
    var x = q();
    if (!x) return -1;
    for (var i = sel + delta; i >= 0 && i < qs.length; i += delta) if (qs[i].type === x.type) return i;
    return -1;
  }
  $('q-up').addEventListener('click', function () { moveQuestion(sel, sameTypeNeighbour(-1)); });
  $('q-down').addEventListener('click', function () { moveQuestion(sel, sameTypeNeighbour(1)); });
  $('q-dup').addEventListener('click', function () {
    var x = q();
    if (!x || readOnly()) return;
    var copy = JSON.parse(JSON.stringify(x));
    copy.id = uniqueId(String(x.id || 'question') + '-copy');
    questions().splice(sel + 1, 0, copy);
    if (liveWarnings) liveWarnings.splice(sel + 1, 0, []);
    if (cur.warnings) cur.warnings.splice(sel + 1, 0, []);
    sel = sel + 1;
    markDirty();
    renderList();
    renderForm();
  });
  $('q-delete').addEventListener('click', function () {
    var x = q();
    if (!x || readOnly()) return;
    if (!confirm('Delete question ' + (sel + 1) + (x.prompt ? ': "' + String(x.prompt).slice(0, 80) + '"' : '') + '?\n\nIt is removed from the file when you save. Media files are kept.')) return;
    questions().splice(sel, 1);
    if (liveWarnings) liveWarnings.splice(sel, 1);
    if (cur.warnings) cur.warnings.splice(sel, 1);
    sel = Math.min(sel, questions().length - 1);
    markDirty();
    renderList();
    renderForm();
  });

  // ------------------------------------------------------------------ pictures

  function renderImage(x) {
    var box = $('image-preview');
    var file = x.imageFile ? String(x.imageFile) : '';
    if (box.dataset.file === file) return;
    box.dataset.file = file;
    if (!file) { box.innerHTML = '<span class="muted small">No picture chosen</span>'; return; }
    var img = document.createElement('img');
    img.alt = '';
    img.src = mediaUrl(file);
    img.onerror = function () { box.innerHTML = '<span class="muted small">Can\'t show media/' + Highlight.escapeHtml(file) + '</span>'; };
    box.innerHTML = '';
    box.appendChild(img);
  }

  // ------------------------------------------------------------------ grid

  var gridImg = new Image();
  gridImg.onload = function () { drawGrid(); };
  var tryReveals = [];
  var gridBox = null;

  (function fillGridSelects() {
    ['f-grid-cols', 'f-grid-rows'].forEach(function (id) {
      for (var n = Grid.MIN; n <= Grid.MAX; n++) {
        var o = document.createElement('option');
        o.value = n; o.textContent = n;
        $(id).appendChild(o);
      }
    });
  })();

  function gridSize(x) { return Grid.parseSize(x.grid) || Grid.DEFAULT; }

  function gridQuestion(x) {
    var size = gridSize(x);
    var points = typeof x.points === 'number' ? x.points : size[0] * size[1];
    return {
      points: points,
      pointsPerTile: typeof x.pointsPerTile === 'number' ? x.pointsPerTile : 1,
      minPoints: Math.min(typeof x.minPoints === 'number' ? x.minPoints : 1, points),
    };
  }

  function renderGrid(x) {
    var size = gridSize(x);
    $('f-grid-cols').value = size[0];
    $('f-grid-rows').value = size[1];
    var want = x.imageFile ? mediaUrl(x.imageFile) : '';
    if ((gridImg.getAttribute('src') || '') !== want) {
      if (want) gridImg.src = want; else gridImg.removeAttribute('src');
    }
    renderGridValues(x);
    drawGrid();
  }

  function renderGridValues(x) {
    if (!x || x.type !== 'grid') return;
    var gq = gridQuestion(x);
    var n = gridSize(x)[0] * gridSize(x)[1];
    var parts = [];
    for (var i = 1; i <= Math.min(n, 12); i++) parts.push(i + ' tile' + (i === 1 ? '' : 's') + ': ' + Grid.value(gq, i));
    if (n > 12) parts.push('…');
    $('grid-values').textContent = 'Worth with ' + parts.join(' · ') +
      (tryReveals.length ? '   —   now (try-out): ' + Grid.value(gq, tryReveals.length) : '');
  }

  function drawGrid() {
    var x = q();
    if (!x || x.type !== 'grid') return;
    var size = gridSize(x);
    gridBox = Grid.draw($('grid-canvas'), {
      image: gridImg.complete && gridImg.naturalWidth ? gridImg : null,
      cols: size[0], rows: size[1], reveals: tryReveals, cover: 1,
    });
  }

  ['f-grid-cols', 'f-grid-rows'].forEach(function (id) {
    $(id).addEventListener('change', function () {
      var x = q();
      if (!x) return;
      var c = Number($('f-grid-cols').value), r = Number($('f-grid-rows').value);
      setField('grid', [c, r]);
      tryReveals = [];
      $('f-points').placeholder = String(c * r);
      renderGridValues(x);
      drawGrid();
      renderWarnings();
    });
  });

  $('grid-canvas').addEventListener('click', function (e) {
    var x = q();
    if (!x || x.type !== 'grid') return;
    var rect = $('grid-canvas').getBoundingClientRect();
    var size = gridSize(x);
    var i = Grid.hitTest(gridBox, size[0], size[1], e.clientX - rect.left, e.clientY - rect.top);
    if (i < 0) return;
    var cell = Grid.cellRect(size[0], size[1], i);
    if (!Grid.covered(cell, tryReveals)) tryReveals.push(cell);
    renderGridValues(x);
    drawGrid();
  });
  $('grid-reset').addEventListener('click', function (e) {
    e.preventDefault();
    tryReveals = [];
    renderGridValues(q());
    drawGrid();
  });
  if (window.ResizeObserver) new ResizeObserver(drawGrid).observe($('grid-canvas'));

  // ------------------------------------------------------------------ video / audio clips

  var videoEl = $('video');
  var filePlayer = Players.createFilePlayer(videoEl);
  var ytPlayer = null; // created the first time a YouTube clip is opened
  var ep = null;       // player in use: filePlayer or ytPlayer
  var epKey = null;    // what's loaded: 'file:<path>' / 'youtube:<id>'
  var ytError = null;
  var clipStop = null; // { end } while previewing a clip
  var CLIPS = ['questionClip', 'revealClip'];

  function clipEl(name) { return document.querySelector('.clip[data-clip="' + name + '"]'); }
  function fileField(x) { return x.type === 'audio' ? 'audioFile' : 'videoFile'; }
  // A question with neither a link nor a file starts on YouTube. Picking "File" for it is remembered
  // here (in the page only, so nothing extra is saved in the question).
  var pickedFile = new WeakSet();
  function sourceKind(x) {
    if (x.youtube !== undefined) return 'youtube';
    if (x[fileField(x)] || pickedFile.has(x)) return 'file';
    return 'youtube';
  }

  /** YouTube id from a link or id (same rules as the server). */
  function youtubeId(text) {
    text = String(text || '').trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
    try {
      var u = new URL(/^[a-z]+:\/\//i.test(text) ? text : 'https://' + text);
      var host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
      var id = null;
      if (host === 'youtu.be') id = u.pathname.split('/')[1];
      else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
        if (u.pathname === '/watch') id = u.searchParams.get('v');
        else { var m = /^\/(shorts|embed|live|v)\/([^/?#]+)/.exec(u.pathname); if (m) id = m[2]; }
      }
      return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    } catch (e) {
      return null;
    }
  }

  function youtube() {
    if (!ytPlayer) {
      ytPlayer = Players.createYouTubePlayer($('ed-yt'), { controls: true });
      ytPlayer.on(function (ev, detail) {
        if (ev === 'error') { ytError = detail; showYtError(); }
        if (ev === 'canplay' || ev === 'playing') { if (ytError) { ytError = null; showYtError(); } updateTime(); }
      });
    }
    return ytPlayer;
  }

  function showYtError() {
    var box = $('yt-note');
    box.className = 'muted small note';
    if (ytError) {
      box.className = 'warnings error note';
      box.textContent = ytError + '. Pick another video or use a file from the media folder.';
    } else {
      box.textContent = 'On the TV, YouTube may briefly show the video\'s title and channel when the clip starts, and nothing ' +
        'may be put over its player. Use a file from the media folder when the title would give the answer away. ' +
        'YouTube needs internet during the game.';
    }
  }

  // ------------------------------------------ separate reveal video (optional)

  var previewReveal = false; // the player shows the reveal video instead of the question's clip

  function revealKind(x) {
    if (x.revealYoutube !== undefined) return 'youtube';
    if (x.revealVideoFile !== undefined) return 'file';
    return 'same';
  }

  /** Player key of the reveal video, or null when it has none (yet). */
  function revealKey(x) {
    var k = revealKind(x);
    if (k === 'youtube') { var id = youtubeId(x.revealYoutube); return id ? 'youtube:' + id : null; }
    if (k === 'file') return x.revealVideoFile ? 'file:' + x.revealVideoFile : null;
    return null;
  }

  function renderRevealSource(x) {
    var k = revealKind(x);
    document.querySelectorAll('.rsrc-btn').forEach(function (b) { b.classList.toggle('on', b.dataset.rsrc === k); });
    $('f-reveal-yt').hidden = k !== 'youtube';
    $('reveal-file-wrap').hidden = k !== 'file';
    if (document.activeElement !== $('f-reveal-yt')) $('f-reveal-yt').value = x.revealYoutube ? String(x.revealYoutube) : '';
    if (document.activeElement !== $('f-reveal-file')) $('f-reveal-file').value = x.revealVideoFile ? String(x.revealVideoFile) : '';
    if (k === 'same') previewReveal = false;
    $('preview-pick').hidden = k === 'same';
    $('pv-main').textContent = x.type === 'audio' ? 'Question audio' : 'Question video';
    document.querySelectorAll('.pv-btn').forEach(function (b) { b.classList.toggle('on', (b.dataset.pv === 'reveal') === previewReveal); });
  }

  document.querySelectorAll('.rsrc-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      var x = q();
      if (!x || readOnly() || revealKind(x) === b.dataset.rsrc) return;
      var k = b.dataset.rsrc;
      if (k !== 'youtube') delete x.revealYoutube;
      if (k !== 'file') delete x.revealVideoFile;
      if (k === 'youtube') x.revealYoutube = '';
      if (k === 'file') x.revealVideoFile = '';
      previewReveal = k !== 'same';
      markDirty();
      renderVideo(x);
      renderWarnings();
      if (k === 'youtube') $('f-reveal-yt').focus();
      if (k === 'file') $('f-reveal-file').focus();
    });
  });
  // Keep the (maybe empty) value: it still says which kind of reveal video this is.
  $('f-reveal-yt').addEventListener('input', function () {
    var x = q();
    if (!x || readOnly()) return;
    x.revealYoutube = $('f-reveal-yt').value.trim();
    previewReveal = true;
    markDirty();
    renderVideo(x);
  });
  $('f-reveal-file').addEventListener('input', function () {
    var x = q();
    if (!x || readOnly()) return;
    x.revealVideoFile = $('f-reveal-file').value.trim().replace(/\\/g, '/');
    previewReveal = true;
    markDirty();
    renderVideo(x);
  });
  $('pick-reveal-file').addEventListener('click', function () { if (q()) openMedia('video', 'revealVideoFile'); });
  document.querySelectorAll('.pv-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      var x = q();
      if (!x) return;
      previewReveal = b.dataset.pv === 'reveal';
      renderVideo(x);
    });
  });

  /** Before using the player for a clip: show the right video. False if it had to switch. */
  function previewFor(name) {
    var x = q();
    var want = name === 'revealClip' && revealKind(x) !== 'same';
    if (want === previewReveal) return true;
    previewReveal = want;
    renderVideo(x);
    return false;
  }

  function loadClipSource(x) {
    var key = null;
    if (previewReveal && revealKind(x) !== 'same') {
      key = revealKey(x);
    } else if (sourceKind(x) === 'youtube') {
      var id = youtubeId(x.youtube);
      if (id) key = 'youtube:' + id;
    } else if (x[fileField(x)]) {
      key = 'file:' + x[fileField(x)];
    }
    if (key === epKey) return;
    if (ep) ep.unload();
    clipStop = null;
    ep = null;
    epKey = key;
    ytError = null;
    showYtError();
    if (!key) return;
    if (key.indexOf('youtube:') === 0) {
      ep = youtube();
      ep.load(key.slice(8));
    } else {
      ep = filePlayer;
      ep.load(mediaUrl(key.slice(5)));
    }
  }

  function renderVideo(x) {
    var isAudio = x.type === 'audio';
    var src = sourceKind(x);
    $('clip-title').textContent = isAudio ? 'Audio' : 'Video';
    $('audio-note').hidden = !isAudio;
    document.querySelectorAll('.src-btn').forEach(function (b) { b.classList.toggle('on', b.dataset.source === src); });
    $('src-file').hidden = src !== 'file';
    $('src-youtube').hidden = src !== 'youtube';
    $('file-label').innerHTML = (isAudio ? 'Audio or video file' : 'Video file') + ' <em>inside the media folder</em>';
    $('pick-clip-file').textContent = isAudio ? 'Choose or upload an audio file…' : 'Choose or upload a video…';
    $('f-video').placeholder = isAudio ? 'music/song.mp3' : 'round2/scene.mp4';
    if (document.activeElement !== $('f-video')) $('f-video').value = x[fileField(x)] ? String(x[fileField(x)]) : '';
    $('whole-label').textContent = isAudio ? 'Whole track' : 'Whole video';
    $('reveal-tv-wrap').hidden = !isAudio;
    $('f-reveal-tv').checked = x.revealOnTv !== false;
    $('reveal-hint').textContent = isAudio
      ? (x.revealOnTv !== false ? 'plays on the TV, with picture, after the answer' : 'plays on the laptop after the answer')
      : 'plays on "Play full clip" after the answer';

    renderRevealSource(x);
    loadClipSource(x);
    $('video-box').hidden = !epKey;
    videoEl.hidden = !(ep && ep.kind === 'file');
    $('ed-yt').hidden = !(ep && ep.kind === 'youtube');

    CLIPS.forEach(function (name) {
      var el = clipEl(name);
      var c = x[name] && typeof x[name] === 'object' ? x[name] : null;
      var s = el.querySelector('.clip-start'), e = el.querySelector('.clip-end');
      if (document.activeElement !== s) s.value = c && c.start !== undefined ? String(c.start) : '';
      if (document.activeElement !== e) e.value = c && c.end !== undefined ? String(c.end) : '';
    });
    renderExtraClips(x);
    var whole = !x.revealClip;
    $('whole-video').checked = whole;
    clipEl('revealClip').classList.toggle('disabled', whole);
    updateTime();
  }

  function stopVideo() {
    if (ep && !ep.paused()) ep.pause();
    clipStop = null;
  }

  document.querySelectorAll('.src-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      var x = q();
      if (!x || readOnly() || sourceKind(x) === b.dataset.source) return;
      if (b.dataset.source === 'youtube') {
        if (x[fileField(x)] && !confirm('Use YouTube instead of the file "' + x[fileField(x)] + '"?')) return;
        delete x[fileField(x)];
        pickedFile.delete(x);
        x.youtube = '';
      } else {
        if (x.youtube && !confirm('Use a file from the media folder instead of the YouTube link?')) return;
        delete x.youtube;
        pickedFile.add(x);
      }
      markDirty();
      renderVideo(x);
      renderWarnings();
      if (b.dataset.source === 'youtube') $('f-youtube').focus();
    });
  });

  $('f-video').addEventListener('input', function () {
    var x = q();
    if (!x) return;
    setField(fileField(x), $('f-video').value.trim());
    renderVideo(x);
    renderWarnings();
  });

  $('f-reveal-tv').addEventListener('change', function () {
    var x = q();
    if (!x || readOnly()) return;
    if ($('f-reveal-tv').checked) delete x.revealOnTv; else x.revealOnTv = false;
    markDirty();
    renderVideo(x);
  });

  // ------------------------------------------ extra question segments (extraClips)

  var MAX_EXTRA = 7;

  function extraClipsOf(x) {
    return Array.isArray(x.extraClips) ? x.extraClips.map(function (c) { return c && typeof c === 'object' ? c : {}; }) : [];
  }

  function saveExtraClips(x, list) {
    if (list.length) x.extraClips = list; else delete x.extraClips;
    markDirty();
  }

  /** Plain seconds are saved as numbers; "m:ss" text is kept as typed. */
  function timeValue(v) {
    v = String(v).trim();
    return v === '' ? '' : /^\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  }

  function renderExtraClips(x, force) {
    var box = $('extra-clips');
    if (!force && box.contains(document.activeElement)) return;
    var list = extraClipsOf(x);
    var ro = readOnly();
    box.innerHTML = '';
    list.forEach(function (c, i) {
      var row = document.createElement('div');
      row.className = 'clip extra-clip';
      row.innerHTML =
        '<div class="clip-title">Segment ' + (i + 2) + ' <em>played with "Next segment" on /control</em></div>' +
        '<div class="clip-row">' +
        '<label class="field"><span>Start</span><input type="text" class="clip-start" placeholder="0"></label>' +
        '<button class="btn btn-small set-time" type="button" data-which="start">Set start here</button>' +
        '<label class="field"><span>End</span><input type="text" class="clip-end" placeholder="e.g. 0:25"></label>' +
        '<button class="btn btn-small set-time" type="button" data-which="end">Set end here</button>' +
        '<button class="btn btn-small play-clip" type="button">▶ Play segment</button>' +
        '<button class="btn btn-small remove-seg" type="button" title="Remove this segment">✕</button>' +
        '</div>';
      ['start', 'end'].forEach(function (which) {
        var input = row.querySelector('.clip-' + which);
        input.value = c[which] !== undefined ? String(c[which]) : '';
        input.disabled = ro;
        input.classList.toggle('field-error', input.value !== '' && isNaN(parseTime(c[which])));
        input.addEventListener('input', function () {
          var l = extraClipsOf(q());
          var v = timeValue(input.value);
          l[i] = Object.assign({}, l[i]);
          if (v === '') delete l[i][which]; else l[i][which] = v;
          saveExtraClips(q(), l);
          input.classList.toggle('field-error', v !== '' && isNaN(parseTime(v)));
          renderWarnings();
        });
      });
      row.querySelectorAll('.set-time').forEach(function (b) {
        b.disabled = ro;
        b.addEventListener('click', function () {
          if (!previewFor('questionClip')) {
            toast('The player now shows the question clip: find the moment, then click again.');
            return;
          }
          if (!ep) return;
          var t = round2(ep.time());
          var l = extraClipsOf(q());
          l[i] = Object.assign({}, l[i]);
          l[i][b.dataset.which] = t;
          saveExtraClips(q(), l);
          renderExtraClips(q(), true);
          renderWarnings();
        });
      });
      row.querySelector('.play-clip').addEventListener('click', function () {
        previewFor('questionClip');
        var seg = parsedClip(extraClipsOf(q())[i]);
        if (!ep || !seg) return;
        var p = ep;
        p.ready().then(function () {
          var range = Clip.rangeFor({ questionClip: seg }, 'question', p.duration());
          p.seek(range.start);
          clipStop = isFinite(range.end) ? { end: range.end } : null;
          var r = p.play();
          if (r && r.catch) r.catch(function () { toast('The browser blocked playback. Click the player once, then try again.', true); });
        }).catch(function (err) { toast(err.message, true); });
      });
      var rm = row.querySelector('.remove-seg');
      rm.disabled = ro;
      rm.addEventListener('click', function () {
        var l = extraClipsOf(q());
        l.splice(i, 1);
        saveExtraClips(q(), l);
        renderExtraClips(q(), true);
        renderWarnings();
      });
      box.appendChild(row);
    });
    $('add-segment').disabled = ro || list.length >= MAX_EXTRA;
  }

  $('add-segment').addEventListener('click', function () {
    var x = q();
    if (!x || readOnly()) return;
    var l = extraClipsOf(x);
    // Start where the previous segment ends (the question clip for the first one).
    var prev = l.length ? l[l.length - 1] : x.questionClip;
    var seg = {};
    if (prev && prev.end !== undefined && !isNaN(parseTime(prev.end))) seg.start = prev.end;
    l.push(seg);
    saveExtraClips(x, l);
    renderExtraClips(x, true);
    renderWarnings();
    var ends = $('extra-clips').querySelectorAll('.clip-end');
    if (ends.length) ends[ends.length - 1].focus();
  });

  function setClipValue(name, which, value) {
    var x = q();
    if (!x || readOnly()) return;
    var c = x[name] && typeof x[name] === 'object' ? x[name] : {};
    if (value === '' || value === undefined) delete c[which]; else c[which] = value;
    if (Object.keys(c).length) x[name] = c; else delete x[name];
    markDirty();
  }

  CLIPS.forEach(function (name) {
    var el = clipEl(name);
    ['start', 'end'].forEach(function (which) {
      var input = el.querySelector('.clip-' + which);
      input.addEventListener('input', function () {
        var v = input.value.trim();
        // Plain seconds are saved as numbers; "m:ss" text is kept as typed.
        setClipValue(name, which, v === '' ? '' : /^\d+(\.\d+)?$/.test(v) ? Number(v) : v);
        input.classList.toggle('field-error', v !== '' && isNaN(parseTime(v)));
        renderWarnings();
      });
    });
    el.querySelectorAll('.set-time').forEach(function (b) {
      b.addEventListener('click', function () {
        if (!previewFor(name)) {
          toast('The player now shows the ' + (previewReveal ? 'reveal video' : 'question clip') + ': find the moment, then click again.');
          return;
        }
        if (!ep) return;
        var t = round2(ep.time());
        setClipValue(name, b.dataset.which, t);
        el.querySelector('.clip-' + b.dataset.which).value = String(t);
        el.querySelector('.clip-' + b.dataset.which).classList.remove('field-error');
        renderWarnings();
      });
    });
    el.querySelector('.play-clip').addEventListener('click', function () {
      var x = q();
      if (!x) return;
      previewFor(name);
      if (!ep) return;
      var p = ep;
      p.ready().then(function () {
        var range = Clip.rangeFor({ questionClip: parsedClip(x.questionClip), revealClip: parsedClip(x.revealClip) },
          name === 'revealClip' ? 'full' : 'question', p.duration());
        p.seek(range.start);
        clipStop = isFinite(range.end) ? { end: range.end } : null;
        var r = p.play();
        if (r && r.catch) r.catch(function () { toast('The browser blocked playback. Click the player once, then try again.', true); });
      }).catch(function (err) { toast(err.message, true); });
    });
  });

  function parsedClip(c) {
    if (!c || typeof c !== 'object') return null;
    var s = c.start === undefined ? 0 : parseTime(c.start);
    var e = parseTime(c.end);
    return { start: isNaN(s) ? 0 : s, end: isNaN(e) ? Infinity : e };
  }

  $('whole-video').addEventListener('change', function () {
    var x = q();
    if (!x || readOnly()) return;
    if ($('whole-video').checked) {
      delete x.revealClip;
    } else {
      var qc = parsedClip(x.questionClip);
      var d = ep && ep.duration();
      var end = d ? round2(d) : qc && isFinite(qc.end) ? qc.end : 10;
      x.revealClip = { start: qc ? qc.start : 0, end: end };
    }
    markDirty();
    renderVideo(x);
    renderWarnings();
  });

  document.querySelectorAll('.step').forEach(function (b) {
    b.addEventListener('click', function () { step(Number(b.dataset.step)); });
  });

  function step(seconds) {
    if (!ep) return;
    ep.pause();
    clipStop = null;
    var d = ep.duration() || Infinity;
    ep.seek(Math.max(0, Math.min(d, ep.time() + seconds)));
    setTimeout(updateTime, 150);
  }

  videoEl.addEventListener('keydown', function (e) {
    var k = e.key;
    if (k === 'k' || k === 'K') { e.preventDefault(); if (videoEl.paused) videoEl.play(); else videoEl.pause(); }
    else if (k === 'j' || k === 'J') { e.preventDefault(); step(-1); }
    else if (k === 'l' || k === 'L') { e.preventDefault(); step(1); }
    else if (k === ',') { e.preventDefault(); step(-0.04); }
    else if (k === '.') { e.preventDefault(); step(0.04); }
  });

  function updateTime() {
    $('v-time').textContent = ep ? fmtTime(ep.time() || 0) + ' / ' + fmtTime(ep.duration() || NaN) : '–';
  }

  (function tick() {
    if (ep && clipStop && !ep.paused() && Clip.shouldStop(ep.time(), clipStop)) {
      ep.pause();
      ep.seek(clipStop.end);
      clipStop = null;
    }
    if (ep && !ep.paused()) updateTime();
    requestAnimationFrame(tick);
  })();
  ['seeked', 'loadedmetadata', 'pause', 'timeupdate'].forEach(function (ev) { videoEl.addEventListener(ev, updateTime); });
  videoEl.addEventListener('seeking', function () { if (videoEl.paused) clipStop = null; });
  // YouTube has no seek events; refresh the readout now and then while paused.
  setInterval(function () { if (ep && ep.kind === 'youtube') updateTime(); }, 500);

  // ------------------------------------------------------------------ media browser

  var media = { kind: 'image', field: 'imageFile', files: [] };

  document.querySelectorAll('.pick-media').forEach(function (b) {
    b.addEventListener('click', function () { openMedia(b.dataset.kind, b.dataset.field); });
  });
  $('pick-clip-file').addEventListener('click', function () {
    var x = q();
    if (x) openMedia(x.type === 'audio' ? 'audio' : 'video', fileField(x));
  });

  /** Renames a file in the media folder (same folder, same extension) and points every
   * question of the open set that used it to the new name. */
  function renameMediaFile(file) {
    if (!file || readOnly()) return;
    file = String(file).trim().replace(/\\/g, '/');
    var slash = file.lastIndexOf('/');
    var folder = slash === -1 ? '' : file.slice(0, slash + 1);
    var oldName = file.slice(slash + 1);
    var dot = oldName.lastIndexOf('.');
    var ext = dot > 0 ? oldName.slice(dot) : '';
    var base = dot > 0 ? oldName.slice(0, dot) : oldName;
    var input = prompt('New name for "' + file + '" (the ' + (ext || 'file') + ' extension stays):', base);
    if (input === null) return;
    input = input.trim();
    input = withoutExt(input, ext);
    if (!input || input === base) return;
    var name = input + ext;
    var body = { from: file, name: name, set: cur && cur.name };
    api('/media/rename', { method: 'POST', body: body }).catch(function (err) {
      if (!(err.data && err.data.usedIn)) throw err;
      if (!confirm('"' + file + '" is also used in: ' + err.data.usedIn.join(', ') +
        '.\n\nThose questions would show the picture as missing until you change them there.\n\nRename anyway?')) return null;
      body.force = true;
      return api('/media/rename', { method: 'POST', body: body });
    }).then(function (res) {
      if (!res) return;
      var n = replaceMediaRefs(cur.doc, res.from, res.path);
      if (n) markDirty();
      renderList();
      renderForm();
      scheduleCheck();
      toast('Renamed to ' + folder + name + (n ? ' · save to keep the change in this set' : ''));
    }).catch(function (err) { toast(err.message, true); });
  }

  /** Points every string in the document equal to media path `from` to `to`. Returns the count. */
  function replaceMediaRefs(doc, from, to) {
    var n = 0;
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      Object.keys(o).forEach(function (k) {
        var v = o[k];
        if (typeof v === 'string' && v.trim().replace(/\\/g, '/') === from) { o[k] = to; n++; } else walk(v);
      });
    })(doc);
    return n;
  }

  function openMedia(kind, field) {
    media.kind = kind;
    media.field = field;
    $('md-title').textContent = kind === 'video' ? 'Choose a video' : kind === 'audio' ? 'Choose an audio or video file' : 'Choose a picture';
    $('md-file').accept = kind === 'video' ? 'video/*,.mkv,.mov' : kind === 'audio' ? 'audio/*,video/*,.mkv,.mov,.opus,.flac' : 'image/*';
    var currentFile = mediaFieldValue(field);
    if (!currentFile && /^clue:/.test(field)) {
      // A new picture: start in the folder of the question's other pictures.
      var others = q() ? cluesOf(q()).filter(function (c) { return c.imageFile; }) : [];
      if (others.length) currentFile = String(others[others.length - 1].imageFile);
    }
    var folder = currentFile.indexOf('/') !== -1 ? currentFile.slice(0, currentFile.lastIndexOf('/')) : '';
    var last = '';
    try { last = localStorage.getItem(LAST_FOLDER_KEY) || ''; } catch (e) { /* ignore */ }
    $('md-folder').value = folder || last;
    $('md-search').value = '';
    $('media-dialog').showModal();
    $('md-search').focus();
    refreshMedia();
  }

  function refreshMedia() {
    $('md-list').innerHTML = '<div class="md-empty muted">Loading…</div>';
    return api('/media').then(function (data) {
      media.files = data.files || [];
      renderMedia();
    }).catch(function (err) {
      $('md-list').innerHTML = '<div class="md-empty muted">' + Highlight.escapeHtml(err.message) + '</div>';
    });
  }

  function renderMedia() {
    var list = $('md-list');
    var term = $('md-search').value.trim().toLowerCase();
    var currentFile = mediaFieldValue(media.field);
    var files = media.files.filter(function (f) {
      var ok = media.kind === 'audio' ? f.kind === 'audio' || f.kind === 'video' : f.kind === media.kind;
      return ok && (!term || f.path.toLowerCase().indexOf(term) !== -1);
    });
    list.innerHTML = '';
    if (!files.length) {
      list.innerHTML = '<div class="md-empty muted">' + (term ? 'No matching files.' :
        'No ' + (media.kind === 'video' ? 'videos' : media.kind === 'audio' ? 'audio or video files' : 'pictures') + ' in the media folder yet. Upload some above.') + '</div>';
      return;
    }
    var lastFolder = null;
    files.forEach(function (f) {
      var folder = f.path.indexOf('/') !== -1 ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
      if (folder !== lastFolder) {
        lastFolder = folder;
        var h = document.createElement('div');
        h.className = 'md-folder';
        h.textContent = folder ? folder + '/' : '(top of media folder)';
        list.appendChild(h);
      }
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'md-item' + (f.path === currentFile ? ' current' : '');
      b.title = f.path + ' · ' + (f.size / 1048576).toFixed(1) + ' MB';
      var thumb = document.createElement('div');
      thumb.className = 'md-thumb';
      if (f.kind === 'image') {
        var img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = '';
        img.src = '/thumbs/' + f.path.split('/').map(encodeURIComponent).join('/');
        thumb.appendChild(img);
      } else {
        thumb.textContent = f.kind === 'audio' ? '🎵' : '🎬';
      }
      var name = document.createElement('div');
      name.className = 'md-name';
      name.textContent = f.path.slice(folder ? folder.length + 1 : 0);
      b.appendChild(thumb);
      b.appendChild(name);
      b.addEventListener('click', function () { chooseMedia(f.path); });
      list.appendChild(b);
    });
  }

  /** Current file of a media field: a question field, or "clue:<n>" / "clue:new". */
  function mediaFieldValue(field) {
    var x = q();
    if (!x) return '';
    var m = /^clue:(\d+)$/.exec(field);
    if (m) { var c = cluesOf(x)[Number(m[1])]; return c && c.imageFile ? String(c.imageFile) : ''; }
    if (/^clue:/.test(field)) return '';
    return x[field] ? String(x[field]) : '';
  }

  function chooseMedia(path) {
    var x = q();
    $('media-dialog').close();
    if (!x || readOnly()) return;
    if (/^clue:/.test(media.field)) {
      var l = cluesOf(x);
      var m = /^clue:(\d+)$/.exec(media.field);
      if (m && l[Number(m[1])]) l[Number(m[1])] = Object.assign({}, l[Number(m[1])], { imageFile: path });
      else l.push({ imageFile: path });
      saveClues(x, l);
      renderClueList(x, true);
      renderWarnings();
      return;
    }
    setField(media.field, path);
    if (media.field === 'revealVideoFile') {
      x.revealVideoFile = path;
      delete x.revealYoutube;
      previewReveal = true;
      markDirty();
      renderVideo(x);
      renderWarnings();
      return;
    }
    var clipFile = media.field === 'videoFile' || media.field === 'audioFile';
    var input = clipFile ? $('f-video') : $('f-image');
    input.value = path;
    if (clipFile) renderVideo(x); else { renderImage(x); if (x.type === 'grid') renderGrid(x); }
    renderWarnings();
    scheduleCheck();
  }

  $('md-search').addEventListener('input', renderMedia);
  $('md-file').addEventListener('change', function () {
    upload(Array.prototype.slice.call($('md-file').files));
    $('md-file').value = '';
  });

  var drop = $('md-drop');
  $('media-dialog').addEventListener('dragover', function (e) {
    if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') !== -1) {
      e.preventDefault();
      drop.classList.add('over');
    }
  });
  $('media-dialog').addEventListener('dragleave', function (e) {
    if (e.target === $('media-dialog') || !$('media-dialog').contains(e.relatedTarget)) drop.classList.remove('over');
  });
  $('media-dialog').addEventListener('drop', function (e) {
    drop.classList.remove('over');
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    upload(Array.prototype.slice.call(e.dataTransfer.files));
  });

  function kindOf(name) {
    if (/\.(png|jpe?g|gif|webp|avif|svg|bmp|tiff?)$/i.test(name)) return 'image';
    if (/\.(mp4|m4v|webm|ogv|mov|mkv)$/i.test(name)) return 'video';
    if (/\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)$/i.test(name)) return 'audio';
    return null;
  }

  function upload(files) {
    var folder = $('md-folder').value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    try { localStorage.setItem(LAST_FOLDER_KEY, folder); } catch (e) { /* ignore */ }
    var wanted = files.filter(function (f) { return kindOf(f.name); });
    if (wanted.length < files.length) toast('Skipped files that are not pictures or videos', true);
    // Pictures: name each one before it is copied (the extension stays).
    var jobs = [];
    for (var k = 0; k < wanted.length; k++) {
      var file = wanted[k];
      var name = media.kind === 'image' && kindOf(file.name) === 'image'
        ? askUploadName(file.name, k + 1, wanted.length) : file.name;
      if (name) jobs.push({ file: file, name: name });
    }
    var uploaded = [];
    var chain = Promise.resolve();
    jobs.forEach(function (job, i) {
      chain = chain.then(function () {
        return sendFile(job.file, job.name, folder, false, i + 1, jobs.length).then(function (res) { if (res) uploaded.push(res); });
      });
    });
    chain.then(function () {
      $('md-progress').hidden = true;
      return refreshMedia();
    }).then(function () {
      var match = uploaded.filter(function (u) {
        return u.kind === media.kind || (media.kind === 'audio' && u.kind === 'video');
      });
      if (uploaded.length) toast('Uploaded ' + uploaded.length + ' file' + (uploaded.length === 1 ? '' : 's'));
      // One file of the right kind: use it straight away.
      if (match.length === 1 && uploaded.length === 1) chooseMedia(match[0].path);
    });
  }

  /** A typed name without the file's own extension or any other media extension ("ra.jpg" → "ra"):
   * the file keeps its real extension. */
  function withoutExt(input, ext) {
    if (ext && input.toLowerCase().slice(-ext.length) === ext.toLowerCase()) return input.slice(0, -ext.length).trim();
    var dot = input.lastIndexOf('.');
    return dot > 0 && kindOf(input) ? input.slice(0, dot).trim() : input;
  }

  /** Asks for the name of a picture about to be uploaded. Null: skip this file. */
  function askUploadName(original, n, total) {
    var dot = original.lastIndexOf('.');
    var ext = dot > 0 ? original.slice(dot) : '';
    var base = dot > 0 ? original.slice(0, dot) : original;
    var msg = 'Name for the picture "' + original + '"' + (total > 1 ? ' (' + n + ' of ' + total + ')' : '') +
      '.\nThe ' + ext + ' extension stays. Cancel skips this file.';
    for (;;) {
      var input = prompt(msg, base);
      if (input === null) return null;
      input = input.trim();
      input = withoutExt(input, ext);
      var name = input + ext;
      var err = !input ? 'Enter a name' :
        /[<>:"/\\|?*\u0000-\u001f]/.test(input) ? 'These characters are not allowed: < > : " / \\ | ? *' :
        /^\.|[. ]$/.test(input) ? 'The name must not start with a dot or end with a dot or space' :
        name.length > 120 ? 'The name is too long (max 120 characters)' : null;
      if (!err) return name;
      alert(err);
      base = input;
    }
  }

  function sendFile(file, name, folder, overwrite, n, total) {
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      var url = '/api/editor/media?name=' + encodeURIComponent(name) +
        (folder ? '&folder=' + encodeURIComponent(folder) : '') + (overwrite ? '&overwrite=1' : '');
      xhr.open('POST', url);
      xhr.setRequestHeader('X-Trivia-Editor', '1');
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      var prog = $('md-progress');
      prog.hidden = false;
      var label = prog.querySelector('.label');
      var bar = prog.querySelector('.bar');
      xhr.upload.onprogress = function (e) {
        if (!e.lengthComputable) return;
        var pct = Math.round((e.loaded / e.total) * 100);
        bar.style.width = (pct * 0.6) + '%';
        label.textContent = 'Uploading ' + name + (total > 1 ? ' (' + n + ' of ' + total + ')' : '') + ': ' + pct + '%';
      };
      xhr.onload = function () {
        var data = null;
        try { data = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ }
        if (xhr.status === 201) return resolve(data);
        if (xhr.status === 409 && data && data.existing) {
          if (confirm('"' + data.existing + '" is already in the media folder.\n\nOK: replace it with the new file.\nCancel: keep and use the existing file.')) {
            var exactName = data.existing.slice(data.existing.lastIndexOf('/') + 1);
            if (exactName !== name) {
              toast('A file with the same name in different letter case exists; rename your file first.', true);
              return resolve(null);
            }
            return sendFile(file, name, folder, true, n, total).then(resolve);
          }
          return resolve({ path: data.existing, kind: kindOf(data.existing) });
        }
        toast((data && data.error) || ('Upload failed (' + xhr.status + ')'), true);
        resolve(null);
      };
      xhr.onerror = function () { toast('Upload failed: lost connection to the server', true); resolve(null); };
      xhr.send(file);
    });
  }

  // ------------------------------------------------------------------ start

  loadSets().then(function () {
    var params = new URLSearchParams(location.search);
    var want = params.get('set');
    var last = null;
    try { last = localStorage.getItem(LAST_SET_KEY); } catch (e) { /* ignore */ }
    var names = sets.map(function (s) { return s.name; });
    var name = [want, last, activeSet, 'questions'].find(function (n) { return n && names.indexOf(n) !== -1; }) || names[0];
    if (name) return openSet(name, { force: true });
  }).catch(function (err) {
    var b = $('banner');
    b.hidden = false;
    b.className = 'banner error';
    b.textContent = err.status === 403 ? err.message : 'Could not load the question sets: ' + err.message;
  });

  window.TriviaEditor = {
    state: function () { return { cur: cur, sel: sel, dirty: dirty, tryReveals: tryReveals }; },
  };
})();
