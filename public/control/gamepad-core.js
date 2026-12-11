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

  // Exact USB vendor:product matches; these always win over what the browser calls the device.
  var KNOWN_DEVICES = {
    '18d1:9400': 'Stadia Controller',
  };
  // Vendor-only fallbacks, used when the browser gives a generic or "unknown" name.
  var KNOWN_VENDORS = {
    '045e': 'Xbox Controller',
    '054c': 'PlayStation Controller',
    '057e': 'Nintendo Controller',
    '2dc8': '8BitDo Controller',
    '1949': 'Amazon Luna Controller',
    '0171': 'Amazon Luna Controller',
    '18d1': 'Google Controller',
    '28de': 'Steam Controller',
    '046d': 'Logitech Controller',
    '0e6f': 'PDP Controller',
    '0f0d': 'Hori Controller',
    '24c6': 'PowerA Controller',
    '20d6': 'PowerA Controller',
  };
  var GENERIC_NAME = /^(unknown( (device|gamepad|controller))?|gamepad|controller|joystick|usb (gamepad|joystick)|wireless controller|bluetooth (gamepad|controller)|hid[- ]compliant game controller)$/i;

  /** USB vendor/product ids from a gamepad id string, lower-case hex, or nulls.
   * Chrome/Edge: "Name (STANDARD GAMEPAD Vendor: 18d1 Product: 9400)". Firefox: "18d1-9400-Name". */
  function parseIds(id) {
    var s = String(id || '');
    var m = /Vendor:\s*([0-9a-f]{1,4})\b.*?Product:\s*([0-9a-f]{1,4})\b/i.exec(s);
    if (!m) m = /^([0-9a-f]{1,4})-([0-9a-f]{1,4})-/i.exec(s);
    if (!m) return { vendor: null, product: null };
    function pad4(h) { return ('0000' + h.toLowerCase()).slice(-4); }
    return { vendor: pad4(m[1]), product: pad4(m[2]) };
  }

  /** Friendlier name ("Xbox 360 Controller (XInput STANDARD GAMEPAD)" -> "Xbox 360 Controller";
   * "Unknown Device (Vendor: 18d1 Product: 9400)" -> "Stadia Controller"). */
  function shortName(id) {
    var ids = parseIds(id);
    var key = ids.vendor ? ids.vendor + ':' + ids.product : null;
    if (key && KNOWN_DEVICES[key]) return KNOWN_DEVICES[key];
    var s = String(id || '')
      .replace(/^[0-9a-f]{1,4}-[0-9a-f]{1,4}-/i, '')
      .replace(/\s*\((STANDARD GAMEPAD|XInput)[^)]*\)\s*/gi, ' ')
      .replace(/\s*\(?\s*Vendor:.*$/i, '').replace(/\s+/g, ' ').trim();
    if ((!s || GENERIC_NAME.test(s)) && ids.vendor && KNOWN_VENDORS[ids.vendor]) return KNOWN_VENDORS[ids.vendor];
    return s || 'Controller';
  }

  /** True if the browser offers rumble for this pad (Chrome/Edge only do so for devices they recognise). */
  function canRumble(pad) {
    var act = pad && pad.vibrationActuator;
    if (!act || typeof act.playEffect !== 'function') return false;
    if (act.effects && typeof act.effects.indexOf === 'function') return act.effects.indexOf('dual-rumble') !== -1;
    if (act.type && act.type !== 'dual-rumble') return false;
    return true;
  }

  /** What the browser reports about one pad, for the diagnostics panel. */
  function describePad(pad) {
    var ids = parseIds(pad && pad.id);
    return {
      index: pad ? pad.index : null,
      id: pad ? String(pad.id || '') : '',
      name: shortName(pad && pad.id),
      vendor: ids.vendor,
      product: ids.product,
      mapping: (pad && pad.mapping) || '',
      buttons: pad && pad.buttons ? pad.buttons.length : 0,
      axes: pad && pad.axes ? pad.axes.length : 0,
      rumble: canRumble(pad),
    };
  }

  return {
    createTracker: createTracker, assign: assign, teamFor: teamFor, prune: prune,
    shortName: shortName, parseIds: parseIds, canRumble: canRumble, describePad: describePad,
  };
});
