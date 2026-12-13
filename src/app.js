import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authRouter } from './auth.js';
import { recipesRouter } from './routes-recipes.js';
import { accountRouter } from './routes-account.js';
import { whatsappRouter } from './whatsapp.js';
import { createStorage } from './storage.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp({ db, config, fetchMedia }) {
  const app = express();
  const storage = createStorage(config.uploadDir);

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(cookieParser());

  app.use('/whatsapp', whatsappRouter({ db, config, storage, fetchMedia }));

  app.use('/api', express.json({ limit: '100kb' }));
  app.use('/api', authRouter({ db, config }));
  app.use('/api', accountRouter({ db, config }));
  app.use('/api', recipesRouter({ db, config, storage }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // Photo file names are random 128-bit values, so they can't be guessed.
  app.use('/uploads', express.static(config.uploadDir, { maxAge: '30d', immutable: true, fallthrough: false }));
  app.use(express.static(publicDir));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    let message = err.expose ? err.message : 'Something went wrong';
    if (err.code === 'LIMIT_FILE_SIZE') {
      status = 413;
      message = 'Photo is too large (max 8 MB)';
    } else if (err.name === 'MulterError') {
      status = 400;
      message = err.message;
    }
    if (status >= 500) console.error(err);
    res.status(status).json({ error: message });
  });

  return app;
}
