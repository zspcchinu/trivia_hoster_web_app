/* Controller press detection and team pairing, shared by /control and the Node tests.
 *
 * The browser Gamepad API has no "button pressed" events: the page polls
 * navigator.getGamepads() every animation frame and compares with the previous poll.
 * A press is any button going from up to down. Pads are identified by their slot
 * index plus their id string (identical controllers have identical ids, so pairing is
 * done by "press a button on Team X's controller" rather than remembered serials). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GamepadCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function padKey(pad) {
    return pad.index + '|' + pad.id;
  }

  /** Tracks button state between polls. */
  function createTracker() {
    var prev = new Map(); // padKey -> boolean[]

    /**
     * pads: result of navigator.getGamepads() (may contain nulls).
     * timeOrigin: performance.timeOrigin, to turn pad timestamps into epoch ms.
     * Returns presses sorted by time: [{ index, id, button, at }].
     */
    function update(pads, timeOrigin, now) {
      var presses = [];
      var seen = new Set();
      for (var i = 0; i < (pads ? pads.length : 0); i++) {
        var pad = pads[i];
        if (!pad || pad.connected === false) continue;
        var key = padKey(pad);
        seen.add(key);
        var before = prev.get(key);
        var current = [];
        for (var b = 0; b < pad.buttons.length; b++) {
          var btn = pad.buttons[b];
          var down = !!(btn && (btn.pressed || btn.value > 0.5));
          current.push(down);
          // First sighting counts as "all up" only if nothing is held, so a pad that
          // appears because someone pressed a button registers that press.
          if (down && !(before && before[b])) {
            var at = pad.timestamp ? timeOrigin + pad.timestamp : now;
            presses.push({ index: pad.index, id: pad.id, button: b, at: at });
          }
        }
        prev.set(key, current);
      }
      prev.forEach(function (_, key) { if (!seen.has(key)) prev.delete(key); });
      presses.sort(function (a, b) { return a.at - b.at; });
      return presses;
    }

    return { update: update };
  }

  /** mapping: { teamId: { index, id } }. Returns a new mapping with pad assigned to teamId. */
  function assign(mapping, teamId, pad) {
    var next = {};
    Object.keys(mapping || {}).forEach(function (t) {
      var m = mapping[t];
      // A pad can only belong to one team.
      if (t !== teamId && !(m.index === pad.index && m.id === pad.id)) next[t] = m;
    });
    next[teamId] = { index: pad.index, id: pad.id };
    return next;
  }

  /** Team paired to this pad, or null. */
  function teamFor(mapping, pad) {
    var keys = Object.keys(mapping || {});
    for (var i = 0; i < keys.length; i++) {
      var m = mapping[keys[i]];
      if (m.index === pad.index && m.id === pad.id) return keys[i];
    }
    return null;
  }

  /** Removes teams that no longer exist. */
  function prune(mapping, teamIds) {
    var next = {};
    Object.keys(mapping || {}).forEach(function (t) {
      if (teamIds.indexOf(t) !== -1) next[t] = mapping[t];
    });
    return next;
  }

  /** Friendlier name for common controllers ("Xbox 360 Controller (XInput STANDARD GAMEPAD)" -> "Xbox 360 Controller"). */
  function shortName(id) {
    var s = String(id || 'Controller').replace(/\s*\((STANDARD GAMEPAD|XInput)[^)]*\)\s*/gi, ' ')
      .replace(/\s*\(?\s*Vendor:.*$/i, '').replace(/\s+/g, ' ').trim();
    return s || 'Controller';
  }

  return { createTracker: createTracker, assign: assign, teamFor: teamFor, prune: prune, shortName: shortName };
});
