import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError } from './errors.js';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

// Decide the image type from the file's first bytes, not from what the client claims.
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return '.gif';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  return null;
}

export function createStorage(dir) {
  return {
    dir,
    async save(buffer) {
      const ext = sniffImage(buffer);
      if (!ext) throw new HttpError(400, 'Photos must be JPEG, PNG, WebP or GIF');
      if (buffer.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'Photo is too large (max 8 MB)');
      await fs.mkdir(dir, { recursive: true });
      const name = crypto.randomBytes(16).toString('hex') + ext;
      await fs.writeFile(path.join(dir, name), buffer);
      return name;
    },
    async remove(name) {
      if (!name) return;
      await fs.rm(path.join(dir, path.basename(name)), { force: true });
    },
  };
}
