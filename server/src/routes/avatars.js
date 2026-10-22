// Profile photos: upload/remove your own; anyone with the link can load it (the key is unguessable
// and changes with each new photo, so old links stop working).
import express, { Router } from 'express';
import crypto from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { pool } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { config } from '../config.js';

export const avatarUrl = (key) => (key ? `/api/v1/avatars/${key}` : null);

const dir = () => path.join(config.uploadDir, 'avatars');
const KEY = /^[a-f0-9]{40}$/;
const MAX = 2 * 1024 * 1024;

/** Recognise the image from its first bytes (the declared type isn't trusted). */
function sniff(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length > 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
  return null;
}

// Public: mounted before sign-in is required.
export const publicAvatars = Router();
publicAvatars.get('/avatars/:key', async (req, res) => {
  const key = String(req.params.key);
  if (!KEY.test(key)) throw new AppError(404, 'not_found', 'no such photo');
  const { rows } = await pool.query('SELECT avatar_mime FROM users WHERE avatar_key = $1', [key]);
  if (!rows[0]) throw new AppError(404, 'not_found', 'no such photo');
  res.setHeader('Content-Type', rows[0].avatar_mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  createReadStream(path.join(dir(), key))
    .on('error', () => res.status(404).end())
    .pipe(res);
});

export const avatarsRouter = Router();
avatarsRouter.put(
  '/me/avatar',
  (req, res, next) => express.raw({ type: () => true, limit: MAX })(req, res, next),
  async (req, res) => {
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const mime = sniff(data);
    if (!mime) throw new AppError(422, 'not_an_image', 'use a PNG, JPEG, WebP or GIF image');
    const key = crypto.randomBytes(20).toString('hex');
    await mkdir(dir(), { recursive: true });
    await writeFile(path.join(dir(), key), data);
    const old = (
      await pool.query(
        `UPDATE users u SET avatar_key = $2, avatar_mime = $3 FROM (SELECT avatar_key FROM users WHERE id = $1) o
         WHERE u.id = $1 RETURNING o.avatar_key AS old`,
        [req.user.id, key, mime],
      )
    ).rows[0]?.old;
    if (old) await rm(path.join(dir(), old), { force: true });
    res.json({ avatar: avatarUrl(key) });
  },
);

avatarsRouter.delete('/me/avatar', async (req, res) => {
  const old = (
    await pool.query(
      `UPDATE users u SET avatar_key = NULL, avatar_mime = NULL FROM (SELECT avatar_key FROM users WHERE id = $1) o
       WHERE u.id = $1 RETURNING o.avatar_key AS old`,
      [req.user.id],
    )
  ).rows[0]?.old;
  if (old) await rm(path.join(dir(), old), { force: true });
  res.status(204).end();
});
