// Recipe Roulette – single page app, no build step.
// All user content is inserted as text nodes via h(), never as HTML.

const app = document.getElementById('app');
const topbar = document.querySelector('.topbar');
const state = { me: null, config: {}, recipes: [], tags: [], filterTag: '', lastRolledId: null };

// ---------- helpers ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

async function api(path, { method = 'GET', body } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) {
    opts.body = JSON.stringify(body);
    opts.headers['Content-Type'] = 'application/json';
  }
  const res = await fetch('/api' + path, opts);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    if (res.status === 401 && !path.startsWith('/auth/')) {
      state.me = null;
      location.hash = '#/login';
    }
    throw err;
  }
  return data;
}

let toastTimer;
function toast(msg, kind = '') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ''), 3000);
}

const splitLines = (t) =>
  String(t || '').split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, '').trim()).filter(Boolean);

const FOOD = ['🍝', '🥘', '🍲', '🥗', '🍛', '🌮', '🍜', '🥧', '🍕', '🍳', '🥞', '🍰'];
const foodEmoji = (id) => FOOD[id % FOOD.length];

function photo(recipe, cls = 'photo') {
  return recipe.image
    ? h('img', { class: cls, src: recipe.image, alt: '', loading: 'lazy' })
    : h('div', { class: `${cls} placeholder`, 'aria-hidden': 'true' }, foodEmoji(recipe.id));
}

const tagChips = (tags) => (tags.length ? h('div', { class: 'tags' }, tags.map((t) => h('span', { class: 'tag' }, '#' + t))) : null);

function render(...nodes) {
  app.replaceChildren(...nodes);
  window.scrollTo(0, 0);
}

// ---------- views ----------

function authView(mode) {
  topbar.hidden = true;
  const isLogin = mode === 'login';
  const err = h('p', { class: 'form-error', role: 'alert' });
  const form = h('form', { class: 'card auth-card', onsubmit: submit },
    h('div', { class: 'auth-logo' }, '🎲'),
    h('h1', {}, 'Recipe Roulette'),
    h('p', { class: 'muted' }, "Save the recipes you love. Can't decide what to cook? Summon a random one."),
    !isLogin && h('label', {}, 'Your name', h('input', { name: 'name', required: true, autocomplete: 'name', maxlength: 80 })),
    h('label', {}, 'Email', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'email' })),
    h('label', {}, 'Password',
      h('input', { name: 'password', type: 'password', required: true, minlength: isLogin ? null : 8,
        autocomplete: isLogin ? 'current-password' : 'new-password' })),
    err,
    h('button', { class: 'btn primary block', type: 'submit' }, isLogin ? 'Sign in' : 'Create account'),
    h('p', { class: 'muted center' },
      isLogin ? 'New here? ' : 'Already have an account? ',
      h('a', { href: isLogin ? '#/register' : '#/login' }, isLogin ? 'Create an account' : 'Sign in')),
    !isLogin && h('p', { class: 'muted small center' }, "💬 No room for another app? After signing up you can use everything from WhatsApp.")
  );

  async function submit(e) {
    e.preventDefault();
    err.textContent = '';
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      state.me = await api(isLogin ? '/auth/login' : '/auth/register', {
        method: 'POST', body: Object.fromEntries(new FormData(form)),
      });
      location.hash = isLogin ? '#/' : '#/welcome';
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
    }
  }
  render(h('div', { class: 'auth-wrap' }, form));
}

function welcomeView() {
  render(h('section', { class: 'card welcome' },
    h('h1', {}, `Welcome, ${state.me.name}! 👋`),
    h('p', {}, 'How would you like to use Recipe Roulette?'),
    h('div', { class: 'choice-grid' },
      h('a', { class: 'choice', href: '#/' },
        h('span', { class: 'choice-icon' }, '📱'),
        h('strong', {}, 'Here in the app'),
        h('span', { class: 'muted small' }, 'Tip: use "Add to Home Screen" to install it like a normal app.')),
      h('a', { class: 'choice', href: '#/settings' },
        h('span', { class: 'choice-icon' }, '💬'),
        h('strong', {}, 'On WhatsApp'),
        h('span', { class: 'muted small' }, 'Link your number and chat with the recipe bot. Nothing to install.')))
  ));
}

