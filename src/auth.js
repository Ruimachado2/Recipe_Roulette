import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { HttpError } from './errors.js';

const SESSION_DAYS = 30;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, phone: u.phone || null };
}

export function requireUser({ db, config }) {
  return (req, res, next) => {
    const token = req.cookies?.token;
    if (!token) throw new HttpError(401, 'Please sign in');
    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret);
    } catch {
      throw new HttpError(401, 'Your session expired, please sign in again');
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.uid);
    if (!user) throw new HttpError(401, 'Please sign in');
    req.user = user;
    next();
  };
}

export function authRouter({ db, config }) {
  const router = Router();

  const startSession = (res, user) => {
    const token = jwt.sign({ uid: user.id }, config.jwtSecret, { expiresIn: `${SESSION_DAYS}d` });
    res.cookie('token', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.production,
      maxAge: SESSION_DAYS * 24 * 3600 * 1000,
    });
  };

  router.post('/auth/register', async (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!name) throw new HttpError(400, 'Please tell us your name');
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'That email address looks wrong');
    if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      throw new HttpError(409, 'An account with that email already exists');
    }
    const hash = await bcrypt.hash(password, 10);
    const info = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)').run(name, email, hash);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    startSession(res, user);
    res.status(201).json(publicUser(user));
  });

  router.post('/auth/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new HttpError(401, 'Wrong email or password');
    }
    startSession(res, user);
    res.json(publicUser(user));
  });

  router.post('/auth/logout', (req, res) => {
    res.clearCookie('token');
    res.status(204).end();
  });

  router.get('/me', requireUser({ db, config }), (req, res) => res.json(publicUser(req.user)));

  return router;
}
