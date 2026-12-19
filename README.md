# Trivia Host

Run a trivia night from your laptop. One small server serves two pages:

| Page | Where it goes | What it does |
|---|---|---|
| **`/display`** | Fullscreen on the TV or second monitor | Shows whatever the host chooses. It has no controls. |
| **`/control`** | The host's laptop screen | Choose questions, reveal answers, show images and play video clips. |

Everything runs locally. No internet connection or account is needed during the game.

---

## 1. Setup

You need **Node.js LTS** (version 20 or newer). Git is optional; you only need it to clone the repository.

### Windows

1. Install Node.js LTS from <https://nodejs.org>, or from PowerShell:
   ```powershell
   winget install -e --id OpenJS.NodeJS.LTS
   ```
2. **Open a new terminal** (or restart VS Code) so `node` and `npm` are found. Then check:
   ```powershell
   node --version
   ```
3. In the project folder, run:
   ```powershell
   npm install
   ```

### Linux

1. Install Node.js LTS with your package manager, [NodeSource](https://github.com/nodesource/distributions), or
   [nvm](https://github.com/nvm-sh/nvm):
   ```bash
   nvm install --lts
   node --version
   ```
2. In the project folder, run:
   ```bash
   npm install
   ```

`npm install` also downloads a prebuilt `sharp` (used to make image thumbnails) for your platform. No compiler is needed.

## 2. Run

```bash
npm start
```

The terminal prints the two addresses:

```
Trivia server listening on http://localhost:3000
  TV / display : http://localhost:3000/display
  Host control : http://localhost:3000/control
```

- Open **<http://localhost:3000/control>** on the laptop screen.
- Open **<http://localhost:3000/display>** on the TV. Press **F11** for fullscreen, or use kiosk mode (below).
- Click **"Click to start"** on the display once. Browsers block video sound until someone clicks the page, and this click unlocks it.

Stop the server with **Ctrl+C**. The game position is saved, so the next `npm start` continues where you left off.

### Use a different port

The default port is 3000. Both pages always share the same port.

```powershell
# Windows PowerShell
$env:PORT=4000; npm start
```
```bash
# Linux
PORT=4000 npm start
```

### The TV is a different computer

The server accepts connections from your network, so another device can open
`http://<laptop-ip>:3000/display`. To find the laptop's IP, run `ipconfig` on Windows or `ip addr` on Linux.
You may need to allow Node.js through the firewall.

There is **no password**: anyone on the same network who knows the address can open `/control`. To accept
connections from this laptop only, start the server with `TRIVIA_HOST=127.0.0.1` (in PowerShell:
`$env:TRIVIA_HOST="127.0.0.1"`).

## 3. TV browser in kiosk mode (recommended)

Kiosk mode opens the display fullscreen with no browser bars. Adding the autoplay flag means **sound works without
clicking** "Click to start", and the page skips that overlay on its own.

Using a separate `--user-data-dir` makes the flags apply even if that browser is already open.

**Windows: Chrome**
```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk --autoplay-policy=no-user-gesture-required --user-data-dir="$env:TEMP\trivia-tv" http://localhost:3000/display
```

**Windows: Edge**
```powershell
& "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --kiosk http://localhost:3000/display --edge-kiosk-type=fullscreen --autoplay-policy=no-user-gesture-required --user-data-dir="$env:TEMP\trivia-tv"
```

**Linux: Chrome or Chromium**
```bash
google-chrome --kiosk --autoplay-policy=no-user-gesture-required --user-data-dir=/tmp/trivia-tv http://localhost:3000/display
# or: chromium --kiosk ... (same flags)
```

**Firefox (any OS):** in `about:config`, set `media.autoplay.default` to `0`, then run `firefox --kiosk http://localhost:3000/display`.

**TV as a second monitor on the same laptop:** kiosk windows open on the main screen. Add
`--window-position=1920,0` (the width of your laptop screen) to open the window on the TV instead.
Press **Alt+F4** to close a kiosk window.

Optional display URL settings: `?nooverlay` hides the "Click to start" overlay, and `?nofullscreen` stops the click
from also switching to fullscreen.

## 4. Running the game from /control

| Area | What it does |
|---|---|
| **Question list** (left) | Click a question to select it. The TV goes to standby and the question's image or video starts loading. If something is already showing on the TV, you need to **click a second time** to confirm the switch. ⚠ marks a question with a problem. Questions are **grouped by type** (text, image, audio, video, grid reveal, picture clues), in file order inside each group; click a group's header to fold it (the selected question stays visible). **Previous/Next** go down the list as shown. If the set has tags, the menu above the list shows only the questions with one tag; **Previous/Next** (and `↑`/`↓`) then skip the others. The choice is remembered per set. |
| **✓ Done** (`D`) | When you have finished a question: the TV goes to standby, nothing is selected, and the question moves to the **Done** section under the list. **Previous/Next** (and `↑`/`↓`) skip done questions, so `↓` brings up the next one. Click a done question to open it again, **↩** to move it back to the list, or **Move all back** for a new game. Done questions are remembered per set, also after a restart. |
| **Display stage** | **Standby**: blank screen. **Show question**: the prompt. **Reveal answer**: the prompt plus the answer. For **video and audio questions**, **Reveal answer (clip)** plays the reveal clip *without* the answer text, and **Show answer text** (`A`) shows or hides the text on its own: during the clip it appears under the clip, otherwise on its own. So you can reveal the clip, the text, or both. |
| **Highlights** | Turns on yellow highlighting of the question's highlight phrases on the TV. |
| **Image** | Click the thumbnail to show the image full size on the TV. **Hide image** returns to the question. **🧩 Grid reveal** plays the picture like a grid question instead: it starts covered and you uncover tiles (the Grid reveal card appears; `G`/`U` work). The question keeps its normal points. The switch works only before the picture is on the TV, and turns off again only while no tile is open (**Cover all** first). It resets when you select another question. |
| **Video / Audio** | **Replay question clip**, **Play/Pause**, **Play reveal clip** (same as Reveal answer (clip)). The status line and progress bar show what is actually playing. For audio questions the card also holds the player that makes the sound, and a **Play the sound on this page** checkbox (see [Audio questions](#audio-questions)). |
| **Right column** | The answer and your host notes (only you see these), problems with the current question, and a small preview of what's on the TV right now. |

### Keyboard shortcuts

| Key | Action |
|---|---|
| `Space` or `→` | Next stage: question, then answer. Video and audio questions: question, then the reveal clip, then the answer text under it |
| `←` | Previous stage |
| `↓` / `↑` | Next / previous question (press again to confirm while a question is showing) |
| `Esc` | Standby (also cancels a pending question switch) |
| `D` | Mark the selected question done (TV to standby, ready for the next question) |
| `H` | Highlights on/off |
| `I` | Show/hide the full image |
| `R` | Replay the question clip (or the current segment) |
| `N` | Video and audio questions: play the next question segment |
| `P` | Play / pause the video |
| `F` | Play the reveal clip |
| `A` | Video and audio questions: show / hide the answer text |
| `G` | Grid questions: uncover a random covered tile. Picture clues: show the next picture |
| `U` | Grid questions: undo the last uncovered tile. Picture clues: hide the last picture |
| `B` | Open / close the buzzers |
| `C` / `X` | Judge the team that buzzed: correct / wrong |
| `1`–`9` | Buzz for team 1–9 by hand (for testing, or when someone shouts the answer) |

If the TV browser is refreshed or loses its connection, it reconnects on its own and shows exactly what it should.

### Teams, scores and controller buzzers

**Teams.** Under **Teams & controllers** on `/control`:
- Type a name and click **Add team**. You can add as many teams as you like.
- Click a team's name to rename it.
- Use **−** / **+** to fix a score by hand.
- **Remove** and **Reset scores** both need a second click, so a slip can't wipe a score.

Teams and scores are saved, so they survive a restart.

**Pair a controller to each team.** Any game controller that works on Windows or Linux will do: Xbox, Stadia (USB or
Bluetooth mode), PlayStation, generic USB pads.
1. Plug in or connect the controller.
2. Click **Pair** next to the team. The page asks you to *press any button on the controller for that team*.
3. Press a button on the team's controller. Its name appears on the team's row.

Any button counts as a buzz. Each press briefly lights up the team's row, so every team can check its buzzer
before the game. Pairings are remembered by this browser. If a controller was unplugged or turned off, use **Re-pair**.

**During a question:**
1. **Show question** opens the buzzers automatically ("Buzzers open" appears on the TV). Untick
   *Open buzzers automatically* if you'd rather open them yourself with `B`.
2. The first team to buzz wins. The TV shows the team's name in its colour with a sound, a playing video pauses,
   and the winning controller rumbles where supported. `/control` lists everyone who buzzed, in order, with the
   time gap behind the winner.
   The **answer timer** starts at that first buzz: the TV and `/control` count down the seconds the team has
   to answer (5 by default; change **Answer time** under the buzzer buttons, 0 turns it off). When it runs out,
   the TV shows **TIME'S UP** with a sound; you still judge with Correct or Wrong. After a wrong answer, the next
   team's first buzz starts a fresh timer.
3. Press **Correct** (`C`) to add the question's `points` (5 if the question has none) to that team, or
   **Wrong** (`X`) to take off the question's `penalty` (0 if none), lock that team out and reopen the buzzers
   for everyone else. The **Points** and **Points lost** boxes under the buttons start at those values; change
   them to give a different amount (e.g. half points). A changed box is outlined and stays until you select
   another question; clear it to go back to the question's value. **Enter** in a box judges with it.
4. **Reveal answer** closes the buzzers. Moving to another question starts a fresh round.

Things to know about controllers in browsers:
- A browser only sees a controller **after one of its buttons has been pressed** while the page is open. After you
  open or refresh `/control`, press a button on each controller once.
- Controller input only goes to a **visible** page. Keep the `/control` window open on screen, not minimised.
  It doesn't need to be the active window.
- Chrome and Edge handle **at most 4 controllers** at a time. For more teams, use the number keys for the extra
  teams. (Pairing is per controller, so a buzzer box that shows up as one controller with many buttons would count
  as one team; per-button pairing isn't built yet.)
- Don't use the Xbox **Guide** button: Windows uses it to open the Game Bar.
- **Rumble** only works for controllers the browser recognises. A team whose controller can't rumble shows a
  **no rumble** tag. Its buzzes still work. This happens with the Stadia controller over Bluetooth, for example; a
  USB cable may help. Open **Controller details** at the bottom of the Teams card to see what the browser reports
  for each controller (name, vendor:product ids, layout, rumble). Use **Test rumble** there to try it.

## 5. Writing questions

### Question sets

Each quiz is its own file in the **`data`** folder, called a **question set**: `data/movie-night.json` is the set
"movie-night". `data/questions.json` holds the **samples**; it is the only file in `data/` that goes into git, so
your own quizzes never end up on GitHub.

Pick the set for the game with **Question set** at the top of `/control`. Switching puts the TV on standby and keeps
teams and scores. The server remembers the choice across restarts.

### The question editor

Open **`http://localhost:3000/editor`** (or **Edit questions ↗** on `/control`) on the computer running the server.
For safety it doesn't open from other devices; start the server with `TRIVIA_EDITOR_REMOTE=1` to allow that.

- **Sets:** create, duplicate, rename and delete sets at the top. The samples are read-only: use **Duplicate** to
  make your own copy. **Use for the game** loads the set on `/control`.
- **Questions:** the list is grouped by type. Add one of each type at the bottom left (it goes after the open question, or at the end of its group); reorder inside a group with ↑ ↓ or by dragging; duplicate or delete.
  The ID is filled in from the prompt until you change it.
- **Pictures and videos:** **Choose or upload…** opens the media browser. Drag files onto it (or pick them) to copy
  them into the media folder, into the folder you type. For picture questions (image, grid reveal, picture clues)
  you're asked for a name for each picture first; the extension stays, and Cancel skips that file.
- **Picture clues:** **Rename…** next to a picture renames the file in the media folder (same folder, same
  extension) and updates every question in the open set that uses it; press **Save** to keep that. If another set
  also uses the file, you're asked first, because that set would then show the picture as missing.
- **Video clips:** play or scrub the video (`K` play/pause, `J`/`L` ±1 s, `,`/`.` one frame), then press **Set
  start here** / **Set end here**. **▶ Play clip** plays just that part.
- **Grid questions:** set the starting grid and scoring, and click tiles in the preview to try the reveal.
- Problems (a missing file, a highlight that isn't in the text, a duplicate ID…) appear above the form and as ⚠ in
  the list while you type.
- Nothing is written until you press **Save** (or `Ctrl+S`). If the set is in use, the game picks up the change at
  once. If the file was changed in a text editor meanwhile, the editor asks before overwriting it.

### Editing the files by hand

The sets are plain JSON, so you can also edit them in any text editor. The server reloads the active set
**automatically when you save it**. Use **Reload questions** on `/control` after copying new media files.

```json
{
  "version": 1,
  "questions": [
    {
      "id": "capital-australia",
      "type": "text",
      "category": "Geography",
      "tags": ["round 1", "easy"],
      "points": 1,
      "prompt": "What is the capital city of Australia?",
      "answer": "Canberra",
      "hostNotes": "Common wrong answers: Sydney, Melbourne.",
      "highlights": ["capital city", "Canberra"]
    },
    {
      "id": "ringed-planet",
      "type": "image",
      "prompt": "Which planet is this?",
      "answer": "Saturn",
      "imageFile": "round1/saturn.jpg"
    },
    {
      "id": "movie-scene",
      "type": "video",
      "prompt": "What happens next?",
      "answer": "The car jumps the bridge",
      "videoFile": "round2/scene.mp4",
      "questionClip": { "start": 12.5, "end": "0:18.25" },
      "revealClip":   { "start": 12.5, "end": "0:31" }
    },
    {
      "id": "name-that-song",
      "type": "audio",
      "prompt": "Name this song",
      "answer": "Never Gonna Give You Up",
      "youtube": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "questionClip": { "start": 43, "end": 50 },
      "revealOnTv": true
    },
    {
      "id": "mystery-landmark",
      "type": "grid",
      "prompt": "What is hidden under the tiles?",
      "answer": "A lighthouse",
      "imageFile": "round3/lighthouse.jpg",
      "grid": [3, 3],
      "points": 9,
      "pointsPerTile": 1,
      "minPoints": 1
    },
    {
      "id": "rebus-film",
      "type": "clues",
      "prompt": "Which film do these pictures spell?",
      "answer": "Jurassic Park",
      "clues": [
        { "imageFile": "rebus/jew.jpg", "caption": "Jew" },
        { "imageFile": "rebus/ra.jpg", "caption": "Ra" },
        { "imageFile": "rebus/sick.jpg", "caption": "Sick" },
        { "imageFile": "rebus/park.jpg", "caption": "Park" }
      ],
      "points": 8,
      "pointsPerClue": 1
    }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Unique text. Keep it stable, because saved game state refers to it. |
| `type` | yes | `"text"`, `"image"`, `"video"`, `"audio"`, `"grid"` or `"clues"`. |
| `prompt`, `answer` | yes | Plain text. Line breaks (`\n`) are kept. |
| `penalty` | no | Points taken off a team for a wrong answer. Default 0. |
| `category`, `points`, `hostNotes` | no | The category and points show on the TV above the question. `hostNotes` appear only on `/control`. |
| `tags` | no | Labels to group questions, e.g. `["round 1", "easy"]` (or `"round 1, easy"`). Only you see them: `/control` and the editor can filter the list by tag. Letter case is ignored when matching. |
| `highlights` | no | Phrases inside the prompt or answer that the host can highlight. Matching ignores letter case. |
| `imageFile` | image, grid | Path **relative to `media/`**. |
| `videoFile` | video | Path **relative to `media/`**. Not needed when `youtube` is set. |
| `audioFile` | audio | Path **relative to `media/`**. An audio file (MP3, M4A, OGG, WAV, FLAC…) or a video file, of which only the sound is used. Not needed when `youtube` is set. |
| `youtube` | no | Video and audio questions: play from YouTube instead of a file. A link (`youtube.com/watch?v=…`, `youtu.be/…`, `/shorts/…`) or the 11-character video id. See [YouTube](#youtube). |
| `questionClip` | video, audio | `{ "start", "end" }`. The part played in the question stage; it stops and holds on the last frame. |
| `extraClips` | no | Video and audio questions: more question segments after `questionClip`, e.g. `[{ "start": 12, "end": 15 }, { "start": 10, "end": 20 }]`. Played one by one with **Next segment** (`N`) on `/control`, for when nobody gets it from the first one. Up to 7. |
| `revealClip` | no | The part played by **Reveal answer (clip)**. **If you leave it out, the whole video or track plays from 0 to the end.** |
| `revealYoutube`, `revealVideoFile` | no | Video and audio questions: a separate video for the reveal, e.g. the song with lyrics. A YouTube link, or a video file in `media/`. `revealClip` times then apply to this video (no `revealClip`: the whole video). If it can't be used, the reveal plays the question's own clip. |
| `revealOnTv` | no | Audio questions: where the reveal clip plays. Default `true`: **on the TV, with picture** (e.g. the music video). `false`: on the laptop, like the question clip. |
| `clues` | clues | The pictures, in order: `{ "imageFile", "caption" }` (or just the file name). Up to 12. Captions are optional and show under the pictures on the reveal. |
| `pointsPerClue`, `minPoints` | no | Picture clues: points lost for each picture shown after the first, never below `minPoints` (default 1). Default 0: fixed points. |
| `grid` | no | Grid questions: starting size as `[columns, rows]`, `"4x3"` or `4` (= 4×4). Default 3×3, up to 10×10. |
| `points`, `pointsPerTile`, `minPoints` | no | Grid questions: worth `points` (default: one per tile) with one tile open, `pointsPerTile` (default 1) less for each extra tile, never below `minPoints` (default 1). |

Clip times can be seconds (`12.5`) or `"m:ss"` / `"h:mm:ss"` text (`"1:23.5"`), whichever is easier to copy from a
video player.

### Grid (picture reveal) questions

A grid question shows the picture covered by numbered tiles. On `/control`, the **Grid reveal** card shows the
picture under see-through tiles, so you can choose what to give away:

- **Click a tile** to uncover it on the TV (or press `G` for a random one; `U` undoes the last one). Uncovering a tile
  while the TV is on standby brings the question up.
- **Change the grid size** at any time (2×2 up to 10×10, columns and rows separately). Areas already uncovered stay
  uncovered, so you can start with big tiles and switch to small ones, or the other way round.
- **Points drop** as tiles open. The card and the **Correct** button show what a right answer is worth now.
- While a team is answering, the tiles are **frozen** until you judge the buzz. **Reveal answer** uncovers the whole
  picture.

### Picture clue questions

A picture clue question (a rebus) shows several pictures that together give the answer, e.g. a Jew, the god Ra,
a sick person and a park for *Jurassic Park*. On the TV the pictures sit in a row (two or three rows for more than
four) under the prompt; pictures not shown yet are numbered placeholders, so the room knows how many are coming.

- On `/control`, the **Picture clues** card shows them all. **Show next picture** (`G`), **Hide last** (`U`) and
  **Show all**, or click a picture to show it and the ones before it. Showing a picture from standby brings the
  question up. Pictures are frozen while a team answers.
- **Reveal answer** shows every picture, with its caption underneath, and the answer.
- Points are fixed unless you set `pointsPerClue` (editor: "Points lost per picture"): then the question is worth
  less for each picture shown after the first.

### Audio questions

An audio question plays its sound on the **laptop running `/control`**, not on the TV, so nothing on the TV gives the
answer away: the TV shows the prompt and a "Listen…" animation. Connect the laptop to speakers, or to the TV's HDMI
input as a second screen (Windows sends the sound over HDMI too: pick the TV as the sound output).

- The sound plays on every `/control` page that has **Play the sound on this page** ticked. It is on by default on the
  computer running the server and off on other devices (a phone or tablet with `/control` open), so the sound plays
  only once. The setting is remembered per device.
- Browsers block sound until you click the page once. Until then, `/control` plays muted and says so.
- **Segments:** give a question more segments (editor: **+ Add a segment**) to play more of the song one step at
  a time. Each segment has its own start and end: continue where the last one stopped, or replay from the start
  for longer. On `/control`, **Next segment** (`N`) plays the next one, or click any segment to play it.
- An audio question can have its own **reveal video** (editor: *Reveal video* under the reveal clip; YouTube or a
  file), e.g. the music video with lyrics, while the question itself plays only the music.
- **Reveal answer (clip)** plays the reveal clip **on the TV, with picture and sound**, e.g. the music video once the
  song has been named. To keep the reveal on the laptop as well, untick **Play it on the TV** in the editor
  (`"revealOnTv": false`).

### YouTube

Video and audio questions can play from YouTube instead of a file in `media/`: in the editor pick **YouTube** as the
source and paste the link. Clip times work the same way. Things to know:

- **YouTube needs internet** on the TV (video questions) or on the laptop (audio questions).
- On the TV, YouTube may **briefly show the video's title and channel** when it starts, and its terms don't allow
  covering the player. When the title would give the answer away, download the clip and use a file instead: choose
  file or YouTube per question.
- Some videos can't be embedded (the owner turned it off, or it is age-restricted). `/control` then shows
  "The owner of this YouTube video does not allow it to be embedded". Use a different upload or a file.
- Audio questions from YouTube are safe: the player is on the laptop, and the TV shows only the listening screen.

### Media files

- Put images and videos in **`media/`**. Subfolders are fine.
- Write paths with **forward slashes** and **relative to `media/`**, e.g. `round1/saturn.jpg`. Never use `C:\...`.
- **Letter case matters on Linux.** `Saturn.JPG` and `saturn.jpg` are different files there. If the case doesn't match,
  `/control` shows a warning, even on Windows, so a question set made on Windows also works on Linux.
- Images: JPG, PNG, WebP, GIF or SVG. Thumbnails are generated automatically into `.cache/`.
- Videos: **MP4 (H.264 video + AAC audio)** plays in every browser. WebM also works in Chrome, Edge and Firefox.
- Audio: MP3 or M4A play everywhere; OGG, Opus, WAV, FLAC and WebM audio work in Chrome and Edge.
- Your media files are **not** committed to git (see `.gitignore`). Only the small sample images are.

Missing files, wrong case, bad clip times and similar problems never crash the game. They show as ⚠ warnings on
`/control`.

The sample questions include two video questions. `media/samples/sample-video.mp4` is not included: put any short MP4
there to try that question. The other video file is missing on purpose, to show the warning.

## 6. Troubleshooting

| Problem | Fix |
|---|---|
| `npm` / `node` is not recognized (Windows) | Open a new terminal or restart VS Code after installing Node. |
| `Port 3000 is already in use` | Another program uses the port, or the server is already running. Use `PORT=4000`. |
| Video plays with no sound | Click the display page once, or use kiosk mode with `--autoplay-policy=no-user-gesture-required`. `/control` shows "Playing muted" when this happens. |
| A YouTube clip doesn't play | Check the internet connection. "Does not allow it to be embedded" means the video blocks embedding: use another upload or a file. |
| No sound for an audio question | The sound comes from the laptop running `/control`: check that **Play the sound on this page** is ticked and click the page once. |
| "Video format not supported or file missing" | Convert the video to H.264/AAC MP4, and check the path and letter case. |
| A question shows ⚠ | Open it in `/control`; the right column lists exactly what is wrong. |
| Start a game from the beginning | Stop the server and delete `state/state.json`. |
| `/editor` says it only opens on the computer running the server | Open it there via `http://localhost:3000/editor`, or start the server with `TRIVIA_EDITOR_REMOTE=1`. |

## 7. For developers

```
server/
  index.js       createServer(): Express + Socket.IO, routes, config (PORT, TRIVIA_HOST, TRIVIA_* dirs)
  questions.js   load/validate/watch the active question set; media path + case checks
  sets.js        question sets: the *.json files in data/ (list, read, write, create, rename, delete)
  editor.js      /editor page + API (sets, warnings, media list, uploads); this computer only by default
  state.js       pure state machine (applyCommand/applyPlayback) + persistence to state/state.json
  sockets.js     Socket.IO protocol: full snapshot on every (re)connect, 'cmd' from control, 'playback' from display
  media.js       /media (range requests) and /thumbs (sharp, cached in .cache/thumbs)
public/
  display/       TV page (display.js renders state, video.js plays clips)
  control/       host page
  editor/        question editor
  shared/        socket client, highlight, clip and grid helpers (also used by the Node tests)
data/questions.json   sample question set (other files in data/ are your own sets, not committed)
media/                your images and videos
test/                 node:test suites
```

```bash
npm test
```

The tests use Node's built-in test runner and run against temporary copies of the data, so they never touch your
real files. GitHub Actions runs them on Windows and Linux on every push.

Folder overrides for running several setups side by side: `TRIVIA_DATA_DIR`, `TRIVIA_MEDIA_DIR`,
`TRIVIA_STATE_FILE`, `TRIVIA_CACHE_DIR`.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md): free for noncommercial use, with credit. Third-party packages keep their
own licenses; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