async function homeView() {
  const grid = h('div', { class: 'grid' }, h('p', { class: 'muted' }, 'Loading…'));
  const chips = h('div', { class: 'chips' });
  const search = h('input', { type: 'search', placeholder: 'Search recipes or ingredients…', class: 'search', oninput: debounce(load, 200) });

  render(
    h('section', { class: 'hero' },
      h('h1', {}, "Can't decide?"),
      h('p', {}, state.filterTag ? `Let fate pick something tagged #${state.filterTag}.` : 'Let fate pick what you cook tonight.'),
      h('button', { class: 'btn summon', onclick: () => summon() }, h('span', { class: 'dice' }, '🎲'), ' Summon a recipe')),
    h('section', {}, h('div', { class: 'list-head' }, search), chips, grid)
  );

  async function load() {
    const params = new URLSearchParams();
    if (search.value.trim()) params.set('q', search.value.trim());
    if (state.filterTag) params.set('tag', state.filterTag);
    try {
      const [recipes, tags] = await Promise.all([api('/recipes?' + params), api('/recipes/tags')]);
      state.recipes = recipes;
      state.tags = tags;
      drawChips();
      drawGrid(recipes, !!(search.value.trim() || state.filterTag));
    } catch (ex) {
      grid.replaceChildren(h('p', { class: 'form-error' }, ex.message));
    }
  }

  function drawChips() {
    if (!state.tags.length) return chips.replaceChildren();
    const chip = (label, tag) =>
      h('button', {
        class: `chip ${state.filterTag === tag ? 'active' : ''}`,
        onclick: () => { state.filterTag = tag; homeView(); },
      }, label);
    chips.replaceChildren(chip('All', ''), ...state.tags.map((t) => chip(`#${t.tag}`, t.tag)));
  }

  function drawGrid(recipes, filtered) {
    if (!recipes.length) {
      grid.replaceChildren(
        filtered
          ? h('p', { class: 'muted' }, 'No recipes match.')
          : h('div', { class: 'empty' },
              h('div', { class: 'empty-icon' }, '📖'),
              h('h2', {}, 'Your cookbook is empty'),
              h('p', { class: 'muted' }, 'Add the dishes you love making, then let the dice decide.'),
              h('a', { class: 'btn primary', href: '#/new' }, '+ Add your first recipe'))
      );
      return;
    }
    grid.replaceChildren(...recipes.map((r) =>
      h('a', { class: 'recipe-card', href: `#/r/${r.id}` }, photo(r), h('div', { class: 'recipe-card-body' }, h('h3', {}, r.title), tagChips(r.tags)))));
  }

  await load();
}

