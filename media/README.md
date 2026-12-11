# media/

Put your images and videos here. You can use subfolders.

- In `data/questions.json`, write paths **relative to this folder** with forward slashes,
  e.g. `"imageFile": "round1/eiffel.jpg"` or `"videoFile": "round2/clip.mp4"`.
- **Letter case matters.** `Clip.MP4` and `clip.mp4` are different files on Linux. If the
  case doesn't match, /control shows a warning so you can fix it.
- Videos: MP4 (H.264 + AAC) plays in every browser. WebM also works in Chrome, Edge and Firefox.
- Only the sample `.svg` images in `samples/` are committed to git. Your own media files
  are ignored by `.gitignore` to keep large files out of the repository.

Sample video questions expect `samples/sample-video.mp4` (any short MP4 you supply).
`samples/missing-example.mp4` is intentionally absent, to show how /control warns about
missing files.
