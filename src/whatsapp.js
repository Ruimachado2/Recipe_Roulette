// WhatsApp bot, delivered through Twilio's WhatsApp API.
// Twilio POSTs each incoming message to /whatsapp/webhook and we answer with TwiML.
// Replying inside the webhook keeps us within WhatsApp's 24h "session" window,
// so no pre-approved message templates are needed.
import express, { Router } from 'express';
import crypto from 'node:crypto';
import { createRecipeRepo, normalizeTags } from './recipes-repo.js';
import { MAX_IMAGE_BYTES } from './storage.js';

const FLOW_TTL_MS = 30 * 60 * 1000;
const MAX_BODY = 1500; // Twilio caps WhatsApp bodies at 1600 characters
const LINK_ATTEMPTS = { max: 5, windowMs: 15 * 60 * 1000 };

const HELP = [
  '🍳 *Recipe Roulette*',
  '',
  '🎲 *random* – surprise me',
  '🏷️ *random dinner* – random recipe with a tag',
  '🔁 *another* – roll again',
  '📖 *list* – all your recipes',
  '🔎 *show 3* or *show lasagna* – open a recipe',
  '➕ *add* – save a new recipe (photo too!)',
  '🏷️ *tags* – your tags',
  '✋ *cancel* – stop what you are doing',
].join('\n');

// ---------- Twilio helpers ----------

export function twilioSignature(authToken, url, params) {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}

function signatureOk(authToken, url, params, given) {
  if (!given) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const actual = Buffer.from(String(given));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

const xml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

export function toTwiml({ text, mediaUrl }) {
  const media = mediaUrl ? `<Media>${xml(mediaUrl)}</Media>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message><Body>${xml(text)}</Body>${media}</Message></Response>`;
}

function makeTwilioMediaFetcher(config) {
  return async (url) => {
    const headers = {};
    if (config.twilioAccountSid && config.twilioAuthToken) {
      headers.Authorization =
        'Basic ' + Buffer.from(`${config.twilioAccountSid}:${config.twilioAuthToken}`).toString('base64');
    }
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`Media download failed: ${res.status}`);
    if (Number(res.headers.get('content-length') || 0) > MAX_IMAGE_BYTES) throw new Error('Photo too large');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_IMAGE_BYTES) throw new Error('Photo too large');
    return buf;
  };
}

// ---------- formatting ----------

const stripBullet = (line) => line.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, '').trim();
const lines = (text) => String(text || '').split(/\r?\n/).map(stripBullet).filter(Boolean);

function formatRecipe(r, { appUrl, rolled } = {}) {
  const parts = [`${rolled ? '🎲 ' : ''}*${r.title}*`];
  if (r.tags) parts.push(`_${r.tags.split(',').map((t) => '#' + t.replace(/ /g, '')).join(' ')}_`);
  const ing = lines(r.ingredients);
  if (ing.length) parts.push('', '*Ingredients*', ...ing.map((l) => `• ${l}`));
  const steps = lines(r.instructions);
  if (steps.length) parts.push('', '*Steps*', ...steps.map((l, i) => `${i + 1}. ${l}`));
  const footer = rolled ? '\n\nReply *another* to roll again.' : '';

  let body = parts.join('\n');
  if (body.length + footer.length > MAX_BODY) {
    const more = appUrl ? `\n…\n(full recipe: ${appUrl}/#/r/${r.id})` : '\n…';
    body = body.slice(0, MAX_BODY - footer.length - more.length) + more;
  }
  return body + footer;
}

// ---------- the bot ----------