async function summon() {
  const titles = state.recipes.map((r) => r.title);
  const reel = h('div', { class: 'reel' }, '🎲');
  const body = h('div', { class: 'summon-body' }, reel);
  const overlay = h('div', { class: 'overlay', onclick: (e) => e.target === overlay && close() },
    h('div', { class: 'modal card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Random recipe' },
      h('button', { class: 'close', onclick: close, 'aria-label': 'Close' }, '×'), body));
  const onKey = (e) => e.key === 'Escape' && close();
  function close() {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  }
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);

  const params = new URLSearchParams();
  if (state.filterTag) params.set('tag', state.filterTag);
  if (state.lastRolledId) params.set('exclude', state.lastRolledId);
  const pick = api('/recipes/random?' + params).catch((ex) => ex);

  // A little slot-machine spin through the titles while we wait.
  if (titles.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    reel.classList.add('spinning');
    for (let i = 0, delay = 40; i < 18; i++, delay += 6) {
      reel.textContent = titles[Math.floor(Math.random() * titles.length)];
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  const recipe = await pick;
  if (!overlay.isConnected) return;

  if (recipe instanceof Error) {
    body.replaceChildren(
      h('div', { class: 'empty-icon' }, '🤷'),
      h('h2', {}, recipe.status === 404 ? recipe.message : 'Something went wrong'),
      h('a', { class: 'btn primary', href: '#/new', onclick: close }, '+ Add a recipe'));
    return;
  }
  state.lastRolledId = recipe.id;
  body.replaceChildren(
    h('div', { class: 'reveal' },
      photo(recipe, 'photo big'),
      h('p', { class: 'eyebrow' }, 'Tonight you are making…'),
      h('h2', {}, recipe.title),
      tagChips(recipe.tags),
      h('div', { class: 'actions' },
        h('a', { class: 'btn primary', href: `#/r/${recipe.id}`, onclick: close }, "👩‍🍳 Let's cook it"),
        h('button', { class: 'btn ghost', onclick: () => { close(); summon(); } }, '🎲 Another one'))));
}

async function recipeView(id) {
  render(h('p', { class: 'muted' }, 'Loading…'));
  let r;
  try {
    r = await api(`/recipes/${id}`);
  } catch (ex) {
    return render(h('div', { class: 'card' }, h('p', {}, ex.message), h('a', { href: '#/' }, '← Back to recipes')));
  }
  const ingredients = splitLines(r.ingredients);
  const steps = splitLines(r.instructions);

  async function remove() {
    if (!confirm(`Delete "${r.title}"? This can't be undone.`)) return;
    await api(`/recipes/${r.id}`, { method: 'DELETE' });
    toast('Recipe deleted');
    location.hash = '#/';
  }

  render(h('article', { class: 'recipe' },
    h('a', { href: '#/', class: 'back' }, '← All recipes'),
    photo(r, 'photo hero-photo'),
    h('h1', {}, r.title),
    tagChips(r.tags),
    h('div', { class: 'recipe-cols' },
      h('section', { class: 'card' }, h('h2', {}, '🧺 Ingredients'),
        ingredients.length ? h('ul', { class: 'ingredients' }, ingredients.map((l) => h('li', {}, h('label', {}, h('input', { type: 'checkbox' }), ' ', l))))
          : h('p', { class: 'muted' }, 'No ingredients added.')),
      h('section', { class: 'card' }, h('h2', {}, '👩‍🍳 Steps'),
        steps.length ? h('ol', { class: 'steps' }, steps.map((l) => h('li', {}, l))) : h('p', { class: 'muted' }, 'No steps added.'))),
    h('div', { class: 'actions' },
      h('a', { class: 'btn ghost', href: `#/edit/${r.id}` }, '✏️ Edit'),
      h('button', { class: 'btn danger', onclick: remove }, '🗑️ Delete'))));
}

async function formView(id) {
  let r = { title: '', ingredients: '', instructions: '', tags: [], image: null };
  if (id) {
    try {
      r = await api(`/recipes/${id}`);
    } catch (ex) {
      return render(h('div', { class: 'card' }, h('p', {}, ex.message)));
    }
  }
  const err = h('p', { class: 'form-error', role: 'alert' });
  const preview = h('div', { class: 'image-preview' }, r.image ? h('img', { src: r.image, alt: '' }) : h('span', {}, '📷 Add a photo'));
  const removeBox = h('input', { type: 'checkbox', name: 'removeImage', value: '1' });
  const fileInput = h('input', {
    type: 'file', name: 'image', accept: 'image/jpeg,image/png,image/webp,image/gif', class: 'visually-hidden', id: 'image-input',
    onchange: () => {
      const f = fileInput.files[0];
      if (!f) return;
      if (f.size > 8 * 1024 * 1024) {
        toast('That photo is over 8 MB', 'error');
        fileInput.value = '';
        return;
      }
      preview.replaceChildren(h('img', { src: URL.createObjectURL(f), alt: '' }));
      removeBox.checked = false;
    },
  });

  const form = h('form', { class: 'card recipe-form', onsubmit: submit },
    h('h1', {}, id ? 'Edit recipe' : 'New recipe'),
    h('label', { for: 'image-input', class: 'image-picker' }, preview),
    fileInput,
    id && r.image && h('label', { class: 'inline' }, removeBox, ' Remove photo'),
    h('label', {}, 'Title', h('input', { name: 'title', required: true, maxlength: 120, value: r.title, placeholder: "Grandma's lasagna" })),
    h('label', {}, 'Ingredients', h('span', { class: 'hint' }, 'one per line'),
      h('textarea', { name: 'ingredients', rows: 7, maxlength: 5000, placeholder: '500 g pasta\n2 cloves garlic\n…' }, r.ingredients)),
    h('label', {}, 'Steps', h('span', { class: 'hint' }, 'one per line'),
      h('textarea', { name: 'instructions', rows: 8, maxlength: 10000, placeholder: 'Boil the pasta\nFry the garlic\n…' }, r.instructions)),
    h('label', {}, 'Tags', h('span', { class: 'hint' }, 'comma separated, e.g. dinner, quick, vegan'),
      h('input', { name: 'tags', value: r.tags.join(', '), placeholder: 'dinner, quick' })),
    err,
    h('div', { class: 'actions' },
      h('a', { class: 'btn ghost', href: id ? `#/r/${id}` : '#/' }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'submit' }, id ? 'Save changes' : 'Save recipe')));

  async function submit(e) {
    e.preventDefault();
    err.textContent = '';
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const fd = new FormData(form);
      if (!fileInput.files.length) fd.delete('image');
      const saved = await api(id ? `/recipes/${id}` : '/recipes', { method: id ? 'PUT' : 'POST', body: fd });
      toast(id ? 'Saved ✓' : 'Recipe added 🎉');
      location.hash = `#/r/${saved.id}`;
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
    }
  }
  render(form);
}

