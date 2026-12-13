import { Router } from 'express';
import crypto from 'node:crypto';
import { requireUser } from './auth.js';

const CODE_TTL_MS = 15 * 60 * 1000;

export function accountRouter({ db, config }) {
  const router = Router();
  const auth = requireUser({ db, config });

  // Public settings the web app needs to show WhatsApp instructions.
  router.get('/config', (req, res) => {
    res.json({
      whatsappNumber: config.whatsappNumber || null,
      sandboxKeyword: config.whatsappSandboxKeyword || null,
    });
  });

  // Give the signed-in user a short code to send to the bot from WhatsApp.
  // Sending it proves they own that WhatsApp number, so we never have to message them first.
  router.post('/whatsapp/link-code', auth, (req, res) => {
    const now = Date.now();
    db.prepare('DELETE FROM link_codes WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM link_codes WHERE user_id = ?').run(req.user.id);
    const expiresAt = now + CODE_TTL_MS;
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      try {
        // Plain INSERT (not OR REPLACE) so a clash with another user's code fails instead of deleting theirs.
        db.prepare('INSERT INTO link_codes (user_id, code, expires_at) VALUES (?, ?, ?)').run(req.user.id, code, expiresAt);
        return res.json({ code, expiresAt: new Date(expiresAt).toISOString() });
      } catch (err) {
        if (!String(err.message).includes('UNIQUE')) throw err; // code collision with another user: try again
      }
    }
    throw new Error('Could not generate a link code');
  });

  router.delete('/whatsapp/link', auth, (req, res) => {
    db.prepare('UPDATE users SET phone = NULL WHERE id = ?').run(req.user.id);
    res.status(204).end();
  });

  return router;
}
