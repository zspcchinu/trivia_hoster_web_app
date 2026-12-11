'use strict';

// /media/*  : user media files, served with HTTP range support (instant video seeking).
// /thumbs/* : small WebP thumbnails of images, generated with sharp into a cache folder.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { normalizeMediaPath, checkMediaFile, IMAGE_EXT } = require('./questions');

const THUMB_SIZE = 480;

function createThumbnailer({ mediaDir, cacheDir, log = console }) {
  let sharp = null;
  const inflight = new Map();

  function loadSharp() {
    if (!sharp) sharp = require('sharp');
    return sharp;
  }

  /** Returns the path of a cached thumbnail for a normalized relative path, creating it if needed. */
  async function thumbnail(rel) {
    const check = checkMediaFile(mediaDir, rel);
    if (check.status === 'missing') {
      const err = new Error('not found');
      err.status = 404;
      throw err;
    }
    const src = path.join(mediaDir, ...check.actual.split('/'));
    const stat = await fs.promises.stat(src);
    // Key includes size + mtime so replacing an image regenerates its thumbnail.
    const key = crypto
      .createHash('sha1')
      .update(`${check.actual}|${stat.size}|${stat.mtimeMs}|${THUMB_SIZE}`)
      .digest('hex');
    const out = path.join(cacheDir, key + '.webp');
    try {
      await fs.promises.access(out);
      return out;
    } catch {
      /* not cached yet */
    }
    if (inflight.has(out)) return inflight.get(out);
    const job = (async () => {
      await fs.promises.mkdir(cacheDir, { recursive: true });
      const tmp = `${out}.${process.pid}.${Date.now()}.tmp`;
      await loadSharp()(src)
        .rotate()
        .resize({ width: THUMB_SIZE, height: THUMB_SIZE, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toFile(tmp);
      await fs.promises.rename(tmp, out);
      return out;
    })().finally(() => inflight.delete(out));
    inflight.set(out, job);
    return job;
  }

  /** Pre-generates thumbnails for all image questions in the background. */
  function warm(questions) {
    for (const q of questions) {
      if (q.type === 'image' && q.imageFile && q.media && q.media.url) {
        thumbnail(q.imageFile).catch((err) =>
          log.warn(`Thumbnail failed for media/${q.imageFile}: ${err.message}`)
        );
      }
    }
  }

  /** Resolves when no thumbnail is being generated (used on shutdown). */
  async function drain() {
    while (inflight.size) await Promise.allSettled([...inflight.values()]);
  }

  return { thumbnail, warm, drain };
}

function mountMedia(app, { mediaDir, thumbnailer }) {
  app.use(
    '/media',
    express.static(mediaDir, {
      index: false,
      redirect: false,
      dotfiles: 'ignore',
      fallthrough: true,
      acceptRanges: true,
    }),
    (req, res) => res.status(404).type('text').send('Media file not found')
  );

  app.use('/thumbs', async (req, res) => {
    let rel;
    try {
      rel = decodeURIComponent(req.path);
    } catch {
      return res.status(400).type('text').send('Bad path');
    }
    const n = normalizeMediaPath(rel.replace(/^\/+/, ''));
    if (n.error || !IMAGE_EXT.test(n.rel)) return res.status(404).type('text').send('Not found');
    try {
      const file = await thumbnailer.thumbnail(n.rel);
      res.set('Cache-Control', 'no-cache');
      // Send relative to cacheDir: sendFile refuses absolute paths that contain a dot
      // folder (the default cache lives in .cache/), but with `root` only the file
      // name itself is checked.
      res.type('image/webp').sendFile(path.basename(file), { root: path.dirname(file) });
    } catch (err) {
      if (err.status === 404) return res.status(404).type('text').send('Image not found');
      res.status(422).type('text').send('Could not create thumbnail: ' + err.message);
    }
  });
}

module.exports = { createThumbnailer, mountMedia };
