/* Clip playback on /display: video questions, and audio questions whose reveal plays on
 * the TV. The logic lives in shared/clip-driver.js; this file wires it to the page. */
(function () {
  'use strict';

  var videoEl = document.getElementById('video');
  var ytBox = document.getElementById('yt');
  var filePlayer = Players.createFilePlayer(videoEl);

  var driver = ClipDriver.create({
    where: 'display',
    filePlayer: filePlayer,
    youtubePlayer: function () { return Players.createYouTubePlayer(ytBox, { controls: false }); },
    report: function (payload) {
      var d = window.TriviaDisplay;
      if (d && d.conn) d.conn.socket.emit('playback', payload);
    },
    onShow: function (kind) {
      videoEl.hidden = kind === 'youtube';
      ytBox.hidden = kind !== 'youtube';
    },
    mutedHint: 'Playing muted: click the display page once to enable sound',
  });

  window.DisplayVideo = { update: driver.update, unlock: driver.unlock, driver: driver };
})();
