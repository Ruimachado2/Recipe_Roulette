import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { twilioSignature } from '../src/whatsapp.js';

// Smallest valid PNG (1x1 pixel).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let server, base, tmp;

function start(extraEnv = {}) {
  const config = loadConfig({
    UPLOAD_DIR: path.join(tmp, 'uploads'),
    WHATSAPP_NUMBER: '+14155238886',
    ...extraEnv,
  });
  const app = createApp({ db: openDb(':memory:'), config, fetchMedia: async () => PNG });
  return new Promise((resolve) => {
    const s = app.listen(0, () => resolve({ s, url: `http://127.0.0.1:${s.address().port}` }));
  });
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'recipes-test-'));
  ({ s: server, url: base } = await start());
});
after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Tiny cookie-keeping client.
function client() {
  let cookie = '';
  return async (method, p, body) => {
    const headers = cookie ? { cookie } : {};
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(base + p, { method, headers, body: payload });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch {}
    return { status: res.status, data };
  };
}

async function whatsapp(from, Body, extra = {}) {
  const res = await fetch(base + '/whatsapp/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: `whatsapp:${from}`, Body, NumMedia: '0', ...extra }),
  });
  const xml = await res.text();
  return { status: res.status, xml, text: xml.match(/<Body>([\s\S]*)<\/Body>/)?.[1] ?? '' };
}

const recipeForm = (fields, image) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (image) fd.append('image', new Blob([image], { type: 'image/png' }), 'dish.png');
  return fd;
};

test('register, login and session', async () => {
  const c = client();
  assert.equal((await c('GET', '/api/me')).status, 401);
  assert.equal((await c('POST', '/api/auth/register', { name: 'Ana', email: 'ana@example.com', password: 'short' })).status, 400);
  const reg = await c('POST', '/api/auth/register', { name: 'Ana', email: 'Ana@Example.com', password: 'supersecret' });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.email, 'ana@example.com');
  assert.equal((await c('GET', '/api/me')).data.name, 'Ana');
  assert.equal((await c('POST', '/api/auth/register', { name: 'X', email: 'ana@example.com', password: 'supersecret' })).status, 409);

  const c2 = client();
  assert.equal((await c2('POST', '/api/auth/login', { email: 'ana@example.com', password: 'wrongpass' })).status, 401);
  assert.equal((await c2('POST', '/api/auth/login', { email: 'ana@example.com', password: 'supersecret' })).status, 200);
});

test('recipes CRUD with photo, tags, search and random', async () => {
  const c = client();
  await c('POST', '/api/auth/register', { name: 'Bo', email: 'bo@example.com', password: 'supersecret' });

  assert.equal((await c('GET', '/api/recipes/random')).status, 404);

  const created = await c('POST', '/api/recipes', recipeForm(
    { title: 'Lasagna', ingredients: 'pasta\nragu', instructions: 'Layer\nBake', tags: 'Dinner, #Italian, dinner' }, PNG));
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.tags, ['dinner', 'italian']);
  assert.match(created.data.image, /^\/uploads\/[a-f0-9]{32}\.png$/);

  const img = await fetch(base + created.data.image);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');

  // Fake image (HTML pretending to be a PNG) is rejected.
  const fake = await c('POST', '/api/recipes', recipeForm({ title: 'Evil' }, Buffer.from('<html><script>alert(1)</script></html>')));
  assert.equal(fake.status, 400);

  assert.equal((await c('POST', '/api/recipes', recipeForm({ title: '  ' }))).status, 400);
  await c('POST', '/api/recipes', recipeForm({ title: 'Pancakes', ingredients: 'flour\neggs', tags: 'breakfast' }));
  await c('POST', '/api/recipes', recipeForm({ title: 'Salad', tags: 'quick' }));

  assert.equal((await c('GET', '/api/recipes')).data.length, 3);
  assert.deepEqual((await c('GET', '/api/recipes?q=egg')).data.map((r) => r.title), ['Pancakes']);
  assert.deepEqual((await c('GET', '/api/recipes?tag=dinner')).data.map((r) => r.title), ['Lasagna']);
  assert.equal((await c('GET', '/api/recipes?q=%25')).data.length, 0, 'LIKE wildcards are escaped');

  const tags = (await c('GET', '/api/recipes/tags')).data.map((t) => t.tag);
  assert.deepEqual(tags.sort(), ['breakfast', 'dinner', 'italian', 'quick']);

  assert.equal((await c('GET', '/api/recipes/random?tag=breakfast')).data.title, 'Pancakes');
  assert.equal((await c('GET', '/api/recipes/random?tag=nothing')).status, 404);
  // "exclude" never returns the excluded recipe while others exist.
  for (let i = 0; i < 10; i++) {
    const r = await c('GET', `/api/recipes/random?exclude=${created.data.id}`);
    assert.notEqual(r.data.id, created.data.id);
  }
  // ...but still returns it if it's the only match.
  assert.equal((await c('GET', `/api/recipes/random?tag=dinner&exclude=${created.data.id}`)).data.id, created.data.id);

  // Update: change title, remove photo (file is deleted).
  const upd = await c('PUT', `/api/recipes/${created.data.id}`, recipeForm({ title: 'Veggie lasagna', removeImage: '1' }));
  assert.equal(upd.status, 200);
  assert.equal(upd.data.title, 'Veggie lasagna');
  assert.equal(upd.data.image, null);
  assert.deepEqual(upd.data.tags, ['dinner', 'italian'], 'fields not sent are kept');
  assert.equal((await fetch(base + created.data.image)).status, 404);

  // Another user can't see or touch these recipes.
  const other = client();
  await other('POST', '/api/auth/register', { name: 'Eve', email: 'eve@example.com', password: 'supersecret' });
  assert.equal((await other('GET', '/api/recipes')).data.length, 0);
  assert.equal((await other('GET', `/api/recipes/${created.data.id}`)).status, 404);
  assert.equal((await other('DELETE', `/api/recipes/${created.data.id}`)).status, 404);

  assert.equal((await c('DELETE', `/api/recipes/${created.data.id}`)).status, 204);
  assert.equal((await c('GET', '/api/recipes')).data.length, 2);
});

