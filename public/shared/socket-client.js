/* Thin wrapper around the Socket.IO client used by every page.
 * Socket.IO reconnects automatically; the server sends a full snapshot on every
 * (re)connect, so pages only need to render whatever they receive. */
(function () {
  'use strict';

  function connectTrivia(role, handlers) {
    handlers = handlers || {};
    var socket = io({
      auth: { role: role },
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
    });
    var status = function (s) { if (handlers.onStatus) handlers.onStatus(s); };

    socket.on('connect', function () { status('connected'); });
    socket.on('disconnect', function () { status('disconnected'); });
    socket.io.on('reconnect_attempt', function () { status('reconnecting'); });
    socket.on('questions', function (q) { if (handlers.onQuestions) handlers.onQuestions(q); });
    socket.on('state', function (s) { if (handlers.onState) handlers.onState(s); });

    return {
      socket: socket,
      /** Sends a command; resolves with the server's ack, or { ok:false } after 3 s. */
      send: function (cmd) {
        return new Promise(function (resolve) {
          if (!socket.connected) return resolve({ ok: false, error: 'not connected' });
          socket.timeout(3000).emit('cmd', cmd, function (err, ack) {
            resolve(err ? { ok: false, error: 'no response from server' } : ack);
          });
        });
      },
    };
  }

  window.connectTrivia = connectTrivia;
})();
