/* Reads game controllers on /control and turns presses into team buzzes.
 * Browsers only give controller input to a visible page, so the /control window must
 * not be minimised (it doesn't need to be the active window). Pairings are kept in
 * localStorage because controller slots are local to this browser. */
(function () {
  'use strict';

  var STORAGE_KEY = 'trivia.controllerPairs.v1';
  var supported = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
  var tracker = GamepadCore.createTracker();
  var mapping = load();
  var pairingTeam = null;
  var handlers = {};
  var lastConnected = '';

  function load() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch (e) { return {}; }
  }
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(mapping)); } catch (e) { /* private mode */ }
  }

  function pads() {
    try { return supported ? Array.prototype.slice.call(navigator.getGamepads() || []) : []; } catch (e) { return []; }
  }

  function connectedPads() {
    return pads().filter(function (p) { return p && p.connected !== false; });
  }

  function padFor(m) {
    return connectedPads().find(function (p) { return p.index === m.index && p.id === m.id; }) || null;
  }

  function rumblePad(pad) {
    if (!pad || !GamepadCore.canRumble(pad)) return;
    try {
      var p = pad.vibrationActuator.playEffect('dual-rumble', { duration: 250, strongMagnitude: 1, weakMagnitude: 1 });
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* ignore */ }
  }

  function loop() {
    var list = pads();
    var presses = tracker.update(list, performance.timeOrigin || 0, Date.now());
    presses.forEach(function (press) {
      if (pairingTeam) {
        var team = pairingTeam;
        pairingTeam = null;
        mapping = GamepadCore.assign(mapping, team, press);
        save();
        if (handlers.onPaired) handlers.onPaired(team, press);
        return;
      }
      var teamId = GamepadCore.teamFor(mapping, press);
      if (handlers.onPress) handlers.onPress(teamId, press);
    });
    // Notice (dis)connections even without button presses.
    var sig = connectedPads().map(function (p) { return p.index + ':' + p.id; }).join(',');
    if (sig !== lastConnected) {
      lastConnected = sig;
      if (handlers.onChange) handlers.onChange();
    }
    requestAnimationFrame(loop);
  }

  window.Controllers = {
    supported: supported,
    start: function (h) {
      handlers = h || {};
      if (!supported) return;
      window.addEventListener('gamepadconnected', function () { if (handlers.onChange) handlers.onChange(); });
      window.addEventListener('gamepaddisconnected', function () { if (handlers.onChange) handlers.onChange(); });
      requestAnimationFrame(loop);
    },
    pair: function (teamId) { pairingTeam = teamId; },
    cancelPair: function () { pairingTeam = null; },
    pairingTeam: function () { return pairingTeam; },
    unpair: function (teamId) {
      delete mapping[teamId];
      save();
    },
    /** Forget pairings for teams that were removed. */
    prune: function (teamIds) {
      var next = GamepadCore.prune(mapping, teamIds);
      if (Object.keys(next).length !== Object.keys(mapping).length) { mapping = next; save(); }
    },
    /** { paired, connected, name, rumble } for a team. rumble is null until the pad is seen. */
    status: function (teamId) {
      var m = mapping[teamId];
      if (!m) return { paired: false, connected: false, name: null, rumble: null };
      var pad = padFor(m);
      return {
        paired: true, connected: !!pad, name: GamepadCore.shortName(m.id),
        rumble: pad ? GamepadCore.canRumble(pad) : null,
      };
    },
    connectedCount: function () { return connectedPads().length; },
    /** What the browser reports for each connected pad, plus which team it is paired to. */
    details: function () {
      return connectedPads().map(function (p) {
        var d = GamepadCore.describePad(p);
        d.teamId = GamepadCore.teamFor(mapping, { index: p.index, id: p.id });
        return d;
      });
    },
    /** Short rumble on a team's controller (Chrome/Edge; ignored where unsupported). */
    rumble: function (teamId) {
      var m = mapping[teamId];
      if (m) rumblePad(padFor(m));
    },
    /** Rumble whatever pad is in a browser slot (the "Test rumble" button). */
    rumbleSlot: function (index) {
      rumblePad(connectedPads().find(function (p) { return p.index === index; }));
    },
  };
})();