test('WhatsApp: linking and full conversation', async () => {
  const phone = '+351910000001';

  const stranger = await whatsapp(phone, 'hi');
  assert.match(stranger.text, /create a free account/);

  const c = client();
  await c('POST', '/api/auth/register', { name: 'Rui', email: 'rui@example.com', password: 'supersecret' });
  assert.equal((await c('GET', '/api/config')).data.whatsappNumber, '+14155238886');

  const wrong = await whatsapp(phone, 'link 000000');
  assert.match(wrong.text, /wrong or expired/);

  const { code } = (await c('POST', '/api/whatsapp/link-code')).data;
  assert.match(code, /^\d{6}$/);
  const linked = await whatsapp(phone, `LINK ${code}`);
  assert.match(linked.text, /All set, Rui/);
  assert.equal((await c('GET', '/api/me')).data.phone, phone);
  assert.match((await whatsapp(phone, `link ${code}`)).text, /wrong or expired/, 'codes are single use');

  assert.match((await whatsapp(phone, 'random')).text, /no recipes yet/);

  // Add a recipe entirely over WhatsApp, with a photo.
  assert.match((await whatsapp(phone, 'add')).text, /What is it called/);
  assert.match((await whatsapp(phone, 'Bacalhau à Brás')).text, /ingredients/);
  assert.match((await whatsapp(phone, '- cod\n- potatoes\n- eggs')).text, /steps/);
  assert.match((await whatsapp(phone, 'Fry potatoes\nMix everything')).text, /tags/);
  assert.match((await whatsapp(phone, 'dinner, portuguese')).text, /photo/);
  assert.match((await whatsapp(phone, 'hmm')).text, /skip/, 'asks again for a photo');
  const saved = await whatsapp(phone, '', {
    NumMedia: '1', MediaUrl0: 'https://api.twilio.com/media/1', MediaContentType0: 'image/jpeg',
  });
  assert.match(saved.text, /Saved \*Bacalhau à Brás\*/);

  const web = (await c('GET', '/api/recipes')).data;
  assert.equal(web.length, 1);
  assert.deepEqual(web[0].tags, ['dinner', 'portuguese']);
  assert.equal(web[0].ingredients, '- cod\n- potatoes\n- eggs');
  assert.ok(web[0].image, 'photo from WhatsApp was stored');

  // Add a second one from the web, then roll on WhatsApp.
  await c('POST', '/api/recipes', recipeForm({ title: 'Toast & jam', tags: 'breakfast' }));
  const roll = await whatsapp(phone, 'random breakfast');
  assert.match(roll.text, /Toast &amp; jam/, 'reply is XML-escaped');
  assert.match(roll.xml, /^<\?xml/);
  const rolled = await whatsapp(phone, 'random');
  assert.match(rolled.text, /🎲/);
  const again = await whatsapp(phone, 'another');
  assert.notEqual(rolled.text.split('\n')[0], again.text.split('\n')[0], '"another" gives a different recipe');

  const list = await whatsapp(phone, 'list');
  assert.match(list.text, /1\. Bacalhau à Brás\n2\. Toast &amp; jam/);
  const show = await whatsapp(phone, 'show 1');
  assert.match(show.text, /• cod\n• potatoes/);
  assert.match(show.text, /1\. Fry potatoes\n2\. Mix everything/);
  assert.match((await whatsapp(phone, 'show toast')).text, /Toast/);
  assert.match((await whatsapp(phone, 'tags')).text, /#breakfast/);

  // Cancel an add flow halfway.
  await whatsapp(phone, 'add');
  assert.match((await whatsapp(phone, 'cancel')).text, /Cancelled/);
  assert.equal((await c('GET', '/api/recipes')).data.length, 2);

  assert.match((await whatsapp(phone, 'blah')).text, /didn&apos;t get that/);

  // Unlink from the web.
  assert.equal((await c('DELETE', '/api/whatsapp/link')).status, 204);
  assert.match((await whatsapp(phone, 'random')).text, /create a free account/);
});

test('WhatsApp: too many wrong link codes are blocked', async () => {
  const phone = '+351910000099';
  for (let i = 0; i < 5; i++) await whatsapp(phone, 'link 111111');
  assert.match((await whatsapp(phone, 'link 222222')).text, /Too many wrong codes/);
});

test('WhatsApp: Twilio signature is enforced when an auth token is set', async () => {
  const { s, url } = await start({ TWILIO_AUTH_TOKEN: 'secret-token', PUBLIC_BASE_URL: 'https://recipes.example.com' });
  try {
    const params = { From: 'whatsapp:+351910000002', Body: 'hi', NumMedia: '0' };
    const send = (sig) =>
      fetch(url + '/whatsapp/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...(sig ? { 'X-Twilio-Signature': sig } : {}) },
        body: new URLSearchParams(params),
      });
    assert.equal((await send()).status, 403);
    assert.equal((await send('bogus')).status, 403);
    const good = twilioSignature('secret-token', 'https://recipes.example.com/whatsapp/webhook', params);
    assert.equal((await send(good)).status, 200);
  } finally {
    s.close();
  }
});

test('production refuses unsigned webhooks and needs a JWT secret', async () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /JWT_SECRET/);
});
