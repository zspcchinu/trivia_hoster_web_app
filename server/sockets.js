'use strict';

// Socket.IO protocol
//   client -> server
//     handshake auth: { role: 'display' | 'control' }
//     'cmd'      (control only) { type, ... } with optional ack callback;
//                { type: 'useSet', name } loads another question set (data/<name>.json)
//     'playback' (display, or control for audio) { questionId, cmdSeq, mode, status, time, duration, error }
//   server -> client
//     'questions' full question payload (on connect and whenever questions.json changes)
//     'state'     full state snapshot   (on connect and after every change)
//
// Every connect (including an automatic reconnect) gets the full snapshot, so a refreshed
// TV page renders the current game immediately.

const ROLES = new Set(['display', 'control']);
const DISPLAY_ROOM = 'displays';

/** A state snapshot with the server's clock, so pages can count down the answer timer. */
const withClock = (s) => ({ ...s, serverNow: Date.now() });

function attachSockets(io, { state, questions, log = console, switchSet = null }) {
  const displayCount = () => {
    const room = io.of('/').adapter.rooms.get(DISPLAY_ROOM);
    return room ? room.size : 0;
  };

  io.on('connection', (socket) => {
    const auth = socket.handshake.auth || {};
    const role = ROLES.has(auth.role) ? auth.role : 'viewer';

    if (role === 'display') {
      socket.join(DISPLAY_ROOM);
      state.setDisplays(displayCount());
    }

    socket.emit('questions', questions.toJSON());
    socket.emit('state', withClock(state.get()));

    socket.on('cmd', (cmd, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (role !== 'control') return reply({ ok: false, error: 'only the control page can send commands' });
      try {
        // Switching question sets loads a different file, so it isn't a pure state command.
        if (cmd && cmd.type === 'useSet') {
          if (!switchSet) return reply({ ok: false, error: 'question sets are not available' });
          if (cmd.name === state.get().activeSet) return reply({ ok: true, changed: false });
          switchSet(String(cmd.name));
          return reply({ ok: true, changed: true });
        }
        const changed = state.dispatch(cmd);
        reply({ ok: true, changed });
      } catch (err) {
        if (!err.status) log.error('command failed', cmd, err);
        reply({ ok: false, error: err.message });
      }
    });

    // Playback reports come from whichever page plays the clip: the TV, or /control for
    // audio questions (see Clip.playsOn).
    socket.on('playback', (report) => {
      if (role !== 'display' && role !== 'control') return;
      state.reportPlayback(report, role);
    });

    socket.on('disconnect', () => {
      if (role === 'display') state.setDisplays(displayCount());
    });
  });

  state.on('change', (s) => io.emit('state', withClock(s)));
  questions.on('change', () => {
    io.emit('questions', questions.toJSON());
    state.revalidate();
  });
}

module.exports = { attachSockets };
