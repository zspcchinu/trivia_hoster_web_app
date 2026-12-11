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
    /** { paired, connected, name } for a team. */
    status: function (teamId) {
      var m = mapping[teamId];
      if (!m) return { paired: false, connected: false, name: null };
      var live = connectedPads().some(function (p) { return p.index === m.index && p.id === m.id; });
      return { paired: true, connected: live, name: GamepadCore.shortName(m.id) };
    },
    connectedCount: function () { return connectedPads().length; },
    /** Short rumble on a team's controller (Chrome/Edge; ignored where unsupported). */
    rumble: function (teamId) {
      var m = mapping[teamId];
      if (!m) return;
      var pad = connectedPads().find(function (p) { return p.index === m.index && p.id === m.id; });
      var act = pad && pad.vibrationActuator;
      if (act && act.playEffect) {
        act.playEffect('dual-rumble', { duration: 250, strongMagnitude: 1, weakMagnitude: 1 }).catch(function () {});
      }
    },
  };
})();
