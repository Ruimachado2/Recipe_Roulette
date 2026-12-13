# 🎲 Recipe Roulette

Save the recipes you love making, with text and a photo. When you can't decide what to cook, **summon a random one**.

You can use it in three ways:

| | How |
|---|---|
| 🖥️ **Web** | Open the site in any browser. |
| 📱 **Mobile app** | Open the site on your phone and choose **Install app** / **Add to Home Screen**. It's a Progressive Web App (PWA): its own icon, full-screen, no app store needed. |
| 💬 **WhatsApp** | Sign up on the web once, link your number under **Settings → WhatsApp**, then chat with the bot. Nothing to install. |

## Features

- Accounts (email + password)
- Recipes with title, ingredients, steps, tags and a photo
- Search by title or ingredient, filter by tag
- 🎲 **Summon**: random recipe (optionally from one tag) with a slot-machine reveal, and "Another one" never repeats the last pick
- WhatsApp bot:
  - `random`, `random dinner`, `another`: roll the dice
  - `list`, `show 3`, `show lasagna`: browse
  - `add`: a step-by-step chat to save a new recipe, **including a photo**
  - `tags`, `help`, `cancel`

## Run it locally

Needs Node.js 20 or newer.

```powershell
npm install
```

```powershell
npm run dev
```

Open http://localhost:3000. Data is stored in `data/` (SQLite database + photos).

Run the tests:

```powershell
npm test
```

## Connect WhatsApp (Twilio)

The bot uses Twilio's WhatsApp API. For testing, Twilio's free **sandbox** works without any business verification.

1. Create a Twilio account. In the console open **Messaging → Try it out → Send a WhatsApp message**. Note the sandbox number (e.g. `+14155238886`) and your `join <word>` keyword.
2. Make your local server reachable from the internet with a tunnel, for example:
   ```powershell
   npx cloudflared tunnel --url http://localhost:3000
   ```
   (or `ngrok http 3000`). Copy the `https://…` address it prints.
3. Copy `.env.example` to `.env` and fill in:
   ```
   PUBLIC_BASE_URL=https://your-tunnel-address
   WHATSAPP_NUMBER=+14155238886
   WHATSAPP_SANDBOX_KEYWORD=your-join-word
   TWILIO_ACCOUNT_SID=AC...
   TWILIO_AUTH_TOKEN=...
   ```
4. In the Twilio sandbox settings, set **"When a message comes in"** to
   `https://your-tunnel-address/whatsapp/webhook` (method **POST**).
5. Restart `npm run dev`, sign in on the web, open **Settings → WhatsApp**, and follow the steps.

### How linking works

The website shows a 6-digit code. You send `link 123456` to the bot from your phone. Because the message comes *from* your WhatsApp number, that proves you own it, so there's no SMS verification and the bot never has to message anyone first. Codes expire after 15 minutes, are single-use, and a number is blocked for 15 minutes after 5 wrong codes.

The bot only ever *replies* to messages, so it stays inside WhatsApp's 24-hour reply window and needs no pre-approved message templates.

### Going live with a real number

The sandbox is for testing only (each person has to send `join <word>` first). For real users, register a WhatsApp sender in Twilio (needs a Meta Business account and a phone number), then set `WHATSAPP_NUMBER` to it and clear `WHATSAPP_SANDBOX_KEYWORD`. No code changes are needed.

## Deploying

Any host that runs Node and keeps a persistent disk works (Render, Railway, Fly.io, a VPS…). Set:

- `NODE_ENV=production`
- `JWT_SECRET`: a long random string (the server refuses to start without it)
- `PUBLIC_BASE_URL`: your https address
- `DB_FILE` / `UPLOAD_DIR`: paths on the persistent disk
- The WhatsApp/Twilio variables above. In production, webhooks without a valid Twilio signature are rejected.

## Project layout

```
src/
  index.js           entry point
  app.js             Express app wiring
  auth.js            register / login / sessions (JWT in an httpOnly cookie)
  routes-recipes.js  recipes REST API + photo upload
  routes-account.js  WhatsApp link codes, public config
  recipes-repo.js    recipe queries (shared by the web API and the bot)
  whatsapp.js        WhatsApp bot (Twilio webhook)
  storage.js         photo storage (type checked by file contents)
  db.js              SQLite schema
public/              the web/mobile app (plain JS, no build step) + PWA files
test/                end-to-end tests (API + simulated WhatsApp chats)
```

## Ideas for later

- Native iOS/Android apps: wrap the PWA with Capacitor, or build an Expo app against the same `/api`
- Store photos in S3/Cloudflare R2 instead of local disk
- Password reset by email
- Share recipes with family/friends, import a recipe from a URL
- "Don't suggest what I cooked this week" in the randomiser