let linkPoll;
async function settingsView() {
  state.me = await api('/me');
  const { whatsappNumber, sandboxKeyword } = state.config;
  const waDigits = (whatsappNumber || '').replace(/\D/g, '');
  const waBox = h('div');

  function drawWhatsApp() {
    if (!whatsappNumber) {
      return waBox.replaceChildren(h('p', { class: 'muted' }, "WhatsApp isn't set up on this server yet. See the README for how to connect Twilio."));
    }
    if (state.me.phone) {
      return waBox.replaceChildren(
        h('p', {}, '✅ Linked to ', h('strong', {}, state.me.phone)),
        h('p', { class: 'muted' }, 'Send ', h('strong', {}, 'random'), ' or ', h('strong', {}, 'help'), ` to ${whatsappNumber} on WhatsApp.`),
        h('div', { class: 'actions' },
          h('a', { class: 'btn primary', href: `https://wa.me/${waDigits}?text=random`, target: '_blank', rel: 'noopener' }, '💬 Open chat'),
          h('button', { class: 'btn ghost', onclick: unlink }, 'Unlink this number')));
    }
    waBox.replaceChildren(
      h('p', {}, 'Use your recipes from WhatsApp – no app to install.'),
      h('ol', { class: 'steps' },
        sandboxKeyword && h('li', {}, 'First, send ', h('code', {}, `join ${sandboxKeyword}`), ` to ${whatsappNumber} (test number only).`),
        h('li', {}, 'Tap the button below to get your personal code.'),
        h('li', {}, 'Send the code to the bot on WhatsApp. This page updates once you are linked.')),
      h('button', { class: 'btn primary', onclick: getCode }, 'Get my link code'));
  }

  async function getCode() {
    const { code } = await api('/whatsapp/link-code', { method: 'POST' });
    const msg = `link ${code}`;
    waBox.replaceChildren(
      h('p', {}, `Send this message to ${whatsappNumber} on WhatsApp:`),
      h('div', { class: 'code' }, msg),
      h('div', { class: 'actions' },
        h('a', { class: 'btn primary', href: `https://wa.me/${waDigits}?text=${encodeURIComponent(msg)}`, target: '_blank', rel: 'noopener' }, '💬 Open WhatsApp'),
        h('button', { class: 'btn ghost', onclick: () => navigator.clipboard?.writeText(msg).then(() => toast('Copied')) }, 'Copy')),
      h('p', { class: 'muted small' }, '⏳ Waiting for your message… the code is valid for 15 minutes.'));
    clearInterval(linkPoll);
    const started = Date.now();
    linkPoll = setInterval(async () => {
      if (!location.hash.startsWith('#/settings') || Date.now() - started > 15 * 60 * 1000) return clearInterval(linkPoll);
      const me = await api('/me').catch(() => null);
      if (me?.phone) {
        clearInterval(linkPoll);
        state.me = me;
        toast('WhatsApp linked 🎉');
        drawWhatsApp();
      }
    }, 3000);
  }

  async function unlink() {
    if (!confirm('Stop using recipes from this WhatsApp number?')) return;
    await api('/whatsapp/link', { method: 'DELETE' });
    state.me.phone = null;
    drawWhatsApp();
  }

  async function logout() {
    await api('/auth/logout', { method: 'POST' });
    state.me = null;
    location.hash = '#/login';
  }

  drawWhatsApp();
  render(
    h('h1', {}, 'Settings'),
    h('section', { class: 'card' }, h('h2', {}, '💬 WhatsApp'), waBox),
    h('section', { class: 'card' }, h('h2', {}, '👤 Account'),
      h('p', {}, state.me.name, h('br'), h('span', { class: 'muted' }, state.me.email)),
      h('button', { class: 'btn ghost', onclick: logout }, 'Sign out')));
}

// ---------- router ----------

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

async function route() {
  const hash = location.hash || '#/';
  const [, page = '', id] = hash.slice(1).split('/');

  if (!state.me && page !== 'login' && page !== 'register') {
    try {
      state.me = await api('/me');
    } catch {
      location.hash = '#/login';
      return;
    }
  }
  if (state.me && (page === 'login' || page === 'register')) {
    location.hash = '#/';
    return;
  }
  topbar.hidden = !state.me;

  try {
    switch (page) {
      case 'login': return authView('login');
      case 'register': return authView('register');
      case 'welcome': return welcomeView();
      case 'new': return formView();
      case 'edit': return formView(id);
      case 'r': return recipeView(id);
      case 'settings': return settingsView();
      default: return homeView();
    }
  } catch (ex) {
    if (ex.status !== 401) render(h('div', { class: 'card' }, h('p', { class: 'form-error' }, ex.message)));
  }
}

// ---------- boot ----------

let deferredInstall;
const installBtn = document.getElementById('install-btn');
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  installBtn.hidden = false;
});
installBtn.addEventListener('click', async () => {
  installBtn.hidden = true;
  await deferredInstall?.prompt();
  deferredInstall = null;
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

api('/config').then((c) => (state.config = c)).catch(() => {}).finally(() => {
  window.addEventListener('hashchange', route);
  route();
});
