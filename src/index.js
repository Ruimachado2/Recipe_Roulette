import 'dotenv/config';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';

const config = loadConfig();
const db = openDb(config.dbFile);
const app = createApp({ db, config });

app.listen(config.port, () => {
  console.log(`🍳 Recipe Roulette running on http://localhost:${config.port}`);
  if (config.whatsappNumber) {
    console.log(`💬 WhatsApp webhook: ${config.publicBaseUrl || `http://localhost:${config.port}`}/whatsapp/webhook`);
  } else {
    console.log('💬 WhatsApp not configured (set WHATSAPP_NUMBER and TWILIO_* in .env)');
  }
});