export function createBot({ db, config, storage, fetchMedia = makeTwilioMediaFetcher(config) }) {
  const repo = createRecipeRepo(db);
  const failedLinks = new Map(); // phone -> { count, since }
  const appUrl = config.publicBaseUrl;

  const session = {
    get(phone) {
      const row = db.prepare('SELECT * FROM wa_sessions WHERE phone = ?').get(phone);
      if (!row) return { state: 'idle', data: {} };
      const data = JSON.parse(row.data);
      // Abandoned "add recipe" conversations expire, but keep the last rolled recipe.
      if (row.state !== 'idle' && Date.now() - row.updated_at > FLOW_TTL_MS) {
        return { state: 'idle', data: { lastId: data.lastId } };
      }
      return { state: row.state, data };
    },
    set(phone, state, data) {
      db.prepare(
        `INSERT INTO wa_sessions (phone, state, data, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(phone) DO UPDATE SET state = excluded.state, data = excluded.data, updated_at = excluded.updated_at`
      ).run(phone, state, JSON.stringify(data), Date.now());
    },
  };

  const imageUrl = (r) => (r.image && appUrl ? `${appUrl}/uploads/${r.image}` : undefined);
  const showRecipe = (r, rolled) => ({ text: formatRecipe(r, { appUrl, rolled }), mediaUrl: imageUrl(r) });

  function link(phone, code) {
    const fails = failedLinks.get(phone);
    if (fails && Date.now() - fails.since < LINK_ATTEMPTS.windowMs && fails.count >= LINK_ATTEMPTS.max) {
      return { text: '⏳ Too many wrong codes. Please wait 15 minutes and get a new code from the website.' };
    }
    const row = db.prepare('SELECT * FROM link_codes WHERE code = ? AND expires_at >= ?').get(code, Date.now());
    if (!row) {
      const f = fails && Date.now() - fails.since < LINK_ATTEMPTS.windowMs ? fails : { count: 0, since: Date.now() };
      f.count++;
      failedLinks.set(phone, f);
      return { text: '❌ That code is wrong or expired. Get a fresh one in the app under *Settings → WhatsApp*.' };
    }
    failedLinks.delete(phone);
    db.transaction(() => {
      // A number can belong to one account at a time; the newest link wins.
      db.prepare('UPDATE users SET phone = NULL WHERE phone = ?').run(phone);
      db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(phone, row.user_id);
      db.prepare('DELETE FROM link_codes WHERE user_id = ?').run(row.user_id);
    })();
    const user = db.prepare('SELECT name FROM users WHERE id = ?').get(row.user_id);
    return { text: `✅ All set, ${user.name}! This WhatsApp is now linked to your recipes.\n\n${HELP}` };
  }

  async function addFlow(user, phone, s, text, media) {
    const lower = text.toLowerCase();
    const skip = ['skip', 'no', 'none', '-', 'done'].includes(lower);
    const d = s.data.draft || {};
    const next = (state, draft, reply) => {
      session.set(phone, state, { ...s.data, draft });
      return { text: reply };
    };

    switch (s.state) {
      case 'add_title':
        if (!text) return { text: 'What is the recipe called?' };
        return next('add_ingredients', { title: text.slice(0, 120) },
          `📝 *${text.slice(0, 120)}* – lovely!\n\nNow send the *ingredients*, one per line (or *skip*).`);
      case 'add_ingredients':
        return next('add_steps', { ...d, ingredients: skip ? '' : text },
          '👩‍🍳 Now the *steps* / instructions (or *skip*).');
      case 'add_steps':
        return next('add_tags', { ...d, instructions: skip ? '' : text },
          '🏷️ Any *tags*? Separate them with commas, e.g. _dinner, quick, vegan_ (or *skip*).');
      case 'add_tags':
        return next('add_photo', { ...d, tags: skip ? [] : normalizeTags(text) },
          '📸 Last step: send a *photo* of the dish (or *skip*).');
      case 'add_photo': {
        const photo = media.find((m) => m.contentType?.startsWith('image/'));
        if (!photo && !skip) return { text: 'Send a photo of the dish, or reply *skip* to save without one.' };
        let image = null;
        if (photo) {
          try {
            image = await storage.save(await fetchMedia(photo.url));
          } catch (err) {
            console.warn('WhatsApp photo download failed:', err.message);
            return { text: "😕 I couldn't use that photo (max 8 MB, JPEG/PNG/WebP). Try another, or reply *skip*." };
          }
        }
        const recipe = repo.create(user.id, d, image);
        session.set(phone, 'idle', { lastId: recipe.id });
        return { text: `🎉 Saved *${recipe.title}*! Send *random* any time you can't decide what to cook.` };
      }
    }
    return null;
  }

  async function handle({ phone, text, media = [] }) {
    text = String(text || '').trim();
    const lower = text.toLowerCase();

    const linkMatch = lower.match(/^link\s*(\d{6})$/);
    if (linkMatch) return link(phone, linkMatch[1]);

    const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
    if (!user) {
      return {
        text:
          "👋 Hi! I'm the Recipe Roulette bot.\n\n" +
          `To use me, create a free account${appUrl ? ` at ${appUrl}` : ' on the website'}, ` +
          'open *Settings → WhatsApp* and send me the code you see there (e.g. *link 123456*).',
      };
    }

    const s = session.get(phone);

    if (['cancel', 'stop', 'quit'].includes(lower)) {
      session.set(phone, 'idle', { lastId: s.data.lastId });
      return { text: s.state === 'idle' ? 'Nothing to cancel 🙂' : '👍 Cancelled.' };
    }

    if (s.state.startsWith('add_')) {
      const reply = await addFlow(user, phone, s, text, media);
      if (reply) return reply;
    }

    if (['add', 'new', 'add recipe', 'new recipe'].includes(lower)) {
      session.set(phone, 'add_title', { lastId: s.data.lastId, draft: {} });
      return { text: "➕ Let's save a new recipe! What is it called?\n\n_(reply *cancel* at any time to stop)_" };
    }

    const roll = lower.match(/^(?:random|surprise(?: me)?|roll|spin|🎲)\s*(.*)$/u);
    const again = ['another', 'again', 'next', 'another one', 'reroll'].includes(lower);
    if (roll || again) {
      const tag = roll ? roll[1].replace(/^#/, '').trim() : s.data.lastTag || '';
      const recipe = repo.random(user.id, { tag: tag || undefined, excludeId: s.data.lastId });
      if (!recipe) {
        return {
          text: tag
            ? `🤔 No recipes tagged *${tag}* yet. Send *tags* to see your tags, or *random* for any recipe.`
            : '📭 You have no recipes yet. Send *add* to save your first one!',
        };
      }
      session.set(phone, 'idle', { lastId: recipe.id, lastTag: tag });
      return showRecipe(recipe, true);
    }

    if (lower === 'list' || lower === 'recipes') {
      const all = repo.list(user.id);
      if (!all.length) return { text: '📭 No recipes yet. Send *add* to save your first one!' };
      const shown = all.slice(0, 40).map((r, i) => `${i + 1}. ${r.title}`);
      if (all.length > 40) shown.push(`…and ${all.length - 40} more`);
      return { text: `📖 *Your recipes* (${all.length})\n\n${shown.join('\n')}\n\nSend *show 3* to open one.` };
    }

    const show = lower.match(/^(?:show|open|recipe|view)\s+(.+)$/);
    if (show) {
      const all = repo.list(user.id);
      const q = show[1].trim();
      const n = Number(q);
      const found = Number.isInteger(n) && n >= 1 ? all[n - 1] : all.find((r) => r.title.toLowerCase().includes(q));
      if (!found) return { text: `🔎 Couldn't find "${q}". Send *list* to see your recipes.` };
      session.set(phone, 'idle', { ...s.data, lastId: found.id });
      return showRecipe(found, false);
    }

    if (lower === 'tags') {
      const tags = repo.tags(user.id);
      if (!tags.length) return { text: 'No tags yet. Add some when you save a recipe.' };
      return { text: `🏷️ *Your tags*\n\n${tags.map((t) => `#${t.tag} (${t.count})`).join('\n')}\n\nTry *random ${tags[0].tag}*` };
    }

    if (media.length) return { text: '📸 Nice! To save a recipe with a photo, send *add* first.' };

    if (['help', 'menu', 'hi', 'hello', 'hey', 'start', 'olá', 'ola', '?'].includes(lower)) {
      return { text: `Hi ${user.name}! 👋\n\n${HELP}` };
    }
    return { text: `Sorry, I didn't get that.\n\n${HELP}` };
  }

  return { handle };
}

export function whatsappRouter({ db, config, storage, fetchMedia }) {
  const router = Router();
  const bot = createBot({ db, config, storage, fetchMedia });
  let warned = false;

  router.post('/webhook', express.urlencoded({ extended: false, limit: '64kb' }), async (req, res) => {
    const params = req.body || {};

    if (config.twilioAuthToken) {
      const url = (config.publicBaseUrl || `${req.protocol}://${req.get('host')}`) + req.originalUrl;
      if (!signatureOk(config.twilioAuthToken, url, params, req.get('X-Twilio-Signature'))) {
        return res.status(403).send('Invalid signature');
      }
    } else if (config.production) {
      return res.status(503).send('TWILIO_AUTH_TOKEN is not configured');
    } else if (!warned) {
      warned = true;
      console.warn('⚠️  TWILIO_AUTH_TOKEN not set: accepting unsigned WhatsApp webhooks (development only).');
    }

    const phone = String(params.From || '').replace(/^whatsapp:/, '');
    if (!phone) return res.status(400).send('Missing From');
    const media = [];
    for (let i = 0; i < Number(params.NumMedia || 0); i++) {
      media.push({ url: params[`MediaUrl${i}`], contentType: params[`MediaContentType${i}`] });
    }

    let reply;
    try {
      reply = await bot.handle({ phone, text: params.Body, media });
    } catch (err) {
      console.error('WhatsApp bot error:', err);
      reply = { text: '😵 Something went wrong on my side. Please try again.' };
    }
    res.type('text/xml').send(toTwiml(reply));
  });

  return router;
}
